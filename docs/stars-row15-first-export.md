# First supervised Stars Row 15 export on Windows

These steps use the existing production packet, approved Phase C manifest, PNGs, receipts and authoritative SQLite files. Keep the currently configured Windows database paths and credentials. Use the reviewed PR #17 commit in a separate worktree so that the existing checkout and its private files stay where they are.

```powershell
$Existing = 'C:\Users\austi\tees4-stars-pr15'
$Code = 'C:\Users\austi\tees4-stars-pr17-reviewed'
$Packet = Join-Path $Existing 'stars-row15-production-input.json'
$Sku = '9412568726-202'
git -C $Existing fetch origin issue-16-production-pipeline
if ($LASTEXITCODE -ne 0) { throw 'PR #17 fetch failed' }
git -C $Existing worktree add --detach $Code FETCH_HEAD
if ($LASTEXITCODE -ne 0) { throw 'Reviewed checkout could not be created' }
Set-Location -LiteralPath $Code
git rev-parse HEAD
npm.cmd ci
if ($LASTEXITCODE -ne 0) { throw 'Dependency install failed' }
npm.cmd run build
if ($LASTEXITCODE -ne 0) { throw 'Build failed' }
$env:TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES = '60'
npm.cmd run --silent worker -- mockupify-durability-status
```

Compare the printed revision with the reviewed PR head. Confirm the durability report says `admitted: true` for the same database used in your previous read-only run.

## Prepare the attestation in one command

```powershell
node.exe .\scripts\prepare-stars-row15-attestation.mjs $Packet
if ($LASTEXITCODE -ne 0) { throw 'Row 15 attestation preparation blocked' }
```

The generator reuses your [PR #17 confirmation](https://github.com/austin957/tees4-production-worker/pull/17#issuecomment-7447020049) for the linked shop and unpublished export settings. It marks the earlier Hextom confirmation as historical. Supply the remaining reviewed initial Shopify HTML and tags, the metadata reference, your name, and the exclusive batch-control reference when prompted. No additional screenshot is required. If you already recorded those fields in JSON, use `--metadata <path>`. That file has `verifiedBy`, `reference`, `descriptionHtml`, `tags` (array of exact strings including `adjust`) and `exclusiveBatchControlEvidence`.

The command verifies the Shopify shop and publication-read access, the physical source and the approved template mappings. It assembles all 156 variant records from the current API sizes with `price: null` and `ownerRetailReview: true`. It creates the attestation at the path already configured in your packet, `stars-row15-provider-attestation.json`. It refuses to overwrite an existing file. Keep the new attestation alongside the packet and approved files.

If you kept the previously approved preview JSON, add `--approved-preview <path>` to compare all Color/Size pairs against it. The generator always requires template 10679, approved color IDs, Royal Small and 156 pairs that agree across two API reads.

### Royal 20139 and Small

The dashboard check recorded in the PR is independent of the API. The command reads the documented catalog endpoint twice with cache revalidation and reports the API's exact Royal sizes, total variant count, and available cache and request headers. For a dedicated repeat check, run:

```powershell
node.exe .\scripts\prepare-stars-row15-attestation.mjs $Packet --diagnose-only
```

`ROW15_API_MATRIX_VERIFIED` means both reads include the exact Royal Small option and agree on the 156-variant matrix. If either read omits Small, retain the diagnostic and stop before registration. If the discrepancy persists, send the template ID, color ID, expected size and read diagnostic to Mockupify support for an account-side correction. The export API takes a batch and color IDs and provides no size override. The worker also rechecks Royal Small during admission and immediately before the supervised writes.

## Review and register

```powershell
$AdmissionJson = node.exe .\scripts\stars-supervised-writer.mjs $Sku admit $Packet
if ($LASTEXITCODE -ne 0) { throw ($AdmissionJson -join [Environment]::NewLine) }
$Admission = ($AdmissionJson -join [Environment]::NewLine) | ConvertFrom-Json
$Admission | ConvertTo-Json -Depth 20
if ($Admission.state -ne 'ADMISSION_REVIEW') { throw 'Expected ADMISSION_REVIEW' }
$ReviewedPlanDigest = Read-Host 'After owner review, paste the exact planDigest'
if ($ReviewedPlanDigest -cne $Admission.planDigest) { throw 'Plan digest differs' }
$RegisteredJson = node.exe .\scripts\stars-supervised-writer.mjs $Sku admit $Packet --register --plan-digest $ReviewedPlanDigest
if ($LASTEXITCODE -ne 0) { throw ($RegisteredJson -join [Environment]::NewLine) }
$Registered = ($RegisteredJson -join [Environment]::NewLine) | ConvertFrom-Json
if ($Registered.state -ne 'LOCAL_PLAN_REGISTERED') { throw 'Registration did not settle' }
$CorrelationId = $Registered.correlationId
```

Review the expected title, HTML and designer credit, vendor, tags, 156 variants and publication policy. Registration writes the plan to the existing local journal only. If the digest changes between review and registration, repeat the admission review and approve the newly displayed digest. Keep the same attestation file.

## Run each operation after separate approval

Run the following PowerShell function once to load it. It checks the journal before each step, asks for a real current observation, and displays the operation preview before asking for the owner-approved digest. It creates unique local files in the packet directory for each operation. Preserve them with the journal. The Hextom and publication confirmation prompts apply only to `start_export`. Capture the observation time only after you have actually reviewed the installed account, Hextom hold, and queued and in-flight work. Keep the hold through Shopify and base-SKU verification.

```powershell
function Invoke-StarsSupervisedOperation([ValidateSet('create_batch','upload_design','start_export')][string]$Operation) {
    $InspectJson = npm.cmd run --silent worker -- mockupify-writer-inspect $CorrelationId
    if ($LASTEXITCODE -ne 0) { throw ($InspectJson -join [Environment]::NewLine) }
    $Journal = (($InspectJson -join [Environment]::NewLine) | ConvertFrom-Json).journal
    $Reference = Read-Host 'Current connected-shop and exclusive batch control evidence reference'
    if (-not $Reference.Trim()) { throw 'An observation reference is required' }
    $Operator = Read-Host 'Operator who checked the current account'
    if (-not $Operator.Trim()) { throw 'An operator name is required' }
    $Observation = @{
        correlationId = $CorrelationId; shopId = 'gid://shopify/Shop/76973965603'; shopDomain = '64c645.myshopify.com'
        batchId = $Journal.batchId; designId = $Journal.designId
        connectionEvidence = $Reference; exclusiveBatchControlEvidence = $Reference
    }
    if ($Operation -eq 'start_export') {
        $PublicationReference = Read-Host 'Current reference confirming zero live and staged channel publications'
        $HoldReference = Read-Host 'Current Hextom pause, empty queue and no in-flight work evidence reference'
        $HoldUntil = [DateTimeOffset]::Parse((Read-Host 'Actual hold end in ISO 8601 with offset, e.g. 2026-12-05T23:30:00-06:00')).ToUnixTimeMilliseconds()
        if (-not $PublicationReference.Trim() -or -not $HoldReference.Trim()) { throw 'Current publication and Hextom evidence is required' }
        if ((Read-Host 'Type VERIFIED after checking publication settings, Hextom pause, queued and running jobs') -cne 'VERIFIED') { throw 'Export hold was not verified' }
        $Now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $Observation.publication = @{ verifiedAt = $Now; evidence = $PublicationReference; livePublications = 0; stagedPublications = 0 }
        $Observation.hextom = @{ verifiedAt = $Now; holdUntil = $HoldUntil; evidence = $HoldReference; verifiedBy = $Operator
            paused = $true; noPendingWork = $true; noInFlightWork = $true }
    }
    $Observation.observedAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $Id = [Guid]::NewGuid().ToString('N')
    $Directory = Split-Path -Parent $Packet
    $ObservationPath = Join-Path $Directory "stars-$Operation-$Id-observation.json"
    $ApprovalPath = Join-Path $Directory "stars-$Operation-$Id-approval.json"
    $Observation | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $ObservationPath -Encoding utf8

    $PreviewJson = node.exe .\scripts\stars-supervised-writer.mjs $Sku $Operation $Packet --observation $ObservationPath
    if ($LASTEXITCODE -ne 0) { throw ($PreviewJson -join [Environment]::NewLine) }
    $Preview = ($PreviewJson -join [Environment]::NewLine) | ConvertFrom-Json
    if ($Preview.state -ne 'OPERATION_REVIEW' -or $Preview.executionAuthorized -ne $false) { throw 'Expected read-only operation review' }
    $Preview | ConvertTo-Json -Depth 20
    $Owner = Read-Host 'Owner approving this exact request'
    $ApprovalReference = Read-Host 'Owner approval evidence reference'
    $Digest = Read-Host 'Paste the exact owner-approved approvalDigest, or leave blank to stop'
    if (-not $Owner.Trim() -or -not $ApprovalReference.Trim() -or $Digest -cne $Preview.approvalDigest) { throw 'Operation approval is missing or differs' }
    @{
        operation = $Operation; digest = $Digest; by = $Owner; evidence = $ApprovalReference
        expiresAt = [DateTimeOffset]::UtcNow.AddMinutes(15).ToUnixTimeMilliseconds()
    } | ConvertTo-Json | Set-Content -LiteralPath $ApprovalPath -Encoding utf8

    node.exe .\scripts\stars-supervised-writer.mjs $Sku $Operation $Packet --observation $ObservationPath --execute --approval $ApprovalPath
    if ($LASTEXITCODE -ne 0) { throw 'Stop and inspect the durable claim before proceeding' }
}
```

Run these individually. Stop after each and advance only after the journal shows the expected settled result. A protected-window deferral or expired observation requires a fresh preview and owner approval. The export window protects 4:15 PM inclusive to 10:00 PM exclusive America/Chicago. The worker requires more than 60 minutes before both the next cutoff and the verified Hextom hold end.

```powershell
Invoke-StarsSupervisedOperation create_batch
# Confirm the acknowledged empty batch before continuing.
Invoke-StarsSupervisedOperation upload_design
# Confirm the acknowledged approved PNG and exactly one design before continuing.
Invoke-StarsSupervisedOperation start_export
```

Inspect and reconcile from provider reads, including when the original response was lost. Preserve any uncertain claim. A missing Shopify product is insufficient reason to send another request.

```powershell
npm.cmd run --silent worker -- mockupify-writer-inspect $CorrelationId
npm.cmd run --silent worker -- mockupify-writer-reconcile $CorrelationId
node.exe .\scripts\production-pipeline.mjs prices $Sku
```

Look for `validated_for_binding_review`, the unique Shopify Product GID, all 156 exact option pairs including Royal Small, and zero channel publications. Review actual prices using the targeted price command. Follow the separately approved base-SKU and Hextom verification steps in the [production pipeline runbook](production-pipeline.md) before enabling the full-sheet rollout.
