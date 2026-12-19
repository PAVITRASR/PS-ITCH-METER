import type { ValidatedEvidence } from "./types";

function recencyWeight(daysOld: number): number {
  if (daysOld <= 30) return 1.0;
  if (daysOld <= 90) return 0.75;
  if (daysOld <= 180) return 0.5;
  return 0.25;
}

/**
 * Computes the mathematical Itch Score ONLY from validated user-experience evidence.
 * Returns null when no validated user-experience evidence exists so authoritative
 * publications or missing evidence never produce a misleading demand score.
 */
export function computeUxItchScore(uxEvidence: ValidatedEvidence[]): {
  score: number | null;
  note: string;
} {
  if (uxEvidence.length === 0) {
    return {
      score: null,
      note: "Not calculated — no validated user-experience evidence found. Authoritative records alone are never scored as user frustration.",
    };
  }

  const now = Date.now();
  let total = 0;

  for (const item of uxEvidence) {
    const rawEngagement = (item.points ?? 0) + (item.num_comments ?? 0) * 2;
    // Complaint records (e.g., CFPB) represent verified submissions even without upvotes
    const engagement = Math.max(1, rawEngagement);

    let weight = 0.5;
    if (item.published_at) {
      const ts = Date.parse(item.published_at);
      if (!Number.isNaN(ts)) {
        const days = Math.max(0, (now - ts) / 86_400_000);
        weight = recencyWeight(days);
      }
    }

    total += engagement * weight;
  }

  const uniqueSources = new Set(uxEvidence.map((e) => e.source_id)).size;
  const diversityCount = Math.max(uxEvidence.length, uniqueSources);
  const diversityMultiplier = Math.min(diversityCount, 5) / 5;
  const raw = total * (0.5 + 0.5 * diversityMultiplier);
  const score = Math.min(100, Math.round(10 * Math.log10(raw + 1) * 5 * 10) / 10);

  return {
    score,
    note: `Calculated strictly from ${uxEvidence.length} validated user-experience source(s) across ${uniqueSources} platform(s).`,
  };
}
