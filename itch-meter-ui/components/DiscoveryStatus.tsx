"use client";

export function DiscoveryLoadingState() {
  return (
    <div
      role="status"
      className="p-6 rounded-lg border text-sm"
      style={{
        borderColor: "var(--line)",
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
      className="p-5 rounded-lg border text-sm flex flex-wrap items-center justify-between gap-3"
      style={{
        borderColor: "var(--itch-high)",
        background: "var(--paper-raised)",
      }}
    >
      <div>
        <p className="font-medium" style={{ color: "var(--itch-high)" }}>
          Could not load stored catalog
        </p>
        <p className="text-xs mt-1" style={{ color: "var(--ink-soft)" }}>
          {error}
        </p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className="px-4 py-1.5 rounded-full text-xs font-medium border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] disabled:opacity-50"
        style={{ borderColor: "var(--ink)", color: "var(--ink)" }}
      >
        {retrying ? "Retrying…" : "Retry"}
      </button>
    </div>
  );
}
