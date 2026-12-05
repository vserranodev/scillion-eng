import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono, Instrument_Serif } from "next/font/google";
import "./globals.css";
import "@assistant-ui/react-ui/styles/markdown.css";
import "@/lib/utils";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

// Editorial display face — used only for the landing's large lines (see `.lp-display`).
const displaySerif = Instrument_Serif({
  variable: "--font-display",
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
});

// maximumScale: 1 stops iOS Safari from auto-zooming into inputs (< 16px font) on tap — keeps the
// compact 12px text without the view jumping. Trade-off: disables pinch-to-zoom app-wide.
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
};

export const metadata: Metadata = {
  title: "Scillion — Causal Dynamics Engine",
  description: "Causal dynamics engine for building, simulating, and optimizing complex models — vectorized and autodifferentiable",
  keywords: ["causal dynamics", "causal modeling", "simulation", "optimization"],
  authors: [{ name: "Scillion" }],
  openGraph: {
    title: "Scillion",
    description: "Causal dynamics engine for modeling, simulation, and optimization",
    url: "https://scillion.com",
    siteName: "Scillion",
    images: [
      {
        url: "/favicon.png",
        width: 512,
        height: 512,
        alt: "Scillion - Causal Dynamics Engine",
      },
    ],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Scillion",
    description: "Causal dynamics engine — modeling & optimization",
    images: ["/favicon.png"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" data-theme="light" suppressHydrationWarning className="overflow-x-hidden">
      <head>
        {/* Tabler icon webfont — global so `ti ti-*` classes resolve on every page
            (dashboard, widgets, modals), not just /os. */}
        <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/@tabler/icons-webfont@latest/tabler-icons.min.css" />
        {/* eslint-disable-next-line @next/next/no-before-interactive-script-outside-document */}
        <script dangerouslySetInnerHTML={{ __html: `(function(){var t=localStorage.getItem('scillion_theme')||'light';document.documentElement.setAttribute('data-theme',t);})();` }} />
      </head>
      <body
        className={`${geistSans.variable} ${geistMono.variable} ${displaySerif.variable} antialiased overflow-x-hidden`}
      >
        {children}
      </body>
    </html>
  );
}
