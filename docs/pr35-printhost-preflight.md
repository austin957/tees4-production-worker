# PR #35 PRINTHOST installation preflight

The release target is `c47d33f105eac9274dfd2d6cf7a50be1201ba2e8`. The release-preparation commit adds tooling and fixture tests. Its JavaScript runtime build must still match every one of the 192 compiled files in the release target's Windows manifest. The installed Worker is expected to be PR #29 at `fd36bc787430ac356de261b524ac390668c1505a`, and Artwork is expected to be PR #30 at `1d37c66c18774bdb58e640281462abbaf40eec1b`. The Artwork check verifies the installed `dist` against all 188 paths and SHA-256 hashes from its successful installation receipt. The preflight stops if an installed revision, runtime file, task registration, or operating setting differs. It never switches a checkout.

## Evidence required before the elevated run

- Use an elevated Windows PowerShell session under `PRINTHOST\austi`. The process token must have the enabled Administrators role and High integrity. Start outside 4:15–10:00 PM Central with enough time before the next ordinary Worker and Artwork executions. The script leaves the registered tasks and native mutex untouched.
- Use an isolated clean checkout at the exact release target with its pinned build. The approved PR #29 rollback directory must contain the verified 186-file `dist` and both original launcher files under `launchers`. The task pins in this package come from the previously saved PRINTHOST task XML. A registration difference requires independent review and is a preflight failure.
- Prepare a fresh, independently reviewed provider readback file from the existing read-only evidence process and record the SHA-256 of that exact file. The preflight contacts Google Sheets only to read the reserved Master Input metadata. It validates the supplied evidence, scope, freshness and counters without making any Shopify, Mockupify or Drive request. A guessed zero, saved older report, or a local journal alone cannot satisfy the provider gate.
- The command identifies Austin's existing interactive Windows PowerShell with `-InvokingShellId $PID`. The script verifies that PID is its actual direct parent, that it predates the child and has a stable process identity, and that the native PowerShell executable, account SID, nonzero Windows session, elevation and High integrity agree. Only an interactive startup with optional `-NoLogo` or `-NoProfile` can pass this check. Production commands and scripted hosts cannot qualify.
- A process the script cannot identify stays a blocker. For an independently inspected unrelated process only, use `-ReviewedUnrelatedProcesses` with a JSON array of `pid`, `identitySha256` and `reason`. The digest binds its creation time, executable and complete command line. A changed PID identity or production process cannot be cleared through this input. Keep full process command lines out of reports.

The provider evidence has the following shape. Fill it from a complete, authoritative readback and include a local evidence reference. It expires five minutes after observation and is checked again after backups.

```json
{
  "schema": 1,
  "revision": "c47d33f105eac9274dfd2d6cf7a50be1201ba2e8",
  "shopId": "<the approved Shopify Shop GID>",
  "workbookId": "1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM",
  "observedAt": "<UTC ISO timestamp from the verified readback>",
  "reference": "<reviewed provider report identifier>",
  "coverageComplete": true,
  "activeMockupifyExports": 0,
  "unresolvedMockupifyClaims": 0,
  "unsettledShopifyWrites": 0,
  "unsettledDriveUploads": 0
}
```

## Authorized PowerShell command

After separate approval for the elevated preflight and five consistent backups, use the following in the elevated session. Use the already verified evidence hash and the separate authorization reference. These placeholders are intentionally entered at run time so credentials and provider evidence stay outside Git.

```powershell
$root = 'C:\Users\austi\.codex\visualizations\2026\12\17\01a285fa-6e69-72a2-ab01-c44012c66ae3'
$package = Join-Path $root 'spreadsheet-first-worker'
$candidate = Join-Path $root 'spreadsheet-first-worker-release-c47'
$rollback = Join-Path $root 'pr31-install\verified-pr29-rollback'
$reports = Join-Path $package '.tees4'
$approval = Read-Host 'Separate elevated preflight and backup authorization reference'
$provider = Read-Host 'Absolute path to the fresh reviewed provider evidence JSON'
$providerHash = Read-Host 'Independently recorded SHA-256 of the provider evidence'
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $package 'scripts\Invoke-Pr35ReleasePreflight.ps1') -RunAuthorizedPreflight -InvokingShellId $PID -AuthorizationReference $approval -CandidateRoot $candidate -RollbackRoot $rollback -ProviderEvidence $provider -ProviderEvidenceSha256 $providerHash -ReportDirectory $reports -CreateBackups
```

Omit `-CreateBackups` if the authorization covers inspection only. The dated report directory contains `readiness.json` and `readiness.md`. A passed inspection without backups leaves `canaryPreflightPassed` false.

## Backup and restore gates

The five required online backups are the Worker journal, Worker queue, Artwork upload journal, spreadsheet checkpoint, and Shopify identity projection. The Artwork runner's separate Worker and queue SQLite files, when configured, are also inspected for leases and integrity. They are outside the requested five-file backup set.

The legacy Shopify dispatch `44639b35-a225-4ae6-bc61-b55c3231ae7c` requires matching terminal evidence in the Worker and Artwork Worker journals. The two exact Worker-only receipts for `48abbddd-6160-42e6-8adc-c2cb7869dd6b` and `f4c69e96-934e-4e4e-a5af-ef199123bb1e` use their existing Worker evidence. Preflight rehashes the original requests and durable journal records and requires the pinned verified Shopify snapshot for each dispatch. Missing or contradictory evidence keeps the dispatch blocked. An acknowledged Shopify write does not settle an unfinished spreadsheet handoff.

Backup readback and disposable restore repeat these checks using the same open, read-only Artwork Worker snapshot. The package rechecks the companion's file identity and SQLite `data_version` after all five restores.

If an unactivated sidecar is absent, the script reports the exact missing file role and creates no production backups. It does not initialize production sidecars. Have the sidecar bootstrap reviewed and separately authorized before backing up the five current files. A missing file cannot have a valid online backup receipt.

Every source is opened read-only. The backup captures committed WAL data, compares source and backup schema and table counts, checks integrity and foreign keys, verifies source identity and data versions across the capture, computes SHA-256 and reopens a disposable restored copy. It repeats the workbook lock, task state, process and provider evidence gates before publishing `backup-receipts.json`. If a post-copy check fails, the backup set is marked `NOT-VERIFIED.txt`. Keep it for diagnosis and exclude it from rollback. Do not restore over a production journal with newer durable claims.

A green report is a point-in-time preflight, not deployment authorization. Any later canary requires a separately authorized named ordinary Worker invocation, recent safeguards and an exact build. The preflight keeps spreadsheet-first and bounded progression off, preserves the 60-minute export margin and cannot start a job, mutate provider records, or install a release.
