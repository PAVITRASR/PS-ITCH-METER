function scoreColor(score: number): string {
  if (score < 34) return "var(--itch-low)";
  if (score < 67) return "var(--itch-mid)";
  return "var(--itch-high)";
}

const ARC_RADIUS = 58;
const ARC_LENGTH = Math.PI * ARC_RADIUS;

export default function ItchMeter({
  score,
  label = "Itch score",
  variant = "bar",
}: {
  score: number | null;
  label?: string;
  variant?: "bar" | "arc";
}) {
  const isUnavailable = score === null || Number.isNaN(score);

  if (variant === "arc") {
    if (isUnavailable) {
      return (
        <div
          className="flex flex-col items-center"
          aria-label={`${label}: unavailable because validated user-experience evidence is missing or not yet established`}
        >
          <div className="relative w-40 h-24">
            <svg
              viewBox="0 0 160 94"
              className="w-full h-full overflow-visible"
              aria-hidden="true"
            >
              <path
                d="M 22 82 A 58 58 0 0 1 138 82"
                fill="none"
                stroke="var(--line)"
                strokeWidth="8"
                strokeLinecap="round"
                strokeDasharray="6 6"
              />
            </svg>
            <div className="absolute inset-x-0 bottom-1 flex flex-col items-center">
              <span
                aria-hidden="true"
                className="font-display text-3xl font-semibold tabular-nums leading-none"
                style={{ color: "var(--ink-soft)" }}
              >
                N/A
              </span>
              <span
                aria-hidden="true"
                className="text-[13px] font-mono uppercase tracking-wider mt-1.5"
                style={{ color: "var(--ink-soft)" }}
              >
                Unscored
              </span>
            </div>
          </div>
          <span className="sr-only">
            Itch score unavailable: validated user-experience evidence is missing or has not been established.
          </span>
        </div>
      );
    }

    const clamped = Math.max(0, Math.min(100, score));
    const roundedValue = Math.round(clamped * 10) / 10;
    const color = scoreColor(clamped);
    const dashOffset = ARC_LENGTH * (1 - clamped / 100);

    return (
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={roundedValue}
        aria-valuetext={`${clamped.toFixed(0)} out of 100`}
        className="flex flex-col items-center"
      >
        <div className="relative w-40 h-24">
          <svg
            viewBox="0 0 160 94"
            className="w-full h-full overflow-visible"
            aria-hidden="true"
          >
            <path
              d="M 22 82 A 58 58 0 0 1 138 82"
              fill="none"
              stroke="var(--line)"
              strokeWidth="8"
              strokeLinecap="round"
            />
            <path
              d="M 22 82 A 58 58 0 0 1 138 82"
              fill="none"
              stroke={color}
              strokeWidth="8"
              strokeLinecap="round"
              strokeDasharray={ARC_LENGTH}
              strokeDashoffset={dashOffset}
              style={{ transition: "stroke-dashoffset 300ms ease" }}
            />
          </svg>
          <div className="absolute inset-x-0 bottom-1 flex items-baseline justify-center gap-1">
            <span
              aria-hidden="true"
              className="font-display text-3xl font-semibold tabular-nums leading-none"
              style={{ color }}
            >
              {clamped.toFixed(0)}
            </span>
            <span
              aria-hidden="true"
              className="font-mono text-[13px] tabular-nums"
              style={{ color: "var(--ink-soft)" }}
            >
              /100
            </span>
          </div>
        </div>
      </div>
    );
  }

  if (isUnavailable) {
    return (
      <div
        className="flex items-center gap-3"
        aria-label={`${label}: unavailable because validated user-experience evidence is missing or not yet established`}
      >
        <div
          aria-hidden="true"
          className="flex-1 h-2 rounded-full border border-dashed"
          style={{ borderColor: "var(--line)", background: "transparent" }}
        />
        <span
          aria-hidden="true"
          className="font-display text-base font-semibold tabular-nums shrink-0"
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
        className="flex-1 h-2 rounded-full"
        style={{ background: "var(--line)" }}
      >
        <div
          className="h-2 rounded-full transition-all"
          style={{ width: `${clamped}%`, background: color }}
        />
      </div>
      <span
        aria-hidden="true"
        className="font-display text-xl font-semibold tabular-nums shrink-0"
        style={{ color }}
      >
        {clamped.toFixed(0)}
      </span>
    </div>
  );
}
