/* Console themes: one source of truth for the CSS, the theme switcher and the showcase page.
 *
 * Every theme fills the same roles, so the console never needs to know which one is active:
 *   bake / panel / bezel / well / void   surfaces, from page background to recessed wells
 *   hair / hair-strong / stub            rules, borders, unlit hardware
 *   ink / muted / faint                  text, from primary to disabled
 *   amber                                attention: the live call, the active step, the primary action
 *   verd                                 good: verified, connected, done
 *   lampred                              alert: failed, fraud, hang-up
 *   paper / paperink                     call tickets
 *   stamp-ok / stamp-bad                 ink stamps on tickets
 * Contrast is checked by tests/themes.test.mts (WCAG: text >= 4.5:1, signals >= 3:1).
 */

export interface Theme {
  id: string;
  name: string;
  mood: string; // one line, shown in the switcher
  dark: boolean;
  colors: {
    bake: string;
    panel: string;
    bezel: string;
    well: string;
    void: string;
    hair: string;
    hairStrong: string;
    stub: string;
    ink: string;
    muted: string;
    faint: string;
    amber: string;
    verd: string;
    lampred: string;
    paper: string;
    paperink: string;
    stampOk: string;
    stampBad: string;
  };
  fonts: { display: string; mono: string; voice: string };
}

const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
const SERIF = 'Georgia, "Times New Roman", serif';

export const THEMES: Theme[] = [
  {
    id: "switchboard",
    name: "Switchboard Night",
    mood: "Warm bakelite and lamp light: the original console",
    dark: true,
    colors: {
      bake: "#141210", panel: "#1c1916", bezel: "#28231e", well: "#0f0d0b", void: "#050504",
      hair: "#3a332b", hairStrong: "#4a4239", stub: "#2a251f",
      ink: "#ede4d6", muted: "#a39889", faint: "#7d746b",
      amber: "#f0a93b", verd: "#57a79b", lampred: "#e05a40",
      paper: "#e9e0ce", paperink: "#241f1a", stampOk: "#2f6e64", stampBad: "#a8331f",
    },
    fonts: { display: `"Archivo Variable", ${SANS}`, mono: MONO, voice: `"Newsreader Variable", ${SERIF}` },
  },
  {
    id: "chai",
    name: "Chai at Dusk",
    mood: "Cardamom, saffron and a warm cup: friendly and unhurried",
    dark: true,
    colors: {
      bake: "#1b1411", panel: "#241b16", bezel: "#33261e", well: "#140e0b", void: "#0a0705",
      hair: "#4a382c", hairStrong: "#5c4636", stub: "#2e221b",
      ink: "#f5e9da", muted: "#c3ad97", faint: "#8f7a68",
      amber: "#efa53a", verd: "#8fbf86", lampred: "#e3685a",
      paper: "#f3e5cc", paperink: "#2b1d14", stampOk: "#3f6b3a", stampBad: "#a6402f",
    },
    fonts: { display: `"Nunito Variable", ${SANS}`, mono: MONO, voice: `"Fraunces Variable", ${SERIF}` },
  },
  {
    id: "monsoon",
    name: "Monsoon",
    mood: "Rain-washed slate with jade and marigold: calm under pressure",
    dark: true,
    colors: {
      bake: "#121a1d", panel: "#182226", bezel: "#212e33", well: "#0d1416", void: "#060a0b",
      hair: "#2f4148", hairStrong: "#3d535b", stub: "#1f2b30",
      ink: "#e7eef0", muted: "#9db0b6", faint: "#6f8389",
      amber: "#f2b33d", verd: "#4fbf9f", lampred: "#ec6a57",
      paper: "#e6ecea", paperink: "#14211f", stampOk: "#22675a", stampBad: "#a83b2c",
    },
    fonts: { display: `"Archivo Variable", ${SANS}`, mono: MONO, voice: `"Newsreader Variable", ${SERIF}` },
  },
  {
    id: "ocean",
    name: "Ocean Depths",
    mood: "Deep navy, teal and seafoam: steady and reassuring",
    dark: true,
    colors: {
      bake: "#111a26", panel: "#172231", bezel: "#1f2d42", well: "#0c141e", void: "#05090e",
      hair: "#2c3e57", hairStrong: "#3a5070", stub: "#1c293b",
      ink: "#f1faee", muted: "#a5bccb", faint: "#6f8699",
      amber: "#ffb38a", verd: "#5cc2c2", lampred: "#f06b66",
      paper: "#e8f3f2", paperink: "#11202b", stampOk: "#1f6b6b", stampBad: "#a73a35",
    },
    fonts: { display: `"Space Grotesk Variable", ${SANS}`, mono: MONO, voice: `"Newsreader Variable", ${SERIF}` },
  },
  {
    id: "midnight",
    name: "Midnight Galaxy",
    mood: "Deep violet with lavender light: the late shift",
    dark: true,
    colors: {
      bake: "#150f22", panel: "#1c1530", bezel: "#2b1e3e", well: "#100b1a", void: "#07040c",
      hair: "#3d2f57", hairStrong: "#4f3e6e", stub: "#251c38",
      ink: "#efeafb", muted: "#b5a9d3", faint: "#7f739e",
      amber: "#f5c46a", verd: "#82d1c0", lampred: "#f0727a",
      paper: "#ece8f7", paperink: "#1e1630", stampOk: "#2d6b62", stampBad: "#a33a48",
    },
    fonts: { display: `"Space Grotesk Variable", ${SANS}`, mono: MONO, voice: `"Fraunces Variable", ${SERIF}` },
  },
  {
    id: "golden",
    name: "Golden Hour",
    mood: "Chocolate, mustard and terracotta: the warmest room in the house",
    dark: true,
    colors: {
      bake: "#211b17", panel: "#2a231e", bezel: "#3a3029", well: "#191410", void: "#0c0907",
      hair: "#544539", hairStrong: "#675545", stub: "#30271f",
      ink: "#f7ecdd", muted: "#cbb59b", faint: "#93806c",
      amber: "#f4a900", verd: "#9cc08b", lampred: "#e07a72",
      paper: "#f4e6cf", paperink: "#2a2018", stampOk: "#4b6b3a", stampBad: "#a2443d",
    },
    fonts: { display: `"Nunito Variable", ${SANS}`, mono: MONO, voice: `"Fraunces Variable", ${SERIF}` },
  },
  {
    id: "desert-rose",
    name: "Desert Rose",
    mood: "Sand, clay and deep burgundy: soft, light and elegant",
    dark: false,
    colors: {
      bake: "#f4e9df", panel: "#ede0d3", bezel: "#e3d2c2", well: "#fbf4ee", void: "#fffaf6",
      hair: "#cfb4a2", hairStrong: "#b8988a", stub: "#e6d6c9",
      ink: "#3d1f2e", muted: "#6e4f58", faint: "#9a7f85",
      amber: "#a8472f", verd: "#3f6f5f", lampred: "#a3263a",
      paper: "#fffaf4", paperink: "#3d1f2e", stampOk: "#3f6f5f", stampBad: "#a3263a",
    },
    fonts: { display: `"Fraunces Variable", ${SERIF}`, mono: MONO, voice: `"Newsreader Variable", ${SERIF}` },
  },
  {
    id: "botanical",
    name: "Botanical Garden",
    mood: "Cream paper, fern and marigold: fresh daylight",
    dark: false,
    colors: {
      bake: "#f5f3ed", panel: "#ece9df", bezel: "#e0dccd", well: "#fbfaf6", void: "#ffffff",
      hair: "#c7c1a9", hairStrong: "#aea78c", stub: "#e3dfd0",
      ink: "#1f2a20", muted: "#525d4c", faint: "#858d7c",
      amber: "#a8620a", verd: "#36704a", lampred: "#ad3f24",
      paper: "#fffdf6", paperink: "#1f2a20", stampOk: "#36704a", stampBad: "#ad3f24",
    },
    fonts: { display: `"Nunito Variable", ${SANS}`, mono: MONO, voice: `"Newsreader Variable", ${SERIF}` },
  },
  {
    id: "arctic",
    name: "Arctic Frost",
    mood: "Ice blue and steel: clean, clinical, precise",
    dark: false,
    colors: {
      bake: "#f3f6fa", panel: "#e8eef5", bezel: "#dae3ee", well: "#fafcfe", void: "#ffffff",
      hair: "#bccadb", hairStrong: "#9fb2c8", stub: "#dfe7f1",
      ink: "#18273b", muted: "#4d6078", faint: "#8193a8",
      amber: "#9a5b00", verd: "#2e6f63", lampred: "#b3332c",
      paper: "#ffffff", paperink: "#18273b", stampOk: "#2e6f63", stampBad: "#b3332c",
    },
    fonts: { display: `"Archivo Variable", ${SANS}`, mono: MONO, voice: `"Newsreader Variable", ${SERIF}` },
  },
  {
    id: "clear-sight",
    name: "Clear Sight",
    mood: "Maximum contrast for long shifts and low vision",
    dark: true,
    colors: {
      bake: "#000000", panel: "#0b0b0b", bezel: "#1a1a1a", well: "#000000", void: "#000000",
      hair: "#5c5c5c", hairStrong: "#8a8a8a", stub: "#262626",
      ink: "#ffffff", muted: "#d6d6d6", faint: "#a3a3a3",
      amber: "#ffd400", verd: "#3ee6a8", lampred: "#ff6b6b",
      paper: "#ffffff", paperink: "#000000", stampOk: "#006b47", stampBad: "#b00020",
    },
    fonts: { display: `"Archivo Variable", ${SANS}`, mono: MONO, voice: `"Archivo Variable", ${SANS}` },
  },
];

export const DEFAULT_THEME = "switchboard";

export function getTheme(id: string | null | undefined): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

const kebab = (k: string) => k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS for every theme: :root[data-theme="id"] { --color-*: ...; --font-*: ...; textures }. */
export function themeCss(): string {
  return THEMES.map((t) => {
    const c = t.colors;
    const vars = [
      ...Object.entries(c).map(([k, v]) => `--color-${kebab(k)}:${v}`),
      `--font-display:${t.fonts.display}`,
      `--font-mono:${t.fonts.mono}`,
      `--font-voice:${t.fonts.voice}`,
      // brushed panel texture, made from the theme's own colours (no image files)
      `--texture-steel:repeating-linear-gradient(90deg, color-mix(in srgb, ${c.ink} 5%, transparent) 0 1px, transparent 1px 3px), radial-gradient(120% 90% at 20% 0%, color-mix(in srgb, ${c.ink} 9%, transparent), transparent 60%)`,
      // ticket paper fibre
      `--texture-paper:repeating-linear-gradient(0deg, color-mix(in srgb, ${c.paperink} 4%, transparent) 0 1px, transparent 1px 4px), radial-gradient(140% 100% at 100% 0%, color-mix(in srgb, ${c.paperink} 7%, transparent), transparent 55%)`,
      `--engrave:${t.dark ? "0 1px 0 rgba(0,0,0,.75)" : "0 1px 0 rgba(255,255,255,.7)"}`,
      `--shadow-strength:${t.dark ? ".55" : ".18"}`,
      `color-scheme:${t.dark ? "dark" : "light"}`,
    ];
    return `:root[data-theme="${t.id}"]{${vars.join(";")}}`;
  }).join("\n");
}

/* ---------------------------------------------------------------- contrast (WCAG 2.x) */

function lum(hex: string): number {
  const v = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100;
}
