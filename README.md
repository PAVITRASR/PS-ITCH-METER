# PS ITCH METER

**PS ITCH METER** is an evidence-backed problem discovery platform that surfaces recurring user frustrations from live community discussions, developer trackers, and authoritative domain sources—separating verified user-experience pain from regulatory or academic context.

---

## Core Evidence Principles

1. **Authoritative vs. User-Experience Separation:** Regulatory filings, clinical studies, policy research, and product landing pages provide **Authoritative** context; complaint registries, Q&A communities, developer issues, and community reviews provide **User-Experience (UX)** evidence.
2. **UX-Only Itch Score Locks:** The mathematical Itch Score (`0–100`) is computed **strictly** from validated UX evidence (`lib/evidence/scoring.ts`). When zero UX evidence is validated, the score remains `null` (`N/A`)—authoritative literature or commercial tools never fabricate user demand.
3. **Anti-Single-Source Gap Guard:** A `"gap_found"` verdict requires either at least **2 validated UX sources** or at least **1 grounded `unmet_pain_items` entry**; otherwise `gap_verdict` locks to `"insufficient_evidence"`.
4. **Deterministic Grounding:** Cited solution/pain URLs are verified against accepted candidates, metadata-only records cannot enter UX evidence, and synthetic query-echo wrappers are deterministically rejected.

---

## System Architecture

```mermaid
flowchart LR
  subgraph Batch["Offline Batch Discovery Pipeline (Python)"]
    HN["scripts/scrape_hn.py<br/>--domain / --dry-run"] -->|"raw_id dedup<br/>on_conflict=raw_id"| RAW[("Supabase<br/>public.raw_posts")]
    RAW -->|"paginated unclustered posts<br/>429 & 5xx retry safety"| CE["scripts/cluster_and_enrich.py<br/>Groq openai/gpt-oss-120b"]
    CE -->|"SHA-256 cluster_fingerprint<br/>UX-only itch_score"| PS[("Supabase<br/>public.problem_statements")]
  end

  subgraph Live["Live Gap Analyzer & Evidence Explorer (Next.js App Router)"]
    UI["/analyze & /explore & /"] -->|"POST /api/analyze<br/>16 KB body cap · PG RPC rate limit"| CLS["Open-Domain Classifier<br/>direct / adjacent / complaints"]
    CLS -->|"Pass 1"| RET["Domain-Aware Retrieval<br/>Web Search · GitHub · HN · PubMed · SEC · SE · OpenAlex"]
    RET --> JINA["Jina Reader (r.jina.ai)<br/>SSRF-guarded snippet enrichment"]
    JINA --> VAL["Semantic Validator & Gap Guard<br/>Pass 1 grounding"]
    VAL -->|"If <2 UX items & named tools"| P2["Pass 2 Complaint Sweep<br/>Targeted product reviews -> UX"]
    P2 --> OUT["Bento Summary, Arc Gauge &<br/>/sources Tabbed Evidence Explorer"]
    VAL -->|"If >=2 UX items or no Pass 2"| OUT
  end

  PS -->|"Public read-only RLS"| UI
```

---

## Technology Stack

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Frontend & API Routes** | Next.js 16 (App Router, Turbopack), React 19, Tailwind CSS v4 | Dashboard (`/`), Catalog (`/explore`), Live Analyzer (`/analyze`), Evidence Explorer (`/sources`), and API handlers |
| **Type Safety** | TypeScript 5 | End-to-end typed evidence pipeline, schema types, and deterministic guards |
| **Database & Rate Limiting** | Supabase / PostgreSQL 17 | Public `raw_posts` / `problem_statements` catalog with RLS + atomic `consume_rate_limit` RPC |
| **AI Reasoning** | Groq API (`openai/gpt-oss-120b`) | Domain classification, batch clustering/enrichment, and grounded evidence validation |
| **Live Web & Tool Search** | Exa API / Tavily API + GitHub Repos + Open Data APIs | Free-tier web/commercial discovery, OSS alternatives, and community review sweeps |
| **Page Enrichment** | Jina Reader (`https://r.jina.ai/`) | Timeout-bounded markdown reading for thin search snippets with SSRF validation |
| **Batch Ingestion** | Python 3.12 (`requests`) | Hacker News Algolia scraping and incremental Groq clustering into Supabase |

---

## Local Setup

### 1. Python Ingestion Pipeline (`scripts/`)

1. Install Python dependencies (Python 3.12+ recommended):

   ```powershell
   python -m pip install -r scripts/requirements.txt
   ```

2. Create a root `.env` or `.env.local` from [`.env.example`](file:///c:/Users/PAVITRA%20SRI/Documents/PS%20ITCH%20METER/.env.example) with `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, and `GROQ_API_KEY`.

3. Preview or run ingestion (note: PowerShell 5.1 uses `;` rather than `&&` for chaining):

   ```powershell
   # Preview Hacker News scrape without writing to Supabase
   python scripts/scrape_hn.py --domain devtools --dry-run

   # Run live scrape (supported: fintech, devtools, security, ai_tooling, healthcare)
   python scripts/scrape_hn.py --domain fintech

   # Preview unclustered posts & Groq batch plan without API calls or DB writes
   python scripts/cluster_and_enrich.py --domain fintech --batch-size 40 --dry-run

   # Run clustering & enrichment (default batch size: 40)
   python scripts/cluster_and_enrich.py --domain fintech
   ```

> **Windows PowerShell tip:** Both Python scripts automatically configure UTF-8 `stdout`/`stderr` (`errors="replace"`) and print the active `supabase_host` and `.env` file source at startup so staging vs. production targets stay visible.

---

### 2. Next.js Application (`itch-meter-ui/`)

1. Install dependencies:

   ```powershell
   Set-Location "itch-meter-ui"
   npm install
   ```

2. Copy [`itch-meter-ui/.env.example`](file:///c:/Users/PAVITRA%20SRI/Documents/PS%20ITCH%20METER/itch-meter-ui/.env.example) to `itch-meter-ui/.env.local` and configure:
   - **Browser-safe (`NEXT_PUBLIC_*`):** `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - **Server-only required:** `GROQ_API_KEY`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`
   - **Server-only optional (free tier):** `EXA_API_KEY`, `TAVILY_API_KEY`, `GITHUB_TOKEN`, `OPENALEX_API_KEY`, `RATE_LIMIT_SALT`

3. Start the development server:

   ```powershell
   npm run dev
   ```

Available `itch-meter-ui/package.json` scripts:
- `npm run dev` — Run Next.js dev server
- `npm run build` — Create production build
- `npm run start` — Serve production build
- `npm run lint` — Run ESLint

---

## Database Migrations & Security Highlights

Ordered SQL migrations under `supabase/migrations/`:

1. [`20261210000001_phase1_rls_and_privileges.sql`](file:///c:/Users/PAVITRA%20SRI/Documents/PS%20ITCH%20METER/supabase/migrations/20261210000001_phase1_rls_and_privileges.sql) — Enables RLS on `raw_posts` and `problem_statements`, grants read-only `SELECT` to `anon`/`authenticated`, and reserves writes for `service_role`.
2. [`20261211000001_api_rate_limits.sql`](file:///c:/Users/PAVITRA%20SRI/Documents/PS%20ITCH%20METER/supabase/migrations/20261211000001_api_rate_limits.sql) — Creates `public.api_rate_limits` and hardened `SECURITY DEFINER` RPC `public.consume_rate_limit` (`service_role` execute-only, `SET search_path = ''`, bounded cleanup).
3. [`20261213000001_phase4c4_cluster_reconciliation.sql`](file:///c:/Users/PAVITRA%20SRI/Documents/PS%20ITCH%20METER/supabase/migrations/20261213000001_phase4c4_cluster_reconciliation.sql) — Reconciles legacy duplicate clusters with restricted archive/backup tables and enforces `cluster_fingerprint` uniqueness + `chk_problem_statements_non_empty_sources`.
4. [`20261223000001_phase2_indexes_and_privileges.sql`](file:///c:/Users/PAVITRA%20SRI/Documents/PS%20ITCH%20METER/supabase/migrations/20261223000001_phase2_indexes_and_privileges.sql) — Adds composite query indexes (`idx_raw_posts_domain_points_id`, `idx_problem_statements_domain_created`) and revokes PostgreSQL 17 `MAINTAIN` from `PUBLIC`, `anon`, and `authenticated`.

Security controls implemented in the application:
- **Fail-closed shared rate limiting:** `POST /api/analyze` (5/IP/min, 30 global/min) and `POST /api/business-ideas` (10/IP/min, 60 global/min) fail closed with HTTP `503` on database/credential unavailability and return HTTP `429` + `Retry-After` / `X-RateLimit-*` headers using HMAC-SHA256 hashed IPs.
- **SSRF & link sanitization:** `toSafePublicFetchUrl()` rejects loopback, RFC1918, CGNAT, link-local/cloud metadata (`169.254.169.254`), `.local`/`.internal`, non-default ports, and URL credentials before Jina Reader requests; `safeHttpUrl()` strips credentialed links from the UI.
- **Bounded request parsing & security headers:** Streamed 16 KB JSON body cap (`413` rejection) in `/api/analyze` and `/api/business-ideas`, plus `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Content-Security-Policy` in `next.config.ts`.

---

## Verification & Testing

### Python Pipeline Tests

```powershell
python -m py_compile scripts/env_config.py scripts/scrape_hn.py scripts/cluster_and_enrich.py
python -m unittest scripts/tests/test_phase4c4_ingestion.py
```

### Frontend Lint, Build & Evidence Unit Suites (`itch-meter-ui/`)

```powershell
Set-Location "itch-meter-ui"
npm run lint
npx tsc --noEmit
npx next build

$outDir = Join-Path $env:TEMP "itch-meter-ts-tests"
if (Test-Path $outDir) { Remove-Item -Recurse -Force $outDir }
npx tsc --outDir $outDir --module commonjs --moduleResolution node --target ES2020 --esModuleInterop --skipLibCheck --strict --noEmit false tests/evidence-eligibility.test.ts tests/evidence-retrieval-4b2a.test.ts tests/evidence-retrieval-4b2b.test.ts tests/evidence-pipeline-e2e.test.ts tests/evidence-identity-4c1.test.ts tests/evidence-ranking-4c2.test.ts tests/gap-analyzer-upgrade.test.ts tests/security-hardening-phase4.test.ts
$env:NODE_PATH = (Resolve-Path "node_modules").Path
node --test "$outDir\tests\*.test.js"
Remove-Item -Recurse -Force $outDir
```

---

## Vercel Deployment Checklist

1. **Project Root Directory:** Set Vercel **Root Directory** to `itch-meter-ui`.
2. **Environment Variables (Production & Preview):**
   - Public: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - Server-only (encrypted): `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GROQ_API_KEY`
   - Optional enhancements: `EXA_API_KEY` or `TAVILY_API_KEY` (enables live web search & Pass 2 review sweeps), `GITHUB_TOKEN`, `OPENALEX_API_KEY`, `RATE_LIMIT_SALT`
3. **Database Prerequisites:** Confirm all 4 SQL migrations in `supabase/migrations/` are applied to the target Supabase project (`consume_rate_limit` RPC and `api_rate_limits` must exist for `/api/analyze` and `/api/business-ideas`).
4. **Function Timeouts:** `app/api/analyze/route.ts` exports `maxDuration = 60` and `app/api/business-ideas/route.ts` exports `maxDuration = 30` (ensure your Vercel plan tier supports the configured duration).
5. **Post-Deploy Smoke Test:**
   - Load `/` and `/explore` and verify stored catalog records render cleanly with numeric and `N/A` Itch Scores.
   - Submit a problem on `/analyze`, verify the 4-step pipeline stepper, bento summary + arc gauge, and click through to `/sources` tabbed Evidence Explorer.
   - Verify HTTP response headers (`Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, and `X-RateLimit-*` on `/api/analyze`).
