function scoreColor(score: number): string {
  if (score < 34) return "var(--itch-low)";
  if (score < 67) return "var(--itch-mid)";
  return "var(--itch-high)";
}

export default function ItchMeter({
  score,
  label = "Itch score",
}: {
  score: number | null;
  label?: string;
}) {
  if (score === null || Number.isNaN(score)) {
    return (
      <div
        className="flex items-center gap-3"
        aria-label={`${label}: unavailable because validated user-experience evidence is missing or not yet established`}
      >
        <div
          aria-hidden="true"
          className="flex-1 h-1.5 rounded-full border border-dashed"
          style={{ borderColor: "var(--line)", background: "transparent" }}
        />
        <span
          aria-hidden="true"
          className="font-display text-sm tabular-nums shrink-0"
          style={{ color: "var(--ink-soft)" }}
        >
          N/A
        </span>
        <span className="sr-only">
          Itch score unavailable: validated user-experience evidence is missing or has not been established.
        </span>
      </div>
    );
  }

  const clamped = Math.max(0, Math.min(100, score));
  const roundedValue = Math.round(clamped * 10) / 10;
  const color = scoreColor(clamped);

  return (
    <div
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={roundedValue}
      aria-valuetext={`${clamped.toFixed(0)} out of 100`}
      className="flex items-center gap-3"
    >
      <div
        aria-hidden="true"
        className="flex-1 h-1.5 rounded-full"
        style={{ background: "var(--line)" }}
      >
        <div
          className="h-1.5 rounded-full transition-all"
          style={{ width: `${clamped}%`, background: color }}
        />
      </div>
      <span
        aria-hidden="true"
        className="font-display text-lg tabular-nums shrink-0"
        style={{ color }}
      >
        {clamped.toFixed(0)}
      </span>
    </div>
  );
}
