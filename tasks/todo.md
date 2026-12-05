# Dual-school deployment checklist

Planning only; obtain approval before executing cloud changes.

## 1. Confirm deployment inventory
- [ ] Confirm domains/DNS access, resource owners, branding, initial data, and release policy.
- Acceptance: each school has an agreed domain/project/database mapping with no secret values recorded.
- Verification: human review of inventory.
- Dependencies: none. Application files: none.

## 2. Provision SMK isolation
- [ ] Create empty SMK Neon database and second Vercel project using the same repository.
- [ ] Configure separate production DB credentials/auth secret and safe preview policy.
- Acceptance: both SMK DB URLs target only SMK; previews/tests cannot write to production.
- Verification: inspect resource identities and environment scopes without exposing secrets.
- Dependencies: 1. Application files: none.

## Checkpoint: infrastructure
- [ ] Existing University configuration remains untouched; school/database mapping reviewed.

## 3. Initialize database safely
- [ ] Review complete seed behavior and approve initial-data procedure.
- [ ] Apply committed migrations to verified SMK target; bootstrap approved school data securely.
- Acceptance: required master data exists, no University records copied, no active known demo credentials, SMK settings correct.
- Verification: migration status and protected administrator/master-data inspection.
- Dependencies: 2. Files potentially involved in a separately approved bootstrap change: prisma/seed.ts or a narrowly scoped bootstrap script.

## 4. Validate protected deployment
- [ ] Verify school-specific login, roles, settings, PDFs, and data/session isolation.
- [ ] Validate money flows on safe staging/disposable databases; request HK/FB/ACC owner review.
- Acceptance: both deployments operate correctly and SMK-only data is absent from University.
- Verification: live browser checks; build/lint/typecheck/tests if code changed; dedicated DB tests for relevant money/schema changes.
- Dependencies: 3. Application files: none unless separately approved branding work is needed.

## Checkpoint: launch readiness
- [ ] School accepts branding; no production demo credentials; backups/recovery ownership confirmed.

## 5. Connect domain and launch
- [ ] Add SMK domain to its Vercel project; apply Vercel-provided DNS records.
- [ ] Verify TLS, canonical auth redirects, logout, and session isolation on final domains.
- Acceptance: SMK domain serves only SMK deployment; University domain and data remain unchanged.
- Verification: DNS/TLS and real-domain browser checks.
- Dependencies: 4. Application files: none.

## 6. Record release runbook
- [ ] Record deployment identities, release SHA, migration states, backup owners, and migration/rollback sequence.
- Acceptance: future releases can target both databases intentionally without accidental reset, seed, or cross-school connection.
- Verification: human walkthrough of one future schema-dependent release and rollback scenario.
- Dependencies: 5. Files: approved operations documentation location to be selected.
