"use client";

import AnalyzeStatement from "@/components/AnalyzeStatement";

export default function AnalyzePage() {
  return (
    <main className="max-w-6xl mx-auto px-4 sm:px-6 py-10 space-y-8">
      <div className="border-b pb-6" style={{ borderColor: "var(--line)" }}>
        <p
          className="text-xs uppercase tracking-wider mb-2"
          style={{ color: "var(--ink-soft)" }}
        >
          Open-Domain Live Pipeline
        </p>
        <h1 className="font-display text-3xl sm:text-4xl leading-tight">
          Analyze a Problem
        </h1>
        <p
          className="text-sm sm:text-base max-w-2xl mt-2"
          style={{ color: "var(--ink-soft)" }}
        >
          Classify any industry or problem statement, inspect domain-specific authoritative and UX evidence side-by-side, and review coverage gaps.
        </p>
      </div>
      <AnalyzeStatement />
    </main>
  );
}
