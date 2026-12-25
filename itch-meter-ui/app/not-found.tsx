import Link from "next/link";

export default function NotFound() {
  return (
    <main className="max-w-7xl mx-auto px-6 lg:px-8 py-16">
      <section
        aria-label="Page not found"
        className="max-w-2xl mx-auto p-8 sm:p-10 rounded-xl border border-black/10 space-y-5"
        style={{ background: "var(--paper-raised)" }}
      >
        <p
          className="font-mono text-[13px] uppercase tracking-wider font-semibold"
          style={{ color: "var(--ink-soft)" }}
        >
          404 · Route Not Found
        </p>

        <h1 className="font-display text-3xl sm:text-4xl font-semibold leading-tight">
          This page isn&apos;t in the catalog
        </h1>

        <p
          className="text-[15px] sm:text-base leading-relaxed max-w-[70ch]"
          style={{ color: "var(--ink-soft)" }}
        >
          The URL you opened does not match an active discovery dashboard, stored catalog route, or live evidence pipeline view.
        </p>

        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Link
            href="/"
            className="px-5 py-2.5 rounded-full text-sm font-medium border border-black/15 transition-all duration-200 hover:border-black/30 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ background: "var(--paper)", color: "var(--ink)" }}
          >
            Back to Dashboard
          </Link>
          <Link
            href="/analyze"
            className="px-5 py-2.5 rounded-full text-sm font-medium transition-all duration-200 hover:opacity-90 hover:shadow-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)]"
            style={{ background: "var(--ink)", color: "var(--paper-raised)" }}
          >
            Analyze a Problem
          </Link>
        </div>
      </section>
    </main>
  );
}
