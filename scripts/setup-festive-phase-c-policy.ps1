[CmdletBinding()]
param(
    [ValidateSet('Draft', 'Evidence', 'Assess')]
    [string]$Mode = 'Draft',
    [string]$ArtworkConfig = $env:TEES4_PRODUCTION_ARTWORK_CONFIG,
    [string]$ColorMappings = $env:TEES4_PHASE_C_COLOR_MAPPINGS
)

$ErrorActionPreference = 'Stop'
$env:TEES4_PIPELINE_UNATTENDED_ENABLED = 'false'
$env:TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED = 'false'
$env:TEES4_ARTWORK_DRIVE_UPLOAD_ENABLED = 'false'
Remove-Item Env:TEES4_PHASE_C_POLICY_FILE -ErrorAction SilentlyContinue

$Repo = Split-Path -Parent $PSScriptRoot
if (-not $env:LOCALAPPDATA -or -not [IO.Path]::IsPathRooted($env:LOCALAPPDATA)) {
    throw 'Use the PRINTHOST worker account with an absolute LOCALAPPDATA path.'
}
$Review = Join-Path (Join-Path $env:LOCALAPPDATA 'Tees4-Production-Worker') 'phase-c-isolated-discovery'
$Directory = Get-Item -LiteralPath $Review
if (-not $Directory.PSIsContainer -or ($Directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Use the existing protected Phase C review directory.'
}
$Policy = Join-Path $Review 'festive-phase-c-admission-v2.json'
$Observation = Join-Path $Review 'festive-phase-c-shop-observation.json'
$ShopId = 'gid://shopify/Shop/76973965603'
$ShopDomain = '64c645.myshopify.com'
$SheetId = '1UxdIY03ICu5t2G0fEo0nor6-giAEF4xdMuNEvYN_JMM'
$Sku = '7447331645-320'

function Write-NewJson([string]$Path, $Value) {
    $Bytes = [Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 12) + [Environment]::NewLine)
    $File = [IO.File]::Open($Path, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $File.Write($Bytes, 0, $Bytes.Length) } finally { $File.Dispose() }
}

if ($Mode -eq 'Evidence') {
    $TemplateEvidence = Join-Path $Review 'hoodie-10681-template-evidence-v1.json'
    Write-NewJson $TemplateEvidence ([ordered]@{
        schemaVersion = 1
        shopId = $ShopId
        shopDomain = $ShopDomain
        templateId = 10681
        garment = 'Adult Sweatshirt'
        title = 'Hoodie'
        type = 'Unisex Hoodie'
        description = ''
        tags = @('readytobuy', 'Adult', 'hoodie', '320', 'adjust')
        titleProjection = 'design_title_then_template_title'
        catalogDigest = $null
        grantApprovedAt = $null
        dashboard = [ordered]@{ observedAt = $null; reference = 'https://mockupify.io/dashboard/products/10681/edit/' }
        review = [ordered]@{ by = $null; evidence = $null; reviewedAt = $null; expiresAt = $null }
        reference = [ordered]@{
            productSku = '7216454957-320'; exportId = 20216; batchId = 6156; designId = 70333
            productGid = 'gid://shopify/Product/10504471642403'
        }
    })
    Write-Output $TemplateEvidence
    return
}

if ($Mode -eq 'Draft') {
    if ((Test-Path -LiteralPath $Policy) -or (Test-Path -LiteralPath $Observation)) {
        throw 'An existing policy or observation file was found. This command does not overwrite either file.'
    }
    Write-NewJson $Policy ([ordered]@{
        schemaVersion = 2
        enabled = $false
        owner = $null
        evidence = $null
        shopId = $ShopId
        shopDomain = $ShopDomain
        spreadsheetId = $SheetId
        observation = $Observation
        approvedAt = $null
        expiresAt = $null
        maxProducts = 1
        templates = @([ordered]@{ id = 10681; garment = 'Adult Sweatshirt'; price = $null; metadataDigest = $null })
    })
    Write-NewJson $Observation ([ordered]@{
        shopId = $ShopId
        shopDomain = $ShopDomain
        observedAt = $null
        connectionEvidence = $null
        exclusiveBatchControlEvidence = $null
        publication = [ordered]@{ verifiedAt = $null; evidence = $null; livePublications = $null; stagedPublications = $null }
        hextom = [ordered]@{
            verifiedAt = $null; holdUntil = $null; evidence = $null; verifiedBy = $null
            paused = $null; noPendingWork = $null; noInFlightWork = $null
        }
    })
    Write-Output $Policy, $Observation
    return
}

$env:TEES4_DATABASE = Join-Path $Review 'registration-worker.sqlite'
$env:TEES4_PRODUCTION_QUEUE_DATABASE = Join-Path $Review 'christmas-kittens-queue.sqlite'
$env:TEES4_ARTWORK_UPLOAD_JOURNAL = Join-Path $Review 'artwork-upload-handoff-copy.sqlite'
foreach ($File in @($Policy, $Observation, $env:TEES4_DATABASE, $env:TEES4_PRODUCTION_QUEUE_DATABASE,
        $env:TEES4_ARTWORK_UPLOAD_JOURNAL, $ArtworkConfig, $ColorMappings)) {
    if (-not $File -or -not [IO.Path]::IsPathRooted($File) -or -not (Test-Path -LiteralPath $File -PathType Leaf)) {
        throw 'Supply existing absolute paths for the protected policy, observation, three isolated SQLite files, artwork config, and color crosswalk.'
    }
}
$env:TEES4_PRODUCTION_ARTWORK_CONFIG = $ArtworkConfig
$env:TEES4_PHASE_C_COLOR_MAPPINGS = $ColorMappings
$env:TEES4_PHASE_C_GENERAL_ADMISSION = 'true'
$env:TEES4_PHASE_C_CANDIDATE = $Sku
Remove-Item Env:TEES4_PHASE_C_MANIFESTS -ErrorAction SilentlyContinue

Push-Location -LiteralPath $Repo
try {
    # Validate the actual disabled files with the deployed worker's parsers.
    $ValidatedDraft = @'
import assert from 'node:assert/strict';
import { readJson } from './dist/src/config.js';
import { parseAdmissionPolicy } from './dist/src/production-admission-policy.js';
import { mockupifyCorrelation } from './dist/src/mockupify-preparation.js';
import { readArtworkConfig } from './dist/src/production-artwork-config.js';
import { readVerifiedSupplierColors } from './dist/src/production-supplier-color-mapping.js';
import { parseStarsObservation } from './dist/src/stars-supervised.js';
const [policyPath, observationPath, sku, shopId, shopDomain, artworkPath, colorsPath] = process.argv.slice(2);
const draft = readJson(policyPath, 'disabled Phase C policy');
assert.equal(draft.enabled, false);
assert.equal(draft.observation, observationPath);
const now = Date.now();
const policy = parseAdmissionPolicy({ ...draft, enabled: true }, now);
assert.equal(policy.shopId, shopId);
assert.equal(policy.shopDomain, shopDomain);
assert.equal(policy.maxProducts, 1);
assert.equal(policy.templates.length, 1);
assert.equal(policy.templates[0].id, 10681);
assert.equal(policy.templates[0].garment, 'Adult Sweatshirt');
const raw = readJson(observationPath, 'independent provider observation');
assert.ok(Object.keys(raw).every(key => ['shopId', 'shopDomain', 'observedAt', 'connectionEvidence',
  'exclusiveBatchControlEvidence', 'publication', 'hextom'].includes(key)));
const { correlationId } = mockupifyCorrelation(policy.spreadsheetId, sku);
const observation = parseStarsObservation({ ...raw, correlationId, batchId: null, designId: null });
assert.equal(observation.shopId, shopId);
assert.equal(observation.shopDomain, shopDomain);
const current = time => Number.isSafeInteger(time) && time <= now && now - time <= 30 * 60_000;
assert.ok(current(observation.observedAt) && current(observation.publication?.verifiedAt) &&
  current(observation.hextom?.verifiedAt), 'Current independent account, publication and Hextom evidence is required.');
assert.ok(observation.hextom.holdUntil > now + 60 * 60_000, 'The independently verified Hextom hold must leave more than 60 minutes.');
const config = readArtworkConfig(artworkPath);
assert.ok(config.automaticProduction && config.garmentVariations.get('Adult Sweatshirt') === 'Adult',
  'Use the reviewed automatic production artwork configuration.');
const colors = readVerifiedSupplierColors(colorsPath);
assert.ok(colors.has('10681:11') && colors.has('10681:00'), 'Both exact two-digit entries need independent supplier evidence.');
console.log(JSON.stringify(draft));
'@ | & node.exe --input-type=module - $Policy $Observation $Sku $ShopId $ShopDomain $ArtworkConfig $ColorMappings
    if ($LASTEXITCODE -ne 0) { throw 'Local policy or evidence validation failed. The policy remains disabled.' }

    $Draft = $ValidatedDraft | ConvertFrom-Json
    if ($Draft.templates[0].metadataEvidence) {
        $Verified = & node.exe '.\dist\src\cli.js' production-mockupify-template-evidence $Draft.templates[0].metadataEvidence | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $Verified.templateId -ne 10681 -or
            $Verified.metadataDigest -cne $Draft.templates[0].metadataDigest) {
            throw 'The approved reusable template evidence did not verify. The policy remains disabled.'
        }
    } else {
        $Template = & node.exe '.\dist\src\cli.js' mockupify-template-review 10681 | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or $Template.matchCount -ne 1 -or $Template.template.title -cne 'Hoodie' -or
            $Template.template.type -cne 'Unisex Hoodie' -or $Template.template.library -ne $false) {
            throw 'The authenticated catalog did not confirm exactly one installed Hoodie template 10681.'
        }
        if (-not $Template.standingMetadata.digest) {
            $Blockers = $Template.standingMetadataBlockers -join ', '
            throw "Mockupify standing metadata is unverified ($Blockers). Keep the policy disabled and review the Hoodie standing evidence proposal."
        }
        if ($Template.standingMetadata.digest -cne $Draft.templates[0].metadataDigest) {
            throw 'Current Mockupify standing metadata differs from the owner-reviewed digest.'
        }
    }
    if ($Draft.enabled -ne $false) { throw 'The stored policy must remain disabled.' }

    $Preview = Join-Path $Review ('festive-phase-c-preview-' + [Guid]::NewGuid().ToString('N') + '.json')
    $Draft.enabled = $true
    Write-NewJson $Preview $Draft
    try {
        $env:TEES4_PHASE_C_POLICY_FILE = $Preview
        & node.exe '.\scripts\production-worker-cycle.mjs' --phase-c --dry-run
        if ($LASTEXITCODE -ne 0) { throw 'Phase C argument preview failed.' }
        & node.exe '.\scripts\production-worker-cycle.mjs' --phase-c
        if ($LASTEXITCODE -ne 0) { throw 'Read-only Phase C assessment failed.' }
    } finally {
        Remove-Item Env:TEES4_PHASE_C_POLICY_FILE -ErrorAction SilentlyContinue
        Remove-Item -LiteralPath $Preview
    }
} finally { Pop-Location }
