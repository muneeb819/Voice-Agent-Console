import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
// Fonts are served by the console itself (npm @fontsource packages), never from a font CDN.
import "@fontsource-variable/archivo";
import "@fontsource-variable/newsreader";
import "@fontsource-variable/newsreader/wght-italic.css";
import "@fontsource-variable/fraunces";
import "@fontsource-variable/nunito";
import "@fontsource-variable/space-grotesk";
import "@fontsource/ibm-plex-mono/400.css";
import "@fontsource/ibm-plex-mono/500.css";
import "@fontsource/ibm-plex-mono/600.css";
import "./globals.css";
import { getAgentName, getDefaultTheme } from "@/lib/settings";
import { THEMES, getTheme, themeCss } from "@/lib/themes";

export const dynamic = "force-dynamic";

const DESCRIPTION =
  "MMA Voice Agent Console: in-house speech recognition and voice synthesis, playbook-driven voice agents, optional LLM from any provider.";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${await getAgentName()} — MMA Voice Agent Console`, description: DESCRIPTION };
}

export async function generateViewport(): Promise<Viewport> {
  return { themeColor: getTheme(await getDefaultTheme()).colors.bake, width: "device-width", initialScale: 1 };
}

// Applies this browser's own theme choice before the first paint (no flash of the default theme).
const PICK_THEME = `try{var t=localStorage.getItem("mma-theme");if(t&&${JSON.stringify(THEMES.map((t) => t.id))}.indexOf(t)>=0)document.documentElement.dataset.theme=t}catch(e){}`;

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = await getDefaultTheme();
  return (
    <html lang="en" data-theme={theme} data-default-theme={theme} suppressHydrationWarning>
      <head>
        <style dangerouslySetInnerHTML={{ __html: themeCss() }} />
        <script dangerouslySetInnerHTML={{ __html: PICK_THEME }} />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
