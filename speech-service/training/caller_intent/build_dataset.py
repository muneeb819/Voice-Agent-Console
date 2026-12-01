"""Build the caller-intent dataset for the PATCHBAY verification agent.

Train split: template-expanded utterances (phone-call style, with ASR-like variants:
lower case, no punctuation, fillers). Test split: hand-written phrasings that do NOT come
from the training templates, so the evaluation measures generalisation, not memorisation.

All rows are synthetic and contain no real member data.
Output: data/train.jsonl, data/test.jsonl  (fields: text, label, intent)
"""
from __future__ import annotations

import itertools
import json
import random
import re
from pathlib import Path

random.seed(7)

INTENTS = [
    "affirm",          # yes / that's me
    "deny",            # no / not me
    "request_human",   # wants a person
    "ask_if_bot",      # is this a robot?
    "opt_out",         # stop calling / remove me
    "repeat",          # say that again
    "unsure",          # I don't know / don't remember
    "frustrated",      # annoyed, complaining about the process
    "callback",        # not a good time
    "wait",            # hold on, let me get it
    "answer",          # provides the requested information (date, digits, name, code)
    "report_fraud",    # card stolen / charges I didn't make / scam -> Fraud desk, early
    "complex_request", # bereavement, power of attorney, complaint, accessibility -> a person, early
    "account_request", # wants service (balance, payment, card) -> defer until verified, pass to human
    "language_switch", # wants another language
    "distress",        # worried, scared, upset: needs empathy before the task
]

T: dict[str, list[str]] = {
    "affirm": [
        "yes", "yeah", "yep", "yes that's me", "that's me", "speaking", "this is she", "this is he",
        "correct", "that's correct", "that's right", "you got it", "yes I am", "I am", "uh huh",
        "mhm yes", "affirmative", "sure is", "yes ma'am", "yes sir", "definitely", "absolutely",
        "yes I'm the primary", "I'm the main account holder", "yes it's my account", "of course",
        "that would be me", "yup that's me", "right", "exactly",
        "haan", "ji haan", "jee", "haan ji main hi hoon", "haan ji bilkul", "theek hai haan", "ji",
        "sí", "sí soy yo", "claro que sí", "sí claro", "yes ji",
    ],
    "deny": [
        "no", "nope", "no I'm not", "that's not me", "not me", "no it's my husband's account",
        "I'm not the primary", "no that's wrong", "negative", "nah", "no I'm calling for my mother",
        "it's not my account", "that's incorrect", "no it isn't", "wrong person",
        "no I'm a joint holder", "no my wife is the main one", "not really",
        "nahi", "nahin", "ji nahi", "nahi main nahi hoon", "no señor", "no no soy yo", "nahi ji",
    ],
    "request_human": [
        "let me talk to a person", "can I speak to a real person", "representative", "agent",
        "I want an agent", "operator", "get me a human", "transfer me to someone", "customer service please",
        "I'd like to speak with someone", "can you put me through to a person", "live person please",
        "speak to a representative", "I need to talk to a human being", "connect me to staff",
        "give me a real agent", "I want to talk to somebody", "just get me a person",
        "kisi insaan se baat karao", "quiero hablar con una persona", "kisi banday se baat karwa dein",
    ],
    "ask_if_bot": [
        "am I talking to a robot", "is this a real person", "are you a computer", "is this automated",
        "are you human", "is this a machine", "am I speaking to an AI", "are you a bot",
        "is this a recording", "are you real", "is somebody there or is this automatic",
        "wait are you a person", "you're not a real person are you",
    ],
    "opt_out": [
        "stop calling me", "remove my number", "take me off your list", "don't call me again",
        "put me on the do not call list", "unsubscribe", "I don't want these calls",
        "never call this number again", "delete my number", "stop contacting me",
    ],
    "repeat": [
        "what", "sorry what", "can you repeat that", "say that again", "pardon", "excuse me",
        "I didn't catch that", "come again", "repeat please", "what did you say", "huh",
        "one more time", "could you say that again slower", "sorry I missed that", "what was the question",
        "kya", "phir se boliye", "dobara bataein", "cómo", "perdón no entendí",
    ],
    "unsure": [
        "I don't know", "I'm not sure", "I don't remember", "I can't remember", "no idea",
        "I'd have to check", "I forgot", "I don't have it with me", "not sure what that is",
        "I don't know my member number", "I never got a code", "I'm not certain",
        "maybe I think", "I'm drawing a blank",
    ],
    "frustrated": [
        "this is ridiculous", "I already told you", "why do you keep asking me that",
        "this is taking forever", "I've been on hold for ages", "this is so frustrating",
        "how many times do I have to say it", "you people never get it right", "this is a waste of my time",
        "come on", "seriously", "I just answered that", "this system is useless", "I'm fed up with this",
    ],
    "callback": [
        "can you call me back later", "I'm busy right now", "this isn't a good time",
        "I'm driving", "call me tomorrow", "I can't talk now", "I'll call back later",
        "I'm at work right now", "not now", "can we do this another time",
    ],
    "wait": [
        "hold on", "one second", "just a moment", "hang on let me get my card", "give me a minute",
        "wait a sec", "let me find it", "hold on I'm looking", "one moment please", "bear with me",
        "let me check my phone for the code", "hang on",
        "ek minute", "ruko zara", "un momento", "ek second ji",
    ],
    "answer": [
        "march third nineteen ninety", "it's the twelfth of june nineteen eighty", "my birthday is july fourth 1975",
        "nineteen sixty eight january ninth", "02 11 1979", "1990 05 17", "born on october 2nd 1985",
        "it's four four one seven", "the last four are 7 7 5 6", "one one two eight", "zero zero nine two",
        "the code is 4 8 2 9 1 3", "eight three zero two one five", "my code is 551902",
        "my name is Priya", "it's Marcus Reyes", "Terrence Bell", "Adaeze", "the Sunset branch",
        "I bank at the SOMA branch", "it's my savings account", "my member number ends in 3341",
        "december twenty fifth", "the fifth of may", "2 0 3 9",
        "catorce de marzo de mil novecientos ochenta y siete", "char char ek saat",
    ],
    "report_fraud": [
        "someone stole my card", "there are charges I didn't make", "I think my account was hacked",
        "I got a scam call about my account", "my identity was stolen", "there's a transaction I don't recognize",
        "someone took money out of my account", "I lost my wallet with my debit card", "I want to report fraud",
        "my card was used without my permission", "somebody opened an account in my name",
        "I gave my details to a scammer", "there's a withdrawal I never made", "my phone was stolen with my banking app",
    ],
    "complex_request": [
        "my husband passed away and I need help with his account", "I'm calling about my late mother's account",
        "I have power of attorney for my father", "I want to file a complaint", "I'm hard of hearing",
        "I'm calling from the hospital for my wife", "my lawyer told me to call you", "it's about an estate",
        "I'm the executor of my dad's will", "I need to dispute how I was treated at the branch",
        "I'm calling on behalf of my elderly mother", "there's a court order about the account",
        "I'm a guardian for my son's account", "my partner died last week",
    ],
    "account_request": [
        "what's my balance", "I need to make a loan payment", "I want to change my address",
        "has my check cleared", "I need a new debit card", "reset my online banking password",
        "I want to open a savings account", "can you tell me my last few transactions", "I need to set up a transfer",
        "when is my payment due", "I want to increase my credit limit", "I need a copy of my statement",
        "can I get a mortgage rate", "I need to stop a check",
    ],
    "language_switch": [
        "do you speak spanish", "español por favor", "can I talk in urdu", "urdu mein baat kar sakte hain",
        "hindi mein bolo", "no hablo inglés", "my english is not good", "can we speak in hindi",
        "is there someone who speaks spanish", "punjabi mein baat ho sakti hai", "en español",
        "I prefer urdu", "can you speak another language", "do you have arabic",
    ],
    "distress": [
        "I'm really worried", "I'm scared someone took my money", "I'm so stressed right now",
        "this is a very hard time for me", "sorry I'm a bit upset", "I'm panicking",
        "I don't know what to do", "I'm really anxious about this", "please help me I'm worried sick",
        "I'm shaking right now", "this has been an awful week", "I'm just overwhelmed",
    ],
}

PREFIXES = ["", "", "", "um ", "uh ", "oh ", "well ", "okay ", "so ", "yeah ", "sorry ", "hi "]
SUFFIXES = ["", "", "", " please", " thanks", " okay", " right now", " if you can"]
NO_SUFFIX = {"answer", "affirm", "deny", "repeat", "ask_if_bot"}  # suffixes would change meaning/style


def asr_variant(s: str) -> str:
    """Whisper-ish surface forms: lower case, punctuation dropped or kept."""
    s = s.strip()
    r = random.random()
    if r < 0.35:
        return re.sub(r"[^\w\s']", "", s.lower())
    if r < 0.7:
        return s[0].upper() + s[1:] + random.choice([".", "?", ".", "!"])
    return s


def expand(intent: str, base: list[str], per: int) -> list[str]:
    out = set()
    for b in base:
        out.add(b)
    combos = list(itertools.product(base, PREFIXES, [""] if intent in NO_SUFFIX else SUFFIXES))
    random.shuffle(combos)
    for b, p, s in combos:
        if len(out) >= per:
            break
        out.add(f"{p}{b}{s}".strip())
    return [asr_variant(x) for x in sorted(out)]


# Hand-written held-out phrasings. None of these strings is produced by the templates above.
TEST: dict[str, list[str]] = {
    "affirm": ["ji main hi hoon", "Sí, soy la titular.", "Yes, I'm the one who opened it.", "that is indeed me", "you're speaking with her", "Mm-hm, correct.", "yeah it's mine", "Yes indeed.", "I sure am", "that'd be right"],
    "deny": ["nahi ji main unka beta hoon", "No, this is his son.", "I'm not the account owner", "nope I'm just a co-signer", "No, sorry, it's my dad's.", "not the main holder no", "that isn't me"],
    "request_human": ["Can I please get a live agent?", "I'd rather talk to an actual person", "put a human on the line", "Is there a person I can speak with?", "connect me with a teller", "I want to speak to your supervisor"],
    "ask_if_bot": ["Hold on, is this a computer talking?", "am I chatting with artificial intelligence", "Is this a real human or a recording?", "are you some kind of automated system", "are you a person or a program"],
    "opt_out": ["Please remove me from your calling list.", "quit calling this number", "I don't want any more calls from you", "Add me to your do-not-call list."],
    "repeat": ["Sorry, could you repeat the question?", "what was that again", "I couldn't hear you", "can you say it one more time", "Mind repeating that?", "you cut out there"],
    "unsure": ["I honestly can't recall.", "not sure off the top of my head", "I don't have that number handy", "I haven't received any code", "um I'm not positive", "beats me"],
    "frustrated": ["Why is this so complicated?", "I told you that already", "this is absolutely absurd", "Ugh, again?", "your system keeps messing up", "I'm getting really annoyed"],
    "callback": ["Could you ring me back in an hour?", "I'm in a meeting", "now's not a great time", "let's do this later", "I'm about to board a plane"],
    "wait": ["Give me a second to grab my wallet.", "hang tight", "just a sec I'm finding it", "hold please", "let me look at my texts"],
    "report_fraud": ["I see purchases on my statement that weren't me.", "my card got skimmed I think", "somebody is using my debit card", "I fell for a phishing text"],
    "complex_request": ["My wife just died and the account is in her name.", "I'm her caregiver and handle her finances", "I'd like to make a formal complaint", "I can't hear very well"],
    "account_request": ["How much money is in my checking?", "I want to pay my car loan", "I need my routing number", "can you order me new checks"],
    "language_switch": ["¿Habla español?", "kya aap urdu bol sakte hain", "is there a Hindi option", "my English isn't great, sorry"],
    "distress": ["I'm so worried about all this", "honestly I'm terrified", "I've been crying all morning", "I'm at my wits' end"],
    "answer": ["August 30th, 1982", "the fourteenth of february two thousand", "six six one zero", "It's 8841.", "my code is 9 3 0 1 7 2", "Jordan Ellis", "the downtown branch", "nineteen seventy seven april eleventh", "zero four two six"],
}


def main() -> None:
    Path("data").mkdir(exist_ok=True)
    train, test = [], []
    for i, intent in enumerate(INTENTS):
        for text in expand(intent, T[intent], per=140 if intent == "answer" else 110):
            train.append({"text": text, "label": i, "intent": intent})
        for text in TEST[intent]:
            test.append({"text": text, "label": i, "intent": intent})
    train_norm = {re.sub(r"[^\w\s]", "", t["text"].lower()).strip() for t in train}
    leaks = [t["text"] for t in test if re.sub(r"[^\w\s]", "", t["text"].lower()).strip() in train_norm]
    assert not leaks, f"test rows leaked into train: {leaks}"
    random.shuffle(train)
    for name, rows in (("train", train), ("test", test)):
        with open(f"data/{name}.jsonl", "w") as f:
            for r in rows:
                f.write(json.dumps(r) + "\n")
    counts = {k: sum(r["intent"] == k for r in train) for k in INTENTS}
    print(f"train={len(train)} test={len(test)} per-intent train={counts}")
    json.dump(INTENTS, open("data/intents.json", "w"))


if __name__ == "__main__":
    main()
