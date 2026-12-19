/**
 * Validates external URLs for safe rendering in anchor tags.
 * Permits only http: and https: protocols.
 */
export function safeHttpUrl(rawUrl: string | null | undefined): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}
