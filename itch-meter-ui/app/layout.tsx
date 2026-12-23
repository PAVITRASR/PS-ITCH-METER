import type { Metadata } from "next";
import { Fraunces, Geist, Geist_Mono } from "next/font/google";
import AppNav from "@/components/AppNav";
import { AnalysisProvider } from "@/components/AnalysisProvider";
import { DiscoveryProvider } from "@/components/DiscoveryProvider";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

const fraunces = Fraunces({
  variable: "--font-display",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  title: "ITCH METER — Evidence-Backed Problem Discovery",
  description:
    "Discover real-world problems backed by validated user-experience discussions, authoritative filings, and domain-specific research.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html
      lang="en"
      className={`${geistSans.variable} ${geistMono.variable} ${fraunces.variable} h-full antialiased`}
    >
      <body className="min-h-full flex flex-col">
        <DiscoveryProvider>
          <AnalysisProvider>
            <AppNav />
            <div className="flex-1">{children}</div>
          </AnalysisProvider>
        </DiscoveryProvider>
      </body>
    </html>
  );
}
