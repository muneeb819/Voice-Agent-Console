/* Clear boundaries: the agent never wants a full card number, PIN, password or Social Security
 * number. If a caller volunteers one, it is removed BEFORE the text is stored, scored, sent to
 * the intent model or shown on the console, and the agent gently tells them not to share it.
 */

export interface Redaction {
  text: string;
  removed: Array<"card" | "ssn" | "pin" | "password">;
}

function luhn(d: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = d.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function redactSensitive(input: string): Redaction {
  const removed: Redaction["removed"] = [];
  let t = input;

  // card numbers: 13-19 digits, optionally grouped with spaces/dashes, Luhn-valid
  t = t.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => {
    const d = m.replace(/\D/g, "");
    if (d.length >= 13 && d.length <= 19 && luhn(d)) {
      removed.push("card");
      return "[card number removed]";
    }
    return m;
  });
  // SSN: 123-45-6789, or 9 digits after "social" / "SSN"
  t = t.replace(/\b\d{3}-\d{2}-\d{4}\b/g, () => (removed.push("ssn"), "[SSN removed]"));
  t = t.replace(/\b(social(?: security)?(?: number)?|ssn)\b([^\d]{0,20})((?:\d[ -]?){8}\d)\b/gi, (_m, a, b) => {
    removed.push("ssn");
    return `${a}${b}[SSN removed]`;
  });
  // PIN / password spoken as "my pin is 1234"
  t = t.replace(/\b(pin(?: number| code)?)\b(\s*(?:is|was|:)?\s*)((?:\d[ -]?){3,7}\d)\b/gi, (_m, a, b) => {
    removed.push("pin");
    return `${a}${b}[PIN removed]`;
  });
  t = t.replace(/\b(password|passcode)\b(\s*(?:is|was|:)\s*)(\S+)/gi, (_m, a, b) => {
    removed.push("password");
    return `${a}${b}[password removed]`;
  });
  return { text: t, removed: [...new Set(removed)] };
}

export const BOUNDARY_LINE =
  "Just so you know, please don't share your PIN, password or full card number with me. I'll never need those.";
