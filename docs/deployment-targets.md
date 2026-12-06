# Explicit deployment and database targets

One repository serves three independent Vercel projects:

| Target | Vercel project | Purpose |
| --- | --- | --- |
| `pms` | `zadd-hotel-pms` (existing) | Persistent shared local-development/demo database; preserve data during routine development |
| `partel` | `zadd-hotel-partel` (existing) | Independent Partel database |
| `telu` | `zadd-hotel-telu` (create manually) | Independent Telu database |

Use the target CLI for database administration and deployment. It never relinks the checkout's `.vercel`, swaps `.env`, imports another target's credentials, or runs a database check implicitly. Legacy `npm run dev`, `db:demo`, `db:reset`, and direct Prisma commands still use the old environment behavior and **bypass these guards**. Do not use them to administer named targets.

## One-time manual setup

1. In Vercel, retain the two existing projects and create `zadd-hotel-telu` from the same repository. Use the repository root, Next.js, `npm run build`, and the existing `postinstall: prisma generate`. Do not add migrations or seeds to builds/install hooks. Review Git automatic deployment settings **before** importing or pushing.
2. Provision independent PostgreSQL/Neon databases for each target. Never attach one integration/database to all three projects. The `pms` database is persistent: use reviewed migrations for routine changes, not resets. Reset only with explicit approval to delete its data and an appropriate backup. Telu and Partel data must remain independent of PMS and each other. Use distinct disposable databases for their Development and Preview environments; do not expose Production credentials to preview code.
3. Copy the real Project ID and owning Team/Organization ID from Vercel settings into `targets.json`. IDs and project names are non-secret. **Every operation fails closed until the selected IDs are configured**; verify configured IDs against the intended Vercel project. Never substitute guessed IDs or credentials. IDs, not display names, control Vercel selection.
4. For each environment you intend to use, replace its `databases` entry with the non-secret destination pin, for example (illustrative, not a real database):

   ```json
   {
     "host": "ep-your-endpoint.your-region.aws.neon.tech",
     "database": "neondb",
     "schema": "public",
     "port": "5432"
   }
   ```

   Use the **direct** endpoint hostname, not `-pooler`. Port defaults to `5432`. Both URL destinations must match the pin, including database/schema. Only Neon `*.neon.tech` pooled names are normalized. Other providers must use matching host/port destinations; this deliberately fails closed for unsupported pooler mappings. Pins cannot reuse a host/database across targets, or across Telu/Partel environments. PMS may intentionally share its persistent database between local development and the hosted demo. Preview code should not receive access unless explicitly intended. Pins are an operator-reviewed guard, not proof of infrastructure ownership: DNS aliases or incorrect pin configuration cannot be independently verified offline.
5. In **each project's appropriate environment**, configure `DATABASE_URL` (pooled runtime), `DATABASE_URL_UNPOOLED` (direct migrations), and authentication settings. Both URLs must be actual PostgreSQL URLs with username/password and database. There is no fallback from missing direct URL to pooled URL. Common Prisma/Neon URL options are allowlisted; unknown options and duplicate query keys fail closed. Do not configure `TEST_DATABASE_URL` on these targets.
6. Use Node.js 22+ (native `util.parseEnv`), installed npm dependencies, Git, and an authenticated Vercel CLI available as `vercel` on PATH. Log in separately with `vercel login`; this wrapper does not accept or forward token arguments or inherited token variables. Configure/pull only on a trusted workstation. Review the config, then commit it manually with the code.

No remote projects, environment variables, databases, domains, or Git settings are created by this implementation.

## Commands

```bash
npm run target -- --help
npm run target -- pms env:pull development
npm run target -- pms db:status development
npm run target -- pms db:migrate development
npm run target -- pms db:seed development
npm run target -- pms db:demo development
npm run target -- pms db:reset development

npm run target -- telu env:pull production
npm run target -- telu db:status production
npm run target -- telu db:migrate production
npm run target -- telu deploy production
npm run target -- partel deploy preview
```

Replace the target explicitly; there is no persistent active target. Environment defaults to **development** for everything except `deploy`, which requires explicit `preview` or `production`. Custom environments and branch-specific Preview env overrides are deliberately unsupported. Do not configure branch-specific Preview overrides when using this wrapper; the env pull obtains the project's generic Preview configuration.

| Operation | Effect |
| --- | --- |
| `env:pull` | Downloads the selected Vercel environment to a fresh private temporary file; validates database pins and both URLs, then atomically replaces `.targets/<target>.<environment>.env` with permissions `0600`. Does not access a database. |
| `db:status` | Explicit, read-only `prisma migrate status` against the direct URL. Success means migrations are up to date, **not** that business data is healthy. Pending/diverged/failed migrations or connectivity failures exit nonzero. |
| `db:migrate` | Runs `prisma migrate deploy`; applies existing migrations, never creates migrations, never seeds. Review SQL first: migrations may lose data. |
| `db:seed` | Runs the existing base seed only. Overwrites hotel settings, role permissions, master data, and demo-user passwords/profile/activation. Not a production-safe no-op. |
| `db:demo` | Runs the existing demo seed only; base seed must already exist. Replaces fixture reservations/charges/payments, inventory/stock history, HK records and more. **Deletes ALL Night Audit rows**, not only tagged fixtures. Never treat it as additive. |
| `db:reset` | Drops/recreates the schema and applies migrations with automatic seed/generation disabled, then explicitly runs base seed and demo seed. This intentionally matches the existing reset-to-demo outcome. |
| `deploy` | Uploads a temporary copy of clean, tracked source to the selected project. Uses remote Vercel environment configuration, not local target files. No migrations or seeds. |

All mutations, including deploy and migrate, require a TTY and exact typed `<operation> <target> <environment>`. Seed/demo/reset on **production Telu or Partel** additionally require `I ACCEPT DATA LOSS ON <target> production`. There is no `--yes`, pipe, CI, or environment-variable confirmation bypass. Stop if the displayed target/environment is wrong. PMS is persistent too: obtain explicit data-loss approval and coordinate backups before a reset; local development and the hosted demo share its data.

The wrapper strips inherited application/DB/auth/test/Prisma/Vercel selection and Node hook variables from child environments. DB children receive **only** the selected, validated DB URLs plus basic OS execution settings. Prisma migration commands run with a temporary schema/migrations copy outside the checkout. Seeds use the repository's tsx/path aliases; Prisma may load dotenv there, but cannot override either explicitly supplied DB URL. Root `.env` is never modified or used as a missing-URL fallback.

Destination output uses a stable hash of host/port/database/schema, never a full URL or username/password. Child stdout/stderr is discarded rather than attempting incomplete credential redaction; failures report a nonzero exit with no raw logs. Check private configuration, Vercel dashboard build logs, or your DBA's approved diagnostics when troubleshooting. A failure/timeout may follow partially committed seed/migration work: **do not blindly retry**. Temporary files are removed on normal success/failure; after a hard kill, remove abandoned private `zadd-target-*` temporary directories and `.targets/.pull-*` directories privately.

Vercel now documents merge behavior for env pulls. Pulling to a fresh temporary file avoids preserving obsolete local credentials. Existing target files are retained if pull or validation fails. Vercel secrets that cannot be exported may arrive as placeholders; these fail URL validation. In that case, securely provision the selected `.targets/<target>.<environment>.env` file yourself with actual values, keep it `0600`, and never paste secrets into commands, tickets, or Git. All of `.targets/` is ignored. The CLI does not read any other target file.

## Local development and test databases

`pms` is the shared development/demo destination. The optional target-aware dev server is intentionally **not** included: Next.js has multiple dotenv sources, and a partially isolated dev wrapper would give false confidence. For legacy `npm run dev`, privately provision root `.env` with **PMS Development only**, with an appropriate local auth URL. Never copy Telu/Partel Production credentials into root `.env`. Administrative target commands remain independent of that file. Stop/restart dev after changing its local settings.

`npm run test:db` and its dedicated disposable `TEST_DATABASE_URL` safety checks are unchanged. None of these target operations runs that suite or forwards its settings. Never use any of the three application databases as the dedicated test database. Follow [testing.md](testing.md) for that separate workflow.

## Release policy: one repository is not three isolated code branches

Develop on `development`, or short-lived task branches based on it. Target
ordinary development PRs at `development`; promote reviewed releases to `main`.
Keep both long-lived branches. Only remove completed task branches after checking
that their commits are merged and that no open PR or teammate still needs them.

The intended deployment mapping is:

| Project | Production branch | Release policy |
| --- | --- | --- |
| PMS | `development` | Automatic updates to the hosted development/demo site |
| Telu | `main` | Reviewed production releases |
| Partel | `main` | Reviewed production releases |

One-time setup: publish `development`, then select it as the PMS project's
Production branch in Vercel Settings → Environments → Production (Branch Tracking).
At the time this workflow was introduced, PMS still tracked `main`; the remote
branch must be published and this dashboard change completed to activate the mapping.
Telu and Partel already track `main`; leave their existing automatic-deployment
settings unchanged. The CLI's `deploy production` command uploads the current
tracked checkout, not the configured Git branch: use `main` for Telu/Partel releases
and `development` for PMS, and verify the current branch before deploying.

Branch tracking does not disable Preview builds. Review each project's Preview
policy and do not expose protected production credentials to development code.
This CLI does not alter Git integration or the repository's default branch.

Before a protected release: obtain a backup/restore plan, review migration SQL, run the required pure and dedicated-DB checks, rehearse non-destructive changes on PMS or use a separate isolated Preview database for destructive testing, apply compatible migrations explicitly to each destination, then deploy and verify each independently. Never put reset/seed/demo in a build command. Application rollback does not undo database migrations; prefer backward-compatible expand/contract changes.

CLI deployments require a clean **tracked** working tree. Untracked files are not uploaded. The wrapper copies tracked files except the root `.agents/` and `.claude/` tooling directories, which are omitted without following their symlinks. All remaining release files must be regular files: application symlinks and submodules are still rejected. Tracked `.env*`, `.targets`, `.vercel`, `.git`, or private key paths are rejected even inside excluded tooling directories. The checkout's local secrets/build artifacts are not uploaded. Review tracked content for secrets as usual: arbitrary secret filenames cannot be detected reliably. It uploads current tracked content, not a shared `.vercel/output` build. The temporary copy has no Git metadata, so branch-specific deployment configuration is not supported. Vercel uses the configured remote project build/env settings; local DB validation does **not** validate those remote values.

**First deployment caveat:** current Vercel documentation says a project's first deployment is Production even without `--prod`. Bootstrap a new project deliberately in the dashboard with the intended production configuration; do not assume the first `deploy preview` is isolated. After every deployment inspect the environment and domain assignment in that exact project's dashboard.

## Login branding

The login page selects its branding server-side using `LOGIN_BRAND` (`pms`,
`telu`, or `partel`). If unset, it matches `VERCEL_PROJECT_ID` against the project
IDs in `targets.json`. Local development and unknown projects default to `pms`.
An invalid explicit `LOGIN_BRAND` fails instead of silently showing the wrong brand.

| Value | Login presentation |
| --- | --- |
| `pms` | Original Frieren streamside background and introductory copy; restored Frieren app icon |
| `telu` | DHO Telkom main logo and app icon |
| `partel` | Existing SMK Pariwisata Telkom main logo and app icon |

The bottom FIT Telkom / DHO Telkom / partner logo row is identical on **all**
deployments, including PMS, and appears on desktop and mobile. Institutional
main logos also appear on mobile. The shared background, sign-in form,
authentication, and role redirects are unchanged.

Browser favicons, Apple touch icons, and installed-app manifest icons use
brand-specific paths under `/icons/{pms,telu,partel}/`. PMS's original Frieren
favicon and PWA artwork are restored from Git history. Telu icons are generated
from the existing DHO artwork, with safe padding for the maskable variant.
`src/app/manifest.ts` serves `/manifest.webmanifest`; there is no competing static
manifest or root favicon. Set branding **before building/deploying**, since
metadata and the manifest may be cached or prerendered. Existing browser and
installed-PWA icon caches may require time to refresh or reinstalling the app.

For predictable branding, set `LOGIN_BRAND` to the matching value in each Vercel
project's Production and Preview environments, then redeploy. Alternatively,
ensure Vercel's system environment variables expose `VERCEL_PROJECT_ID` to the
application. Custom domains and preview URLs do not affect the selection.
To preview a variant locally, run `LOGIN_BRAND=telu npm run dev` (or `partel` / `pms`).
This setting is server-only; it does not need a `NEXT_PUBLIC_` prefix. No database
seed or migration is needed. Changing local `.targets/*.env` files does not change
Vercel's runtime environment.

## Authentication and domains

Configure a distinct `AUTH_SECRET` per project (and preferably per environment). Use each deployment's correct canonical domain for `AUTH_URL` / legacy `NEXTAUTH_URL` if configured; do not carry PMS's URL to Telu or Partel. Keep localhost URLs in Development only. Review trusted-host settings (`AUTH_TRUST_HOST`) against the actual hosting/proxy setup, and avoid conflicting legacy/new auth variable values. Preview URLs must not redirect authentication to Production. Keep cookies host-scoped; do not introduce a shared parent-domain cookie across projects. Existing credentials auth and application code are unchanged. Verify login, redirects, role gates, sign-out and cookie isolation on each actual domain after manual setup.

Base/demo seeds install public demo passwords and may reset existing accounts. On protected deployments, complete approved initialization and rotate/disable demo credentials **before** allowing users access. Do not rerun seeds as routine release steps.

## Verified CLI selection contract and local checks

References checked during implementation:

- [Vercel env docs](https://vercel.com/docs/cli/env): `env pull <file> --environment`, merge semantics, sensitive-value limitations.
- [Vercel deploy docs](https://vercel.com/docs/cli/deploy): production/preview semantics, first-deployment caveat, explicit project options.
- [Vercel CLI 52.0.0 project resolution source](https://github.com/vercel/vercel/blob/vercel%4052.0.0/packages/cli/src/util/projects/link.ts): both `VERCEL_ORG_ID` and `VERCEL_PROJECT_ID` take precedence over local links, fail for missing projects, and avoid relinking.

The locally installed CLI was 52.0.0; local help confirmed env/deploy options. The wrapper uses the paired ID variables rather than relying on newer `--project` behavior. No live env pull, DB operation, or deployment was used to verify this contract. Recheck official behavior when upgrading Vercel CLI. CLI help itself may perform update checks; it is not a guarantee of offline execution.

```bash
npm run test:target       # Node's built-in runner; synthetic config/URLs, no DB or Vercel
npm run lint
npx tsc --noEmit
npm test
npm run build
```

Tests cover explicit selection, missing IDs/URLs, inherited-env isolation, URL pins, destructive confirmations, read-only status command planning, reset ordering, release exclusions, and safe CLI help/rejection paths. Human review and the first authorized real-target smoke test remain necessary.
