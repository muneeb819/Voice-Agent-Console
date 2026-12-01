import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "./globals.css";
import { getAgentName } from "@/lib/settings";

export const dynamic = "force-dynamic";

const DESCRIPTION =
  "Autonomous inbound voice agent: answer the line, run the identity-verification ladder over your own TTS/STT, patch verified callers through to a destination group or dispose the call with a dedicated disposition.";

export async function generateMetadata(): Promise<Metadata> {
  return { title: `${await getAgentName()} — Inbound Verification Switchboard`, description: DESCRIPTION };
}

export const viewport: Viewport = {
  themeColor: "#141210",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800;900&family=IBM+Plex+Mono:wght@400;500;600&family=Newsreader:ital,opsz,wght@0,6..72,400;1,6..72,400;1,6..72,500&display=swap"
          rel="stylesheet"
        />
      </head>
      <body className="antialiased">{children}</body>
    </html>
  );
}
