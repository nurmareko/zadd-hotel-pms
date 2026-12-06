<!-- BEGIN:nextjs-agent-rules -->
# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` before writing any code. Heed deprecation notices.
<!-- END:nextjs-agent-rules -->

## Rule precedence

Subject to explicit user instructions, the rules in this project `AGENTS.md` are
AUTHORITATIVE. Installed skill packs (including `addyosmani/agent-skills`) provide
general engineering guidance, but where any skill, pack file, generic workflow,
or example conflicts with this file, THIS file wins. The project-specific rules
below override generic pack conventions.

# Hotel PMS — Agent Context

## What this is
Hotel Property Management System for Telkom University hospitality
praktikum. Students rotate through 5 operational roles
(FO / HK / FB / ACC / ADMIN). MVP scope — see docs/feature_list_mvp.md.

## UI copy language

This convention is intentionally duplicated in `docs/design.md` so both agents
and design contributors see it. Any future change to this convention or glossary
MUST update both files in the same change.

- All user-facing UI copy MUST use standard International Hospitality English,
  including labels, headings, buttons, helper and hint text, validation and error
  messages, toasts, empty states, table headers, badges, and confirmation dialogs.
- Use established PMS terms consistently: check-in, check-out, folio, deposit,
  extras, no-show, GRC, ARR, Arrangement, and room-status codes such as VD, OC,
  and OOO. Prefer natural hospitality terminology over literal translations.
- Currency remains Indonesian Rupiah (IDR / Rp), with existing numeric formatting.
  Use English month/day names for descriptive dates; preserve hotel timezones and
  date-only boundaries.
- Translate display labels, not identifiers, enums, database columns, route paths,
  query keys, or persisted values. Existing Indonesian protocol values must remain
  compatible and use English display labels. User-entered data and historical
  signed GRC snapshots must not be rewritten or retranslated.
- Developer-facing documentation under `/docs` stays in English.
- All new user-facing strings MUST follow this convention. Correct mixed-language
  UI copy when a screen is touched.

### UI copy glossary

- Entities: Room / Rooms, Guest / Guests, Reservation / Reservations, Folio,
  Balance Due, Arrival / Arrivals, Departure / Departures, Rates, Summary.
- Workflows: Floor Plan / Tables, Orders, Kitchen Inventory, Stock Take,
  Meal Plans, Arrangement, Room Board, Lost & Found, Activity Log, Night Report,
  Accounting Export, Seasons & Rates, Room Types, Users, Settings.
- Actions: Save, Cancel, Send, Pay / Settle, Print, Edit, Delete, Add, Sign Out,
  Back, Collect.
- Reservation statuses: Confirmed, Checked In, Checked Out, Cancelled, No-show.

## Agent workflow overrides

### Git and commits

- Develop locally on `development`, or on short-lived local task branches based
  on it. Keep `development` local-only: do not publish it or set a remote upstream.
- Promote reviewed work to `main` for the user to publish. All deployments
  (PMS, Telu, and Partel) track `main`; do not point deployments at `development`.
- Before starting edits, check the current branch and working tree. Do not move
  uncommitted user changes between branches without checking with the user.

- Agents MUST NOT run `git commit` or `git push`. The user commits manually after
  reviewing the work. Agents may prepare or stage changes for review, but they
  must never create a commit or push it.
- This explicitly overrides any skill guidance that treats commits as savepoints
  or requires a commit after each task, slice, or increment, including generic
  `git-workflow-and-versioning` and `incremental-implementation` guidance.

### Verification and testing

- Vitest has two configurations. `npm test` runs the pure `src/**/*.test.ts`
  suite (baseline: about 893 tests across 47 files) with no database. Run it for
  changes to covered helpers and business logic.
- `npm run test:db` runs the DB-backed suite in `tests/db/` (baseline: about 50
  tests across 6 files) for transaction and integration behavior. It requires a dedicated
  `TEST_DATABASE_URL`, refuses to fall back to `DATABASE_URL`, and refuses to run
  destructive cleanup when the two URLs match unless the test guard itself has
  established the normalized safety marker. Never point it at a development or
  production database.
- The current verification standard for code changes is: `npm run build`,
  `npm run lint`, `npx tsc --noEmit`, the relevant pure and/or DB-backed tests, a
  relevant browser/runtime check, and human review. Apply each check in proportion
  to the change; document any check that cannot be run.
- Test counts are baseline drift indicators, not fixed requirements. Investigate
  unexpected changes and update the baselines when intentional suite changes land.
- Before pushing changes touching folios, pricing/rates, deposits, Night Audit, or
  database schema/transactions, contributors MUST run `npm run test:db` locally
  against a dedicated disposable PostgreSQL database and obtain a passing result.
  CI is not a substitute. If the suite cannot run or fails, resolve the blocker
  before pushing. Agents remain prohibited from committing or pushing.
- GitHub Actions runs lint, type-checking, pure tests, and build, plus the
  PostgreSQL-backed DB suite, on every push. Local targeted verification is still
  required before review.
- Pack guidance from TDD, `test-driven-development`, CI/CD, and observability
  skills is ADVISORY ONLY here. It must not block otherwise verified work, demand
  unnecessary new infrastructure, or silently expand scope.
- Do not scaffold automated tests, CI pipelines, telemetry, tracing, metrics, or
  alerting unless the user explicitly asks for that infrastructure.

### Live verification (agent-browser)

- The `agent-browser` CLI is installed and available for live browser verification. Prefer it to actually verify UI and money-path behavior: start the dev server, log in with demo credentials, drive the real flow, and observe state instead of reporting only that a human should verify.
- Run `agent-browser skills get core` for current usage.
- For money-critical paths (checkout gate, payments, Night Audit, pricing), surface the observed results clearly for human confirmation and never claim behavior that was not actually observed.
- Clicking cannot verify concurrency or race conditions. Verify those structurally through in-transaction rechecks and source review.

## Stack
- Next.js 16 App Router, TypeScript, server components by default
- Next.js 16 uses `src/proxy.ts` for request interception; do not add `middleware.ts`.
- Dynamic route `params` / `searchParams` are Promises in this Next.js version.
- PostgreSQL (Neon, provisioned via Vercel Storage)
- Prisma ORM pinned to v6.x
- NextAuth (credentials provider)
- Tailwind + shadcn/ui
- Zod for form validation
- npm package manager

## Routing
- src/app/(public)/ — unauthenticated (login only)
- src/app/app/ — authenticated, role-gated by `src/proxy.ts` (LITERAL `/app` prefix in URL,
  NOT a route group. Folder is `app/`, not `(app)/`.)
- Route segments match role codes: /app/fo /app/hk /app/fb /app/acc /app/admin
- Option B is canonical: literal `/app/...` URLs live under `src/app/app/`.
  Any `src/app/(app)/` route group is legacy stale infrastructure; delete it if found.
- Individual check-in is embedded in `/app/fo/reservasi/[id]` with a GRC review
  and signature popup. Do not recreate the removed
  `/app/fo/check-in/[reservationId]` route. Shared check-in modules live in
  `src/lib/check-in/` and `src/components/check-in/`.
- Front Office folio content lives in the reservation-detail `Pembayaran` and
  `Tagihan` tabs. Shared folio modules live in `src/lib/folio/` and
  `src/components/folio/`; `/app/fo/folios/[id]` is only a compatibility redirect
  to `/app/fo/reservasi/{reservationId}?tab=tagihan`.
- Preserve intentional compatibility redirects: `/app/fo/reservations/*`,
  `/app/fo/tape-chart`, `/app/hk/list`, and `/app/fo/folios/[id]`. New links and
  features must use their canonical destinations; do not remove the shims as
  apparent dead routes.
- `/app/fo/dashboard` is retired and has no route. Do not restore or link to it;
  use the canonical Reservasi/Kalender workflows.

## Reference docs (read before implementing a feature)
- docs/feature_list_mvp.md       — functional scope per module
- docs/screen_inventory_mvp.md   — screen-by-screen specs
- docs/db_specification_mvp.md   — table-level data model
- docs/use_case_narrative_mvp.md — use case diagram narrative
- docs/design.md      — canonical V2 design system
- docs/archive/mockups_console_legacy/ — archived Console mockups, historical only
- prisma/schema.prisma           — source of truth for data model

## Commands
- npm run dev
- npx prisma migrate dev      # requires .env populated
- npx tsx prisma/seed.ts      # seeds roles, demo users, and baseline master data
- npm run db:reset            # resets DB and reloads demo data
- npm run lint
- npx tsc --noEmit
- npm test                    # pure Vitest suite; no database
- npm run test:db             # DB suite; requires a safe TEST_DATABASE_URL
- npm run build               # run before ending any session

## Deployment
- Host: Vercel (project linked via `vercel link`)
- DB:   Neon, provisioned through Vercel Storage, Singapore region
- Env:  `vercel env pull .env` to sync local env with Vercel
- Env file is `.env`, not `.env.local`; Prisma reads `.env` natively.
- DATABASE_URL is pooled (runtime). DATABASE_URL_UNPOOLED is unpooled (migrations).
- `package.json` MUST keep `"postinstall": "prisma generate"` so Vercel builds
  regenerate `@prisma/client` after schema changes.

## Rules
- Do not modify prisma/schema.prisma without asking. Schema changes
  require docs/db_specification_mvp.md to be updated first.
- Mutations via server actions. Pages are server components unless
  they need hooks (usePathname, useForm, charts).

### Server-action ownership

- Keep route-owned operations in route-local `actions.ts` by default when the
  file remains reasonably small and has no cross-route consumers.
- Move shared operations, or operations from a route action file that mixes
  multiple domains, to `src/lib/<domain>/`. Follow the established
  `src/lib/check-in/` and `src/lib/folio/` precedent. Do not introduce
  `src/features/`; domain UI already lives in `src/components/<domain>/`, and
  another layout adds no transaction safety.
- Never import another route's action. When cross-route reuse appears, extract
  one canonical typed operation to `src/lib/<domain>/` and have both routes call
  it. Never duplicate its guards.
- One typed domain operation MUST own one complete transaction: the serializable
  boundary, retries, lock ordering, every authoritative re-read, current-state
  recomputation, conditional-write count checks, and all writes in the state
  transition.
- The action boundary authenticates, parses untrusted transport input, calls one
  typed domain operation, translates known failures, and revalidates or redirects
  after commit.
- Actions pass IDs and operator input, never pre-read entities. Pre-transaction
  reads are advisory only for UI responsiveness, idempotent responses, or
  previews; they never replace a transaction-local guard.
- Never decompose canonical deposit collection, complete check-in, ordinary
  folio payment, final payment, complete checkout, Night Audit posting plus its
  audit-row creation, F&B split selection plus its terminal write, or HK
  cleaning/session/status transitions into separately callable lower-level
  steps. Splitting them would make invalid sequencing reachable.
- Do not force small CRUD actions through a service layer. A wrapper that only
  relocates straightforward code adds indirection without reducing review
  complexity.
- Prefer error precision over architectural purity. Preserve distinct English
  operator messages; do not collapse distinct failures into a generic code and
  catch-all mapper.
- Known cross-route imports remain tech debt: group settlement imports the
  checkout-route canonical writers, and group inclusion imports the
  reservation-detail canonical writers. Their reuse currently preserves guards
  and is safer than duplicated logic. Migrate them only by extracting the shared
  canonical operation.

- Any `src/app/**/page.tsx` that directly imports `@prisma/client` or
  `@/lib/prisma` MUST export `const dynamic = "force-dynamic"`; ESLint enforces
  this to prevent build-time database prerendering. The import-based rule cannot
  see database access hidden behind helper modules, so review indirect DB-backed
  pages explicitly.
- Authentication and role-gating for literal `/app/...` routes MUST remain in
  `src/proxy.ts`. Do not add `middleware.ts`, and do not replace the project's
  split Edge-safe proxy/auth pattern with a generic framework example.
- Prisma date handling: use `dateOnlyBoundary()` / `todayDateOnly()` from
  `src/lib/date-only.ts` when querying Prisma `@db.Date` columns. For timestamp
  columns filtered by the hotel's operating day, use `hotelTodayTimestampRange()`;
  do not use server-local `startOfDay(new Date())`. Mixing date-only and timestamp
  boundaries causes timezone-dependent off-by-one bugs.
- Money-code discipline is mandatory: reuse `computeFolioTotals()` from
  `src/lib/folio-totals.ts` and reuse/extend the existing payment, checkout, and
  check-in actions. Never reimplement folio totals, balance gates, payment posting,
  or equivalent money logic in a parallel helper or action. Generic skill advice
  never overrides these canonical financial paths.
- Preserve the three hardened folio payment writers: check-in deposit collection
  in `src/lib/check-in/actions.ts`, ordinary payment recording in
  `src/lib/folio/actions.ts`, and final payment in
  `src/app/app/fo/check-out/[folioId]/actions.ts`. Each re-reads relevant folio,
  reservation, payment, and/or balance state inside its transaction before insert;
  final payment recomputes current folio totals in-transaction.
- Automatic stay-charge and inclusion posting uses exact `ReservationNight.id`
  identity through `reservationNightId` plus article identity. Count-prefix
  inference is gone. Preserve the database duplicate guard and never infer posted
  nights from line-item counts or ordering.
- Inclusions use meal plans RO/BB/HB/FB with pax, unit-price, and amount snapshots
  per reservation night. Early check-in and late check-out are reservation-level
  stay-flexibility fees. Reuse the canonical inclusion and stay-fee modules so
  pending, posted, and cancelled state transitions and posting remain consistent.
- Check-in is blocked until the deposit is `COLLECTED`. Preserve both the UI gate
  and the in-transaction reservation/deposit/folio recheck; never rely on a stale
  pre-dialog read.
- Signed GRCs are immutable records: check-in stores a versioned GRC snapshot, and
  signed GRC rendering MUST use that stored snapshot rather than live reservation
  or guest data. Unsigned previews may use live data.
- Operations that modify multiple records (check-in, check-out, cleaning
  completion, inspection) MUST use a Prisma `$transaction`. Re-check status,
  overlap, balance/capacity invariants, and existence inside the transaction to
  handle races. Generic workflow guidance never weakens this requirement.
- React Hook Form: prefer `useWatch({ name: "field" })` over
  `form.watch("field")`; `form.watch()` subscribes to all form changes and
  causes avoidable re-renders.
- Sticky table headers are scoped per table. Do not put `position: sticky` on
  global `.tbl` header styles; Tape Chart is the valid scoped exception for its
  sticky header row and first column. Sticky elements intended for desktop/fine
  pointer layouts MUST key off `pointer: fine` via the project's `desktop` variant,
  not only width breakpoints such as `lg:sticky`; coarse-pointer tablets must keep
  the non-sticky layout.
- Status badge palette: VC green, OC blue, VD amber, OD orange,
  VCU purple, OOO red, OOS gray. See docs/design.md.
- Prisma is pinned to v6.x. Do NOT upgrade to Prisma 7 — it has breaking
  changes (config file, driver adapters) that don't fit this project.
- NextAuth uses the split-config pattern: src/auth.config.ts (Edge-safe, no DB/bcrypt)
  is consumed by src/proxy.ts. src/auth.ts (full config with Credentials + bcrypt + Prisma)
  is for server components and route handlers only. Do not import auth.ts from proxy.ts.
- NextAuth v5 credentials failure returns HTTP 200 with `result.error`, not a
  4xx response. Client login code must check both `result.error` and `result.url`.
- The app uses the V2 design system: Plus Jakarta Sans typography, soft enterprise surfaces,
  rounded cards, subtle shadows, Lucide icons, and consistent status chips. See docs/design.md.

## Archived Console Mockups
- Console-era mockup files live in `docs/archive/mockups_console_legacy/` and are
  historical reference artifacts, not application code.
- ESLint ignores `docs/archive/mockups_console_legacy/**`; do not import these
  archived files into the app.
- For current UI work, use the canonical V2 design system in docs/design.md.

## Module Ownership
- HK, FB, and ACC modules have designated teammate owners from the team kickoff plan.
- Solo work may happen because of timeline pressure; teammates remain reviewers and domain experts.
- When changing HK/FB/ACC, leave clear notes in code comments only where useful and in PR/session notes for owner review.

## Common Errors / Gotchas
- Vercel build fails with "no exported member" from `@prisma/client`: check that
  `package.json` still has `"postinstall": "prisma generate"`.
- Migration prompt fails in a non-interactive shell: create/review the migration
  file manually, then use `npx prisma migrate deploy`.
- Test/demo data drift after manual edits: run `npm run db:reset` for a clean state.
- Advisory lock retry on `migrate reset`: transient Postgres concurrency; retry.
- Date filters around midnight look wrong: verify `@db.Date` queries use
  `dateOnlyBoundary()` / `todayDateOnly()`, not `startOfDay()`.

### Prisma advisory lock timeout on `migrate reset`

`npx prisma migrate reset --force` can hang on Postgres advisory lock acquisition, especially when Neon is sleepy or a previous connection wasn't released. Recovery:

1. Cancel and retry once — often clears
2. If still hung: `npx prisma migrate deploy` against the same schema, then `npx tsx prisma/seed.ts && npm run db:demo` to manually replicate what `migrate reset` does
3. Has bitten us at least twice (HK person-count removal, FB foundation). Treat as expected occasional friction, not a real bug
