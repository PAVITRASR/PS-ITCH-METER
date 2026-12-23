import type { SupabaseClient } from "@supabase/supabase-js";
import type { ProblemStatement, RawPost } from "./supabaseClient";

const RAW_POST_ID_CHUNK_SIZE = 100;

/**
 * Collects unique, non-empty raw_post IDs referenced by problem statements.
 */
export function extractReferencedPostIds(
  statements: Array<Pick<ProblemStatement, "source_post_ids">>
): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];

  for (const st of statements) {
    for (const rawId of st.source_post_ids ?? []) {
      if (typeof rawId === "string" && rawId.trim() && !seen.has(rawId)) {
        seen.add(rawId);
        ids.push(rawId);
      }
    }
  }

  return ids;
}

/**
 * Fetches published problem statements and ONLY the raw_posts referenced by their
 * source_post_ids (chunked via .in("id", ...)), skipping raw_posts queries when empty.
 */
export async function fetchDiscoveryData(client: SupabaseClient): Promise<{
  statements: ProblemStatement[];
  postsById: Record<string, RawPost>;
  error: string | null;
}> {
  const { data: statements, error: stError } = await client
    .from("problem_statements")
    .select("*")
    .order("itch_score", { ascending: false })
    .limit(200);

  if (stError) {
    return { statements: [], postsById: {}, error: stError.message };
  }

  const statementList = (statements ?? []) as ProblemStatement[];
  const referencedIds = extractReferencedPostIds(statementList);

  if (referencedIds.length === 0) {
    return { statements: statementList, postsById: {}, error: null };
  }

  const postsById: Record<string, RawPost> = {};

  for (let i = 0; i < referencedIds.length; i += RAW_POST_ID_CHUNK_SIZE) {
    const chunk = referencedIds.slice(i, i + RAW_POST_ID_CHUNK_SIZE);
    const { data: posts, error: postError } = await client
      .from("raw_posts")
      .select("id, title, url, points, num_comments, source")
      .in("id", chunk);

    if (postError) {
      return { statements: [], postsById: {}, error: postError.message };
    }

    for (const post of (posts ?? []) as RawPost[]) {
      postsById[post.id] = post;
    }
  }

  return { statements: statementList, postsById, error: null };
}
