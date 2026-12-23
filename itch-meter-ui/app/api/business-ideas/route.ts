import { NextRequest, NextResponse } from "next/server";
import { callGroqJson } from "@/lib/evidence/groqClient";
import {
  mapUpstreamErrorToHttp,
  parseBoundedJsonBody,
  validateBusinessIdeasBody,
} from "@/lib/apiValidation";
import { enforceRateLimit } from "@/lib/rateLimit";

export const maxDuration = 30;

type IdeaItem = { title: string; description: string };

export async function POST(req: NextRequest) {
  try {
    const parsedBody = await parseBoundedJsonBody(req);
    if (!parsedBody.ok) {
      return NextResponse.json(
        { error: parsedBody.error },
        { status: parsedBody.status }
      );
    }

    const validated = validateBusinessIdeasBody(parsedBody.body);

    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 });
    }

    const rateDecision = await enforceRateLimit(req, "business-ideas");
    if (!rateDecision.allowed) {
      return NextResponse.json(
        { error: rateDecision.error },
        { status: rateDecision.status, headers: rateDecision.headers }
      );
    }

    const {
      statement,
      gap_explanation: gapExplanation,
      existing_solutions: existingSolutions,
      affected_users: affectedUsers,
      demand_validated: demandValidated,
    } = validated;

    const prompt = `Given this problem statement and its evidence summary, brainstorm 3 possible business model directions.

Problem statement: ${JSON.stringify(statement)}
Demand validated by user-experience evidence: ${demandValidated ? "yes" : "no (unverified)"}
Gap: ${gapExplanation || "insufficient evidence"}
Existing solutions: ${existingSolutions || "unknown"}
Affected users: ${affectedUsers || "insufficient evidence"}

This is explicitly a speculative brainstorm, not a factual claim — you may propose plausible business models based on general knowledge of business models, clearly distinct from each other (e.g. different pricing models, different customer segments, different scopes). Keep each to 2-3 sentences.

Respond with ONLY a JSON object: {"ideas": [{"title": "...", "description": "..."}, ...]} with exactly 3 ideas.`;

    const parsed = await callGroqJson<{ ideas?: IdeaItem[] }>(prompt, {
      temperature: 0.6,
      maxTokens: 1200,
    });

    const ideas = Array.isArray(parsed.ideas)
      ? parsed.ideas.filter(
          (i): i is IdeaItem =>
            Boolean(i && typeof i.title === "string" && typeof i.description === "string")
        )
      : [];

    return NextResponse.json(
      { ideas, demand_validated: demandValidated },
      { headers: rateDecision.headers }
    );
  } catch (err) {
    console.error("Business ideas route failed:", err instanceof Error ? err.message : err);
    const mapped = mapUpstreamErrorToHttp(
      err,
      "Could not generate ideas. Please try again."
    );
    return NextResponse.json({ error: mapped.message }, { status: mapped.status });
  }
}
