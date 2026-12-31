# Everywhere Auth — Project Rules & Engineering Workflow

This file is automatically loaded into every agent session (including after context clears). Follow it strictly.

## 1. Authoritative Project Documents

Always check these files before planning, implementing, or reviewing work:

- **Product Requirements:** `docs/PRD.md`
- **Technical Scope & Architecture:** `docs/TECHNICAL_SCOPE.md`
- **Milestone Progress & Decision Log:** `docs/PROGRESS.md`
- **Milestone Specs:** `docs/milestones/M<N>-<slug>.md`

## 2. Two-Tier Development Workflow (Spec → Implement → Review)

This repository uses a token-efficient two-tier workflow across milestones (`M0`–`M6`):

### Phase A — Milestone Spec (Architect / Neon Model)
1. Read `docs/PROGRESS.md` and `docs/TECHNICAL_SCOPE.md` to confirm the next milestone.
2. Draft a **comprehensive, self-contained spec** in `docs/milestones/M<N>-<slug>.md` containing:
   - Exact scope and explicit out-of-scope boundaries
   - Exact file paths to create or modify
   - Complete TypeScript interfaces, schemas, config details, and edge cases
   - Required unit, component, and E2E tests
   - Exact verification commands and pass criteria
3. Update `docs/PROGRESS.md` setting the milestone status to `SPEC_READY` and linking the spec file.

### Phase B — Implementation (Implementer / Smaller Model)
1. Read `docs/PROGRESS.md` and the active milestone spec `docs/milestones/M<N>-<slug>.md` in full before writing code.
2. Follow the spec **faithfully** — do not invent unrequested features, change chosen libraries, or skip tests. If the spec has a blocker or ambiguity, stop and ask the user rather than guessing.
3. Run **every** verification command listed in the milestone spec and ensure all pass cleanly.
4. Update `docs/PROGRESS.md`: set the milestone status to `READY_FOR_REVIEW`, record the commands run and their results, and note any minor deviations or caveats.

### Phase C — Code & Security Review (Reviewer / Neon Model)
1. Read `docs/PROGRESS.md` and the milestone spec `docs/milestones/M<N>-<slug>.md`.
2. Inspect the full `git status` and `git diff` against the spec, architecture boundaries, and security requirements (zero plaintext secrets, offline/zero-network enforcement, crypto correctness, strict typing, test determinism).
3. Run all verification suites (`lint`, `typecheck`, `test`, `build`, `test:e2e`) independently to verify.
4. Fix any code, test, or security issues directly and re-verify.
5. Update `docs/PROGRESS.md`: set the milestone status to `DONE`, append a brief review summary (findings fixed, verified checks), and ask or proceed to draft the next milestone spec.

## 3. Non-Negotiable Architecture & Security Invariants

1. **Strict Package Boundaries:**
   - `packages/core`: Pure TypeScript. Must NEVER import `electron`, `@capacitor/*`, `react`, `react-dom`, Node `fs`/`child_process`, or browser DOM globals (`window`, `document`, `localStorage`).
   - `packages/platform`: Pure TypeScript interfaces, clocks, and deterministic mocks. Must NEVER import `electron`, `@capacitor/*`, `react`, or Node `fs`.
   - `packages/ui`: Shared React UI. Must NEVER import `electron`, `@capacitor/*`, or Node `fs`. Access all platform capabilities strictly via `PlatformContext` (`PlatformAdapter`).
2. **Offline-First & Zero Telemetry (NFR 1):** No analytics, crash reporters, external font CDNs, external icon fetches, or unprompted network requests. Standalone mode enforces CSP `connect-src 'none'`.
3. **Zero Plaintext Secrets:** Secrets never touch disk or exports unencrypted. Automated tests must assert plaintext secrets do not appear in vault or export bytes.
4. **Fixed Crypto Primitives:** Web Crypto API (`crypto.subtle`) for HMAC-SHA1/256/512, AES-256-GCM, and HKDF-SHA256; `hash-wasm` for fixed-parameter Argon2id (`m=65536 KiB, t=3, p=1`). Never roll custom cryptography.
5. **Deterministic Testing:** Never depend on real wall-clock timing in tests; always inject `ClockProvider` (`ControllableTestClock`) and `MockPlatformAdapter`.
