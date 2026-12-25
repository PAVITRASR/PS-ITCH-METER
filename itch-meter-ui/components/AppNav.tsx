"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const NAV_ITEMS = [
  { href: "/", label: "Dashboard" },
  { href: "/explore", label: "Explore Problems" },
  { href: "/analyze", label: "Analyze a Problem" },
  { href: "/sources", label: "Evidence Explorer" },
] as const;

export default function AppNav() {
  const pathname = usePathname();

  return (
    <header
      className="border-b border-black/10 sticky top-0 z-20"
      style={{
        background: "var(--paper)",
      }}
    >
      <div className="max-w-7xl mx-auto px-6 lg:px-8 py-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-baseline gap-3">
          <Link
            href="/"
            className="font-display text-xl sm:text-2xl tracking-tight font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] rounded-sm"
            style={{ color: "var(--ink)" }}
          >
            ITCH METER
          </Link>
          <span
            className="text-[13px] hidden md:inline"
            style={{ color: "var(--ink-soft)" }}
          >
            Evidence-backed problem discovery
          </span>
        </div>

        <nav
          aria-label="Primary"
          className="flex items-center gap-2 overflow-x-auto pb-0.5 sm:pb-0 sm:flex-wrap"
        >
          {NAV_ITEMS.map((item) => {
            const isActive =
              item.href === "/"
                ? pathname === "/"
                : pathname === item.href || pathname.startsWith(`${item.href}/`);

            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={`px-3.5 py-1.5 rounded-full text-sm font-medium border whitespace-nowrap shrink-0 transition-all duration-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ink)] ${
                  isActive
                    ? "shadow-xs"
                    : "hover:border-black/25 hover:bg-black/[0.03]"
                }`}
                style={
                  isActive
                    ? {
                        background: "var(--ink)",
                        color: "var(--paper-raised)",
                        borderColor: "var(--ink)",
                      }
                    : {
                        background: "transparent",
                        color: "var(--ink)",
                        borderColor: "rgba(0, 0, 0, 0.1)",
                      }
                }
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
