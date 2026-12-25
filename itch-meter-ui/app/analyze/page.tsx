"use client";

import AnalyzeStatement from "@/components/AnalyzeStatement";

export default function AnalyzePage() {
  return (
    <main className="max-w-7xl mx-auto px-6 lg:px-8 py-10 space-y-8">
      <div className="border-b border-black/10 pb-6">
        <p
          className="text-[13px] uppercase tracking-wider font-medium mb-2"
          style={{ color: "var(--ink-soft)" }}
        >
          Open-Domain Live Pipeline
        </p>
        <h1 className="font-display text-3xl sm:text-4xl leading-tight font-semibold">
          Analyze a Problem
        </h1>
        <p
          className="text-[15px] sm:text-base leading-relaxed max-w-[70ch] mt-2.5"
          style={{ color: "var(--ink-soft)" }}
        >
          Classify any industry or problem statement, inspect domain-specific authoritative and UX evidence side-by-side, and review coverage gaps.
        </p>
      </div>
      <AnalyzeStatement />
    </main>
  );
}
