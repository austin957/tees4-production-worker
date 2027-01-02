# TEES-4 AutoPilot engineering handoff

This tracked handoff is the minimal context for the CI bridge. The operator master handoff stays private on PRINTHOST. Neither the operator file nor any production record is collected by GitHub Actions.

The bridge applies only to ordinary software failures in the read-only Production worker verification workflow for the same-repository, current head of open draft PR #35. Preserve Export 20304 and its completed Shopify and spreadsheet receipts. Preserve batch 6240 quarantine, Hextom schedules, production flags, provider state, workbook coordination and durability protections. A diagnostic is never authorization to deploy, change external settings, write provider records, or touch production journals. Stop if diagnosis requires secrets, production access, a risk-sensitive security change or action outside the draft PR.

## Phase 2 operations

- With the bridge disabled, the trusted workflow emits a diagnostic summary. With it enabled, the collector re-reads the run, attempt, job pages, PR association, exact head and verifier workflow bytes. It projects bounded synthetic CI diagnostics and reads only related tracked source/test files. Raw logs, GitHub credentials, redirect URLs, provider responses and the private operator handoff never enter the prompt or public comment.
- The Codex Responses request has no tools, uses a dedicated development key and passes the handoff as constraints. Logs and code are untrusted evidence. The bridge validates the structured file edits, permits only a few related source/test files, and requires a regression. It declines failures with insufficient context. Generated output cannot change the workflow, dependencies, release manifests or settings.
- A separate hosted job uses the exact failed source tree and pinned Node 24 image. Dependency installation uses only the committed registry lock entries with lifecycle scripts disabled. Candidate tests execute without network, GitHub or OpenAI credentials, Docker socket, host checkout metadata or production mounts. The baseline must demonstrate the focused failure, and the candidate must pass tests, typecheck, build and the targeted regression.
- A separate Codex call reviews the tested patch and its digest without the proposal rationale or prior messages. A passing review produces an artifact linked from an idempotent comment on existing draft PR #35. A changed or closed PR, incomplete verification or failed review prevents publication. The publisher has PR comment permission only. A human can inspect the patch and review against the existing PR; the workflow cannot push a commit, create a PR or merge. Proposal artifacts expire after 14 days.
- Enablement requires a separately approved path to put this workflow on the default branch and explicit approval to configure the development-only repository secret TEES4_AUTOPILOT_OPENAI_API_KEY and approved model variables TEES4_AUTOPILOT_MODEL and TEES4_AUTOPILOT_REVIEW_MODEL before setting TEES4_AUTOPILOT_ENABLED to true. Do not use a production key. With enablement absent, there is no model request. No production change or paid service was activated by this implementation.

For development, run node --test test/tees4-autopilot.test.mjs, npm run typecheck, npm test and npm run build. Hosted Linux CI on draft PR #35 also exercises the proposal sandbox using a disposable synthetic repository and the actual container validator. Use workflow run IDs for triage; do not submit ad hoc production logs.

## Windows candidate and activation receipt

Windows verification of the cumulative PR #35 build uses the unchanged candidate manifest for 4d897b0399e1ba1a0fdcc9664330ecb0fbcdb6a1, SHA-256 c3fc3275bafff9505132c521f02413dd9b0f0dd645fdd7fd6f6c859f144f3be7. The strict gate checks 140 runtime modules, 64 compiled test files and two test-support fixtures. Source-only tooling and AutoPilot tests are outside the release payload. The existing 205-file installed manifest remains a different identity and is unchanged.

Run 52799997112 compared the current 206-file cumulative build with that installed manifest. The additional runtime module is src/mockupify-account.js. The eight changed runtime modules and four changed tests are exactly the delta recorded in the previously reviewed candidate inventory. Seven otherwise unchanged output hashes depend on line endings inside emitted string literals. The source attributes reproduce their CRLF input and the LF input of shopify-candidate-catalog.ts. CI builds into a fresh directory and compares exact bytes. No normalization or leniency is used by the verifier.

For activation, Austin must separately approve each of the following in the development repository only:

1. Register the reviewed AutoPilot workflow, its two scripts and this engineering handoff on the protected default branch using a reviewed workflow-only change. Keep the verification workflow on the default branch byte-for-byte identical to the approved one used by PR #35. The draft PR and its Worker runtime are separate from registration.
2. Add TEES4_AUTOPILOT_OPENAI_API_KEY as an Actions secret using a dedicated development project key authorized only for inference via Responses, with a project budget. Set TEES4_AUTOPILOT_MODEL and TEES4_AUTOPILOT_REVIEW_MODEL to the approved proposal/review models. No PAT, deployment token, production provider credential, or repository write scope is needed for generated patches.
3. Check the disabled manual dispatch from the default branch using an eligible failed verification run. After Austin explicitly authorizes external inference, set TEES4_AUTOPILOT_ENABLED to true and verify the end-to-end proposal path on a controlled synthetic failure. Remove that variable or set it to false to stop future requests. No production settings or schedules are part of activation.

Logs now cross the model boundary only as canonical diagnostic codes, bounded source locations and test failure markers. Arbitrary prose and test names are excluded even if they appear in apparently valid diagnostics. The tests cover stale/fork runs, credential-like text, hostile instructions, oversize responses, path traversal, sandbox failure and rejected review.

## Zero-additional-spend validation path

Keep TEES4_AUTOPILOT_ENABLED off and keep hosted inference credentials unset. The synthetic demonstration uses standard public-repository GitHub Actions, the existing interactive Codex session for diagnosis and patch generation, and the existing GitHub Codex PR review for independent review. No API call, subscription upgrade, identity export, credit purchase, private production data or provider access is part of the demonstration.

| Stage | Existing capability | Hosted inference API needed? |
| --- | --- | --- |
| Detect and collect | GitHub Actions job/run metadata and bounded diagnostic projection | No |
| Diagnose and propose | Signed-in interactive Codex reads the handoff and the bounded CI evidence. It supplies the plan after a person starts the task. | No for the assisted path. The staged unattended proposer explicitly calls the Responses API. |
| Verify | Pinned Docker image, network-isolated candidate, baseline regression, tests, build and typecheck | No |
| Independently review | A distinct existing GitHub Codex review on the exact PR commit holding the demonstration patch input, followed by linking it to the hosted patch digest | No for assisted PR review. The staged unattended reviewer explicitly calls the Responses API. |
| Publish | GitHub Actions artifact, then a link on existing draft PR #35 after independent review | No |

The hosted test runs an intentionally failing command inside a disposable fixture. It projects that real test output, then sends the plan authored by the existing Codex session through the actual isolation validator. An invalid candidate must fail without an artifact. A corrected candidate must reproduce the baseline regression and pass in isolation. The synthetic CI job uploads the patch and receipts under tees4-autopilot-zero-spend-demo. This is a hybrid demonstration with a human-started Codex handoff and an independent PR review. No claim of an unattended model invocation, automatic review approval, or live workflow_run activation is made. Source and deployment manifests are unaffected.

Existing plan usage limits still apply. Run only within included usage and stop at a paywall or credit requirement. Do not move a user's Codex login or auth.json into Actions or enable an external integration as part of validation. There is no spending recommendation for the assisted workflow.

Run 52825220129 inherited NODE_TEST_CONTEXT from the outer node --test worker. Under that environment the nested CLI exited 0 without running a test, which is reproducible locally. The synthetic baseline now starts with operating-system temp/path necessities only and requires one failed test, zero passing tests, zero skips and exit 1. The Docker candidate verification and read-only PR publication boundary are unchanged.

## Grouped recovery and Master Input coverage

Development follows 36b2115. Production stays on 1769d6f. See [production recovery](production-recovery.md) for evidence boundaries, the queue snapshot and exact reason counts. Preserve the one-extra-read budget across restarts. Never convert a held title, duplicate, transport label or expired grant into dispatch permission. Never use real provider counters for tests. Use the isolated test runner.

The scheduled selector orders untouched units by first physical row, rotates a family on its latest recorded attempt and rechecks all remaining plans after isolating a template-specific supplier color failure before registration. Historical attempts determine order only. Pending journals retain their reservations. A new template, production release or change in writer ownership is outside this development handoff.
