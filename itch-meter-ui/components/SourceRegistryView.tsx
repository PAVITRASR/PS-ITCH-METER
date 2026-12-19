"use client";

import { SOURCE_REGISTRY } from "@/lib/evidence/registry";
import type { SourceDefinition } from "@/lib/evidence/types";

function SourceRegistryCard({ source }: { source: SourceDefinition }) {
  return (
    <article
      className="p-4 rounded-lg border text-sm space-y-2"
      style={{
        borderColor: "var(--line)",
        background: "var(--paper-raised)",
      }}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-display text-lg leading-snug">{source.name}</h4>
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span
            className="px-2 py-0.5 rounded-full uppercase tracking-wide"
            style={{
              border: "1px solid var(--line)",
              color: "var(--ink-soft)",
            }}
          >
            {source.source_type.replace(/_/g, " ")}
          </span>
          <span
            className="px-2 py-0.5 rounded-full"
            style={{
              border: "1px solid var(--line)",
              color: "var(--ink-soft)",
            }}
          >
            Credibility: {source.credibility}
          </span>
          {source.coverage_scope === "cross_domain_fallback" && (
            <span
              className="px-2 py-0.5 rounded-full"
              style={{
                border: "1px solid var(--line)",
                color: "var(--ink)",
              }}
            >
              Cross-domain fallback
            </span>
          )}
        </div>
      </div>

      <div className="text-xs space-y-1" style={{ color: "var(--ink-soft)" }}>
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
      className="space-y-6 pt-4 border-t"
      style={{ borderColor: "var(--line)" }}
    >
      <div>
        <h2 className="font-display text-2xl">
          Source Registry ({authoritativeSources.length + uxSources.length} active sources)
        </h2>
        <p className="text-sm mt-1" style={{ color: "var(--ink-soft)" }}>
          Configured source definitions used by the domain-aware selector. Authoritative publications and user-experience platforms remain strictly separated.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <div className="space-y-3">
          <h3 className="text-xs font-medium uppercase tracking-wide" style={{ color: "var(--ink-soft)" }}>
            Authoritative Sources ({authoritativeSources.length})
          </h3>
          <div className="space-y-3">
            {authoritativeSources.map((src) => (
              <SourceRegistryCard key={src.id} source={src} />
            ))}
          </div>
        </div>

        <div className="space-y-3">
          <h3 className="text-xs font-medium uppercase tracking-wide" style={{ color: "var(--ink-soft)" }}>
            User-Experience Sources ({uxSources.length})
          </h3>
          <div className="space-y-3">
            {uxSources.map((src) => (
              <SourceRegistryCard key={src.id} source={src} />
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
