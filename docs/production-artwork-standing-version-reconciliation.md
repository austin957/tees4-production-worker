# Supervised Christmas Kittens standing approval reconciliation

The existing standing approvals for Youth Artwork SKU `2874528761` and Adult Artwork SKU `7216454957` pin the same original, `2.png`, at Drive version 4. This procedure accepts version 6 after independently verifying the same file ID, authorized folder, head revision and SHA-256, a valid 4000 × 4000 PNG, and the same verified designer (`test test`) on every linked Master Input row. Version 7 and other sources require separate review.

| Evidence | Expected |
| --- | --- |
| Original Drive file | `1uTqqD3gvY24__DnCDQyRXSo63QVczXl4` |
| Head revision | `0Bxp2bQCH2I1McmhVNGFaUWlZSlFWYVk5aGpPRnVXcWhTbVZrPQ` |
| SHA-256 | `29fe79a6b6843659876a3df7842716d38c59b04868712a7bd05d5607f39b3a71` |

## Install in a separate Windows checkout

Use Windows PowerShell with Node.js 24. Start in an existing clone outside the live task directory. Load only the reviewed artwork configuration path and the existing reader settings for Google Drive, Master Input and Shopify. Use the header defaults (row 1, `Product`) or append the same approved `--header-row` and `--garment-header` values to every invocation below.

```powershell
git fetch origin fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'Unable to fetch PR #19.' }
$Commit = Read-Host 'Full reviewed commit SHA from PR #19'
if ($Commit -cnotmatch '^[0-9a-f]{40}$') { throw 'Use a full reviewed commit SHA.' }
git merge-base --is-ancestor $Commit origin/fix-18-accepted-shopify-output
if ($LASTEXITCODE -ne 0) { throw 'The reviewed commit is outside the PR branch.' }

$Run = Join-Path $env:LOCALAPPDATA ('Tees4-Production-Worker\standing-version-review-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $Run -ErrorAction Stop | Out-Null
$Checkout = Join-Path $Run 'worker'
git worktree add --detach $Checkout $Commit
if ($LASTEXITCODE -ne 0) { throw 'Unable to create the isolated checkout.' }
Set-Location $Checkout
foreach ($ArgsForNpm in 'ci', 'run typecheck', 'run build', 'test') {
    $NpmArguments = $ArgsForNpm -split ' '
    & npm.cmd @NpmArguments
    if ($LASTEXITCODE -ne 0) { throw "npm $ArgsForNpm failed." }
}
```

## Preview, authorize on the copy, and run one cycle

Use three existing standalone SQLite backups from the automatic artwork worker: its registry, production queue and artwork upload journal. Use SQLite-aware backups with all committed data included. Keep the isolated Phase C pilot files in their existing location. The preview opens the copied journal read-only. Approval and the one-cycle check can write local state inside the new review directory.

```powershell
$Config = $env:TEES4_PRODUCTION_ARTWORK_CONFIG
if (-not $Config -or -not (Test-Path -LiteralPath $Config -PathType Leaf)) {
    throw 'Load the absolute path to the reviewed automatic artwork configuration.'
}
$Config = (Resolve-Path -LiteralPath $Config -ErrorAction Stop).Path
$Backups = [ordered]@{
    TEES4_DATABASE = 'worker.sqlite'
    TEES4_PRODUCTION_QUEUE_DATABASE = 'production-queue.sqlite'
    TEES4_ARTWORK_UPLOAD_JOURNAL = 'artwork-uploads.sqlite'
}
foreach ($Name in $Backups.Keys) {
    $Backup = Read-Host "Path to the existing standalone SQLite backup for $Name"
    $Target = Join-Path $Run $Backups[$Name]
    Copy-Item -LiteralPath $Backup -Destination $Target -ErrorAction Stop
    Set-Item -Path "Env:$Name" -Value $Target
}
$env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'false'
Remove-Item Env:TEES4_ARTWORK_DRIVE_WRITER_CREDENTIALS -ErrorAction SilentlyContinue

$Cli = '.\dist\src\cli.js'
$Reconcile = @('production-artwork-standing-version-reconcile', '--config', $Config,
    '--file-id', '1uTqqD3gvY24__DnCDQyRXSo63QVczXl4')
$PreviewFile = Join-Path $Run 'preview.json'
& node.exe $Cli @Reconcile | Set-Content -LiteralPath $PreviewFile -Encoding UTF8
if ($LASTEXITCODE -ne 0) { throw 'The evidence preview failed. Review the reported blocker.' }
$Preview = Get-Content -Raw -LiteralPath $PreviewFile | ConvertFrom-Json
if ($Preview.mode -ne 'read_only_preview' -or $Preview.reviewDigest -cnotmatch '^[0-9a-f]{64}$') {
    throw 'The evidence preview is incomplete.'
}
Get-Content -LiteralPath $PreviewFile
```

Review both original approval records and the exact evidence above. Record the approval only after the authorized operator has personally reviewed the preview. The command repeats the Drive and Master Input checks before applying one atomic local transaction to the copied journal.

```powershell
$Operator = Read-Host 'Authorizing operator name'
$Reason = Read-Host 'Approval rationale for this exact 4 to 6 transition'
$ReceiptFile = Join-Path $Run 'reconciliation.json'
& node.exe $Cli @Reconcile --approve --review-digest $Preview.reviewDigest `
    --approved-by $Operator --reason $Reason | Set-Content -LiteralPath $ReceiptFile -Encoding UTF8
if ($LASTEXITCODE -ne 0) { throw 'Reconciliation failed. Review the reported blocker.' }

$CycleFile = Join-Path $Run 'one-cycle.json'
& node.exe $Cli production-artwork-run --config $Config |
    Set-Content -LiteralPath $CycleFile -Encoding UTF8
$CycleExit = $LASTEXITCODE
$Cycle = Get-Content -Raw -LiteralPath $CycleFile | ConvertFrom-Json
if ($Cycle.mode -ne 'dry_run') { throw 'The dry-run cycle did not reach artwork assessment.' }
$Skus = @('2874528761', '7216454957')
$Cycle.results | Where-Object { $_.artworkSku -in $Skus } |
    Select-Object artworkSku, variation, status, issue, sourceVersionTransition | Format-List
$Cycle.blockers | Where-Object { $_.artworkSku -in $Skus } | Format-Table
Write-Host "Cycle exit code: $CycleExit. Reports: $Run"
```

The command runs once with no SKU filter, so both SKUs are assessed in the same cycle. Omit `--upload` and `--scheduled` and leave the existing PRINTHOST task untouched. For each target SKU that reaches source verification, confirm `sourceVersionTransition` reports 4 → 6 and the reviewed digest. `READY` and `REUSED` indicate successful source verification. Other source, discovery or destination holds still apply. If a SKU never reaches verification, use its reported blocker, including an existing product, legacy output or upload claim. An existing claim tied to a different operation ID stays blocked as `ARTWORK_UPLOAD_CLAIM_CONFLICT`. A nonzero dry-run exit can also reflect unrelated rows.

Retain the preview, local receipt and cycle report in the review directory. The journal keeps the original approvals, original timestamps and the new operator, reason, time and digest. Existing uploads and claims remain intact. Keep this rehearsal separate from the live deployment decision. Applying to the authoritative journal would require a separately authorized maintenance window, a fresh preview on that journal, and an idle worker using the reviewed build. Keep the rehearsal databases in the review directory.
