"use client";

import { SOURCE_REGISTRY } from "@/lib/evidence/registry";
import type { SourceDefinition } from "@/lib/evidence/types";

function SourceRegistryCard({ source }: { source: SourceDefinition }) {
  return (
    <article
      className="p-6 rounded-xl border border-black/10 text-[15px] space-y-2.5 transition-all duration-200 hover:border-black/20 hover:shadow-sm"
      style={{
        background: "var(--paper-raised)",
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-display text-[17px] font-semibold leading-snug">
          {source.name}
        </h4>
        <div className="flex flex-wrap items-center gap-1.5 text-[13px]">
          <span
            className="px-2.5 py-0.5 rounded-full uppercase tracking-wide border border-black/10"
            style={{
              color: "var(--ink-soft)",
            }}
          >
            {source.source_type.replace(/_/g, " ")}
          </span>
          <span
            className="px-2.5 py-0.5 rounded-full border border-black/10"
            style={{
              color: "var(--ink-soft)",
            }}
          >
            Credibility: {source.credibility}
          </span>
          {source.coverage_scope === "cross_domain_fallback" && (
            <span
              className="px-2.5 py-0.5 rounded-full border border-black/10"
              style={{
                color: "var(--ink)",
              }}
            >
              Cross-domain fallback
            </span>
          )}
        </div>
      </div>

      <div className="text-[13px] space-y-1.5 leading-relaxed" style={{ color: "var(--ink-soft)" }}>
        <div>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Category:{" "}
          </span>
          {source.evidence_category.replace(/_/g, " ")}
          {" · "}
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Geographic coverage:{" "}
          </span>
          {source.geographic_coverage.join(", ")}
          {source.requires_explicit_geo_match ? " (explicit geo match required)" : ""}
        </div>

        <div>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Supported domains:{" "}
          </span>
          {source.supports_all_domains
            ? `All domains (primary examples: ${source.supported_domains.join(", ")})`
            : source.supported_domains.join(", ")}
        </div>

        <div>
          <span className="font-medium" style={{ color: "var(--ink)" }}>
            Technical limitations:{" "}
          </span>
          {source.technical_limitations}
        </div>
      </div>
    </article>
  );
}

export default function SourceRegistryView() {
  const authoritativeSources = SOURCE_REGISTRY.filter(
    (s) => s.enabled && s.evidence_category === "authoritative"
  );
  const uxSources = SOURCE_REGISTRY.filter(
    (s) => s.enabled && s.evidence_category === "user_experience"
  );

  return (
    <section
      id="source-registry"
      aria-label="Registered evidence sources"
      className="space-y-6 pt-6 border-t border-black/10"
    >
      <div>
        <h2 className="font-display text-2xl font-semibold">
          Source Registry ({authoritativeSources.length + uxSources.length} active sources)
        </h2>
        <p className="text-[15px] leading-relaxed max-w-[70ch] mt-1.5" style={{ color: "var(--ink-soft)" }}>
          Configured source definitions used by the domain-aware selector. Authoritative publications and user-experience platforms remain strictly separated.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <div className="space-y-4">
          <h3 className="text-[13px] font-semibold uppercase tracking-wide" style={{ color: "var(--ink-soft)" }}>
            Authoritative Sources ({authoritativeSources.length})
          </h3>
          <div className="space-y-4">
            {authoritativeSources.map((src) => (
              <SourceRegistryCard key={src.id} source={src} />
            ))}
          </div>
        </div>

        <div className="space-y-4">
          <h3 className="text-[13px] font-semibold uppercase tracking-wide" style={{ color: "var(--ink-soft)" }}>
            User-Experience Sources ({uxSources.length})
          </h3>
          <div className="space-y-4">
            {uxSources.map((src) => (
              <SourceRegistryCard key={src.id} source={src} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
