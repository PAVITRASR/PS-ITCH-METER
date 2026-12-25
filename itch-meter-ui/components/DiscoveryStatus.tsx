"use client";

export function DiscoveryLoadingState() {
  return (
    <div
      role="status"
      className="p-6 rounded-xl border border-black/10 text-[15px] leading-relaxed"
      style={{
        background: "var(--paper-raised)",
        color: "var(--ink-soft)",
      }}
    >
      Loading stored problem statements and source references…
    </div>
  );
}

export function DiscoveryErrorState({
  error,
  onRetry,
  retrying,
}: {
  error: string;
  onRetry: () => void;
  retrying: boolean;
}) {
  return (
    <div
      role="alert"
      className="p-6 rounded-xl border text-[15px] flex flex-wrap items-center justify-between gap-4"
      style={{
        borderColor: "var(--itch-high)",
        background: "var(--paper-raised)",
      }}
    >
      <div>
        <p className="font-semibold text-base" style={{ color: "var(--itch-high)" }}>
          Could not load stored catalog
        </p>
        <p className="text-[13px] mt-1 leading-relaxed" style={{ color: "var(--ink-soft)" }}>
          {error}
        </p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="px-4 py-2 rounded-full text-[13px] font-medium border border-black/20 transition-all duration-200 hover:border-black/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] disabled:opacity-50"
        style={{ color: "var(--ink)" }}
      >
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}
