# Plan: Separate Telkom University and SMK Deployments

## Status and scope
Planning only. No Vercel, DNS, database, application-code, or secret changes have been made. Existing cloud settings have not been inspected. Confirm actual domains, deployment ownership, and branding before execution.

## Architecture
- One repository and shared application/schema/migration history.
- Two Vercel projects: retain the existing University project; create a separate SMK project from the same repository.
- Each project has its own production domain, environment variables, authentication secret, and PostgreSQL database.
- Prefer a separate Neon project for SMK, in Singapore to match vercel.json (`sin1`). Create an empty database, not a copy/branch containing University data.
- No tenant IDs, hostname-based database selection, duplicated repository, or permanent school-specific code branches are required.
- Recommend the same production Git branch for both projects if coordinated automatic releases are desired. A push can deploy both projects; migrations still need deliberate execution against each database. If independent approval is required, decide deployment/promotion controls first.

## Repository findings
- prisma/schema.prisma: runtime DATABASE_URL and direct DATABASE_URL_UNPOOLED already support per-deployment configuration.
- vercel.json: Singapore function region.
- package.json: build is next build; postinstall generates Prisma Client. Neither applies migrations.
- src/auth.config.ts and src/auth.ts: JWT sessions and database-backed credentials. Use separate AUTH_SECRET values; validate auth URL/host behavior on each actual domain.
- HotelSettings already supports per-database hotel name/address and operating settings.
- prisma/seed.ts creates known demo credentials and overwrites hotel settings; it is not a safe unattended production bootstrap/update command.
- src/lib/pdf/styles.ts defines a fixed ZADD brand name consumed by PDFs and GRC snapshots. Separate domains do not automatically provide school-specific branding.

## Ordered rollout
1. Confirm domains, DNS access, Vercel/Neon ownership, school branding, starting master data, and coordinated versus independently approved releases.
2. Provision an empty, separately credentialed SMK Neon project/database. Review backup/restore options, quotas, and costs. Record a non-secret deployment inventory mapping school to Vercel project and database resource.
3. Import this repository into a second Vercel project. Preserve the existing University project. Configure production DATABASE_URL (pooled), DATABASE_URL_UNPOOLED (direct, same SMK database), and a fresh AUTH_SECRET. Review actual existing variable names and any auth URL configuration without copying secrets wholesale. Configure AUTH_URL if needed for the canonical production origin. Do not blindly carry a University URL into SMK.
4. Isolate preview environments: never connect PR previews to either production database. Use disposable nonproduction databases or restrict previews until safe credentials exist. Keep TEST_DATABASE_URL dedicated and disposable, never either school production database.
5. Prepare and review a safe initial-data procedure. Create required roles/settings/master data and school-specific administrators without copying University users, guests, reservations, folios, signatures, or transactions. Do not use db:reset, migrate reset, or db:demo on production. If the current seed is used on a protected empty database, audit its complete behavior first, replace/deactivate all demo accounts, and correct school settings before enabling access. Do not rerun it as a normal release step.
6. Explicitly verify the selected SMK database target, then apply committed migrations with prisma migrate deploy. Check migration status and bootstrap the approved initial data. Keep schema.prisma unchanged for this deployment work. Do not add migrations/seeding to every preview build.
7. Deploy to a protected temporary Vercel URL and verify login, role routing, settings, master data, PDF output, and isolated CRUD. Test money paths on staging/disposable school databases, not real financial records. Check FO/HK/FB/ACC flows with the relevant owners.
8. Add the real SMK domain to the SMK project. Use the exact DNS records Vercel supplies rather than guessed values. Verify DNS, TLS, canonical origin, login redirects, logout, and session isolation. Redeploy if environment variables changed. Leave University DNS unchanged.
9. Confirm backups and rollback ownership, then enable school access. Record the release SHA and migration state for both deployments.

## Optional branding work
If both schools accept shared ZADD product branding, infrastructure isolation need not wait for a visual redesign. Set the SMK hotel name/address in its database. If school-specific login/logo/PDF branding is required, audit all branding consumers and plan a small shared configuration change. Historical signed GRC snapshots must remain immutable; new branding applies to new documents/snapshots only. Do not introduce schema changes without approval.

## Release and rollback policy
- Test the shared code once at its release SHA and smoke-test each deployed environment separately.
- Use additive/backward-compatible migrations where possible. Back up affected databases and run migrations deliberately against each identified target before dependent code is enabled.
- A failure migrating one database must not lead to deployment of incompatible code there. Automatic same-branch deployments require explicit sequencing/controls for schema-dependent releases.
- Vercel code rollback does not undo database migrations. Verify old-code/schema compatibility before rollback; use a reviewed forward fix or restore plan when needed.
- Avoid switching the existing local .vercel link or overwriting .env casually. Prefer the dashboard for initial setup; verify project identity before future CLI env pulls or deployments.

## Verification
For later code changes: npm run build, npm run lint, npx tsc --noEmit, relevant pure tests, relevant runtime/browser checks, and human review. Money/schema/transaction changes also require the DB suite against a dedicated disposable database. For this planning-only task, application tests/build and cloud changes are not needed and have not been run.

Launch acceptance: both domains work over HTTPS; each authenticates with its own users and secret; an SMK-only record is absent in University; no cross-school sessions or redirects; production has no active demo credentials; previews cannot write to school production databases; branding is explicitly accepted; migration/backup/recovery owners are identified.

## Open questions
- What are the existing University domain and desired SMK domain, and who controls DNS?
- Should both retain ZADD branding or should SMK have its own logo/name on login and printed documents?
- Should SMK start with empty operations and configured master data, or approved synthetic training data?
- Should releases go live together or require separate school approval?
