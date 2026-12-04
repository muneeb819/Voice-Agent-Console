/* WCAG contrast for every theme: text >= 4.5:1, signal colours (lamps, accents) >= 3:1. */
import { THEMES, contrast } from "../src/lib/themes.ts";

let failures = 0;
for (const t of THEMES) {
  const c = t.colors;
  const checks: Array<[string, string, string, number]> = [
    ["ink on bake", c.ink, c.bake, 4.5],
    ["ink on panel", c.ink, c.panel, 4.5],
    ["muted on panel", c.muted, c.panel, 4.5],
    ["paperink on paper", c.paperink, c.paper, 4.5],
    ["amber on bake", c.amber, c.bake, 3],
    ["amber on panel", c.amber, c.panel, 3],
    ["verd on panel", c.verd, c.panel, 3],
    ["lampred on panel", c.lampred, c.panel, 3],
    ["stamp ok on paper", c.stampOk, c.paper, 4.5],
    ["stamp bad on paper", c.stampBad, c.paper, 4.5],
    ["faint on panel (disabled)", c.faint, c.panel, 2.5],
  ];
  const bad = checks.filter(([, a, b, min]) => contrast(a, b) < min);
  failures += bad.length;
  const worst = checks.map(([n, a, b, min]) => ({ n, r: contrast(a, b), min })).sort((x, y) => x.r / x.min - y.r / y.min)[0];
  console.log(`${bad.length ? "FAIL" : "ok  "} ${t.name.padEnd(18)} ink ${contrast(c.ink, c.bake).toFixed(1)}:1, muted ${contrast(c.muted, c.panel).toFixed(1)}:1, amber ${contrast(c.amber, c.bake).toFixed(1)}:1 | tightest: ${worst.n} ${worst.r}:1${bad.length ? "  <- " + bad.map(([n, a, b, m]) => `${n} ${contrast(a, b)} < ${m}`).join("; ") : ""}`);
}
console.log(failures ? `${failures} FAILED` : "ALL THEMES PASS CONTRAST");
process.exit(failures ? 1 : 0);
