# PR #19: unattended Google workload authentication (PRINTHOST)

This migration replaces user OAuth refresh tokens with separate Google workload identities. It does not install a second scheduler, change source/destination Drive folders, or reset the SQLite journals.

## Safety / initial state

- Keep `Tees4 Production Artwork` disabled and both tasks idle until a supervised live run is verified.
- Keep the current PRINTHOST Windows scheduled-task account and existing production-artwork configuration.
- Never upload service-account JSON credentials to GitHub, chat, or a shared Drive; do not paste their contents into logs.
- Do not change any production Shopify, Mockupify, Hextom, or TeeInBlue settings.

## One-time Google administrator setup

Use the existing Google Cloud project. First inspect existing service accounts and reuse appropriate, non-human workload identities if safely scoped. Otherwise provision two separate identities:
- **Reader**: Google Sheets read access to the Design Input Master and Google Drive Viewer access to the existing original-artwork folder / Shared Drive. It also needs read access to the finished-artwork folder for reconciliation.
- **Uploader**: permission to add children to the existing finished-artwork folder within the Shared Drive and to read the files it created. It should have no access to Shopify and no access to unrelated Drive folders.

Enable the Google Sheets API, Google Drive API, and any required Google Cloud IAM Credentials / Security Token Service APIs in that existing project as appropriate. Share the exact sheet and folders with the service-account email addresses, or configure the appropriate Shared Drive membership where folder-level access is unavailable. **Do not enable domain-wide delegation.**

Prefer Workload Identity Federation when PRINTHOST has a trusted unattended external identity provider (for example AD FS). For a standalone Windows system without such a provider, Google service-account JSON keys can work but are longer-lived secrets: restrict filesystem permissions, keep them outside the repository, and adopt key rotation.

## Activate in the existing Windows task profile

Once two working, different workload credential JSON files exist on PRINTHOST:

```powershell
Set-Location "C:\Users\austi\tees4-production-pr19-staging"
git fetch origin fix-18-accepted-shopify-output
git switch --detach FETCH_HEAD
npm.cmd run build
npm.cmd test
if ($LASTEXITCODE -ne 0) { throw "Tests failed" }

powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass `
  -File ".\scripts\set-production-artwork-workload-credentials.ps1" `
  -ReaderCredentials "C:\REPLACE_WITH_PRIVATE_READER_CREDENTIAL.json" `
  -WriterCredentials "C:\REPLACE_WITH_PRIVATE_UPLOADER_CREDENTIAL.json"
```

The migration validates that live scheduling is disabled, the dry run is idle, and the current Windows SID matches. It updates only `profile.clixml` with the credential paths and `TEES4_ARTWORK_AUTH_MODE=workload`. In this mode, scheduled worker runs reject human `authorized_user` and user-backed `impersonated_service_account` credentials.

## Verification / release gate

1. Run `install-production-artwork-task.ps1 -Action Verify`. This makes an on-demand scheduled dry run using the new workload identities; verify `FINISH exit=0`, uploader folder access, the original folder listing, and readback of the prior production PNG.
2. Keep the live task disabled. Run one supervised `invoke-production-artwork.ps1 -Upload` and inspect progress and results. This **creates files**; verify file IDs and output SHA-256 independently and reconcile uncertain writes from the existing journal.
3. Only after successful live evidence and zero unresolved upload uncertainty, use `install-production-artwork-task.ps1 -Action Resume -ApproveUploads` to enable the existing 15-minute recurring schedule.
4. Monitoring should check last-run status, stage progress, upload journal, reauth/permission errors, and new missing-source/quality blockers.

Keep the current queue database, worker database, upload journal, protected-row rules, and existing Drive folder IDs unchanged.
