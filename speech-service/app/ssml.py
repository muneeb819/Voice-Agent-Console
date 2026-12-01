"""A practical SSML subset for engines that do not understand SSML (Kokoro, Chatterbox).

The input is split into segments, each segment is synthesized on its own with its own speed,
and EXACT silences are inserted for breaks. So `<break time="300ms"/>` really is 300 ms.

Supported:
  <speak>                          optional wrapper
  <break time="250ms|0.4s"/>       or strength="none|x-weak|weak|medium|strong|x-strong"
  <prosody rate="slow|90%|0.9">    x-slow .75, slow .88, medium 1, fast 1.12, x-fast 1.25; nests (multiplies)
  <prosody pitch="+2st|-1.5st|+8%|high|low">   pitch shift of the segment (PSOLA, formants kept);
                                   x-low -3st, low -1.5st, medium 0, high +1.5st, x-high +3st; nests (adds);
                                   clamped to +/-4 semitones so the voice stays natural
  <emphasis level="strong|moderate|reduced">   a touch slower, with a micro-pause before it
  <say-as interpret-as="digits|characters|telephone|cardinal|ordinal|date" format="ymd|mdy|dmy">
  <sub alias="spoken">written</sub>
  <p>, <s>                         paragraph / sentence pauses
Anything else is ignored (its text is kept). DTD/entity declarations are rejected.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from dataclasses import dataclass

MAX_BREAK_MS = 5000
MAX_TOTAL_BREAK_MS = 15000
MAX_SEGMENTS = 200

STRENGTH_MS = {"none": 0, "x-weak": 100, "weak": 200, "medium": 400, "strong": 700, "x-strong": 1000}
RATE_WORDS = {"x-slow": 0.75, "slow": 0.88, "medium": 1.0, "default": 1.0, "fast": 1.12, "x-fast": 1.25}
EMPHASIS_RATE = {"strong": 0.88, "moderate": 0.93, "none": 1.0, "reduced": 1.05}
PITCH_WORDS = {"x-low": -3.0, "low": -1.5, "medium": 0.0, "default": 0.0, "high": 1.5, "x-high": 3.0}
MAX_PITCH_ST = 4.0

ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven",
        "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"]
TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"]
MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
          "October", "November", "December"]
ORD = {"one": "first", "two": "second", "three": "third", "five": "fifth", "eight": "eighth", "nine": "ninth", "twelve": "twelfth"}


class SSMLError(ValueError):
    pass


@dataclass
class Segment:
    text: str = ""
    rate: float = 1.0
    pause_ms: int = 0  # silence segment when text == ""
    pitch: float = 0.0  # semitones


def looks_like_ssml(text: str) -> bool:
    return text.lstrip().startswith("<speak")


def words(n: int) -> str:
    if n < 0:
        return "minus " + words(-n)
    if n < 20:
        return ONES[n]
    if n < 100:
        return TENS[n // 10] + (f"-{ONES[n % 10]}" if n % 10 else "")
    if n < 1000:
        return f"{ONES[n // 100]} hundred" + (f" {words(n % 100)}" if n % 100 else "")
    if n < 1_000_000:
        return f"{words(n // 1000)} thousand" + (f" {words(n % 1000)}" if n % 1000 else "")
    return f"{words(n // 1_000_000)} million" + (f" {words(n % 1_000_000)}" if n % 1_000_000 else "")


def ordinal(n: int) -> str:
    w = words(n)
    head, _, last = w.rpartition("-") if "-" in w else w.rpartition(" ")
    last = last or w
    o = ORD.get(last) or (last[:-1] + "ieth" if last.endswith("y") else last + "th")
    sep = "-" if "-" in w else " "
    return f"{head}{sep}{o}" if head else o


def year(y: int) -> str:
    if 2000 <= y < 2010:
        return "two thousand" + (f" {ONES[y % 10]}" if y % 10 else "")
    hi, lo = divmod(y, 100)
    if lo == 0:
        return f"{words(hi)} hundred"
    return f"{words(hi)} " + (f"oh {ONES[lo]}" if lo < 10 else words(lo))


def say_as(text: str, kind: str, fmt: str | None) -> str:
    t = text.strip()
    kind = (kind or "").lower()
    if kind == "digits":
        return " ".join(ONES[int(c)] for c in t if c.isdigit())
    if kind in ("characters", "spell-out", "verbatim"):
        return " ".join("zero" if c == "0" else ONES[int(c)] if c.isdigit() else c.upper() for c in t if c.isalnum())
    if kind == "telephone":
        d = re.sub(r"\D", "", t)
        if len(d) == 11 and d.startswith("1"):
            d = d[1:]
        groups = [d[:3], d[3:6], d[6:]] if len(d) == 10 else [d[i:i + 3] for i in range(0, len(d), 3)]
        return ", ".join(" ".join("oh" if c == "0" else ONES[int(c)] for c in g) for g in groups if g)
    if kind in ("cardinal", "number"):
        return words(int(re.sub(r"[^\d-]", "", t))) if re.search(r"\d", t) else t
    if kind == "ordinal":
        return ordinal(int(re.sub(r"\D", "", t))) if re.search(r"\d", t) else t
    if kind == "date":
        nums = [int(x) for x in re.findall(r"\d+", t)]
        if len(nums) == 3:
            f = (fmt or ("ymd" if len(str(nums[0])) == 4 else "mdy")).lower()
            y, m, d = (nums[0], nums[1], nums[2]) if f == "ymd" else (nums[2], nums[0], nums[1]) if f == "mdy" else (nums[2], nums[1], nums[0])
            if 1 <= m <= 12 and 1 <= d <= 31:
                return f"{MONTHS[m - 1]} {ordinal(d)}, {year(y)}"
    return t


def _rate(value: str | None) -> float:
    if not value:
        return 1.0
    v = value.strip().lower()
    if v in RATE_WORDS:
        return RATE_WORDS[v]
    try:
        r = float(v[:-1]) / 100 if v.endswith("%") else float(v)
    except ValueError:
        return 1.0
    return min(2.0, max(0.5, r))


def _pitch(value: str | None) -> float:
    """'+2st', '-1.5st', '+8%', 'high' -> semitones."""
    if not value:
        return 0.0
    v = value.strip().lower()
    if v in PITCH_WORDS:
        return PITCH_WORDS[v]
    m = re.fullmatch(r"([+-]?\d+(?:\.\d+)?)\s*(st|%|hz)?", v)
    if not m:
        return 0.0
    n, unit = float(m.group(1)), m.group(2)
    if unit == "%":
        import math
        return 12 * math.log2(max(0.5, 1 + n / 100))
    if unit == "hz":
        return 0.0  # absolute Hz shifts depend on the voice; not supported
    return n


def _ms(value: str | None) -> int:
    if not value:
        return 0
    m = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*(ms|s)?\s*", value.lower())
    if not m:
        return 0
    n = float(m.group(1))
    return int(n * 1000 if m.group(2) == "s" else n)


def parse(ssml: str) -> list[Segment]:
    """SSML string -> segments. Raises SSMLError on malformed input."""
    if re.search(r"<!(DOCTYPE|ENTITY)", ssml, re.I):
        raise SSMLError("DTD and entity declarations are not allowed")
    body = ssml.strip()
    if not body.startswith("<speak"):
        body = f"<speak>{body}</speak>"
    try:
        root = ET.fromstring(body)
    except ET.ParseError as exc:
        raise SSMLError(f"invalid SSML: {exc}") from None

    segs: list[Segment] = []
    total_break = 0

    def add_text(text: str | None, rate: float, pitch: float = 0.0) -> None:
        if text and text.strip():
            t = re.sub(r"\s+", " ", text)
            lead = re.match(r"\s*([.,;:!?]+)", t)
            if lead and segs and segs[-1].text:  # keep punctuation with the words it closes
                segs[-1].text = segs[-1].text.rstrip() + lead.group(1)
                t = t[lead.end():]
                if not t.strip():
                    return
            if segs and segs[-1].text and abs(segs[-1].rate - rate) < 1e-6 and abs(segs[-1].pitch - pitch) < 1e-6:
                segs[-1].text += t
            else:
                segs.append(Segment(text=t, rate=rate, pitch=pitch))

    def add_pause(ms: int) -> None:
        nonlocal total_break
        ms = max(0, min(MAX_BREAK_MS, ms))
        ms = min(ms, MAX_TOTAL_BREAK_MS - total_break)
        if ms <= 0:
            return
        total_break += ms
        if segs and not segs[-1].text:
            segs[-1].pause_ms += ms
        else:
            segs.append(Segment(pause_ms=ms))

    def walk(el: ET.Element, rate: float, pitch: float = 0.0) -> None:
        tag = el.tag.split("}")[-1].lower()
        inner = rate
        ipitch = pitch
        if tag == "break":
            add_pause(_ms(el.get("time")) if el.get("time") else STRENGTH_MS.get((el.get("strength") or "medium").lower(), 400))
            add_text(el.tail, rate, pitch)
            return
        if tag == "prosody":
            inner = rate * _rate(el.get("rate"))
            ipitch = max(-MAX_PITCH_ST, min(MAX_PITCH_ST, pitch + _pitch(el.get("pitch"))))
        elif tag == "emphasis":
            lvl = (el.get("level") or "moderate").lower()
            inner = rate * EMPHASIS_RATE.get(lvl, 0.93)
            if lvl in ("strong", "moderate"):
                add_pause(120)
        elif tag == "sub":
            add_text(el.get("alias") or el.text, rate, pitch)
            add_text(el.tail, rate, pitch)
            return
        elif tag == "say-as":
            add_text(say_as("".join(el.itertext()), el.get("interpret-as") or "", el.get("format")), rate, pitch)
            add_text(el.tail, rate, pitch)
            return
        add_text(el.text, inner, ipitch)
        for child in el:
            walk(child, inner, ipitch)
        if tag == "p":
            add_pause(350)
        elif tag == "s":
            add_pause(150)
        if el is not root:
            add_text(el.tail, rate, pitch)

    walk(root, 1.0)
    if len(segs) > MAX_SEGMENTS:
        raise SSMLError(f"too many segments (max {MAX_SEGMENTS})")
    return segs


def plain_text(ssml: str) -> str:
    """Spoken text only (for metering, validation and engines that take one string)."""
    try:
        return " ".join(s.text.strip() for s in parse(ssml) if s.text).strip()
    except SSMLError:
        return re.sub(r"<[^>]+>", " ", ssml).strip()
