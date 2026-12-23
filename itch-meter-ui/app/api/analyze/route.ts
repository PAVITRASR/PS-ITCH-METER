import { NextRequest, NextResponse } from "next/server";
import { analyzeProblemStatement } from "@/lib/evidence/analyzer";
import {
  mapUpstreamErrorToHttp,
  parseBoundedJsonBody,
  validateAnalyzeBody,
} from "@/lib/apiValidation";
import { enforceRateLimit } from "@/lib/rateLimit";

export const maxDuration = 60;

export async function POST(req: NextRequest) {
  try {
    const parsed = await parseBoundedJsonBody(req);
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: parsed.status });
    }

    const validated = validateAnalyzeBody(parsed.body);

    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }

    const rateDecision = await enforceRateLimit(req, "analyze");
    if (!rateDecision.allowed) {
      return NextResponse.json(
        { error: rateDecision.error },
        { status: rateDecision.status, headers: rateDecision.headers }
      );
    }

    const result = await analyzeProblemStatement(validated.statement);
    return NextResponse.json(result, { headers: rateDecision.headers });
  } catch (err) {
    console.error("Analyze route failed:", err instanceof Error ? err.message : err);
    const mapped = mapUpstreamErrorToHttp(
      err,
      "Analysis failed. Please try again."
    );
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
}
