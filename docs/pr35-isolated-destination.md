# Isolated Shopify publication experiment | December 25, 2026

[Preparation authority](https://github.com/austin957/tees4-production-worker/pull/35#issuecomment-8070442802) only. No store exists under this package. Production NO-GO. No credentials, orders, sales, renewal or canary. Never run the Worker or connect PRINTHOST.

## Austin's decision card

1. Separately authorize only an empty Dev store feasibility check. Proposed name tees4-isolation-01 (availability unknown), Austin owner, USD 0 ceiling, no billing or app installation. Permit removal of default channels only on that new store if supported. If unavailable, stop without substitution.
2. After evidence of zero channels, separately authorize the two exact installations and settings below for the recorded numeric shop and permanent domain. Record consent screens and cost before accepting. No trial conversion or charge. Include authorization to revoke these test credentials and disconnect both test apps on abort.
3. After clean evidence, separately approve a single invocation naming shop ID/domain, Mockupify workspace and destination ID, template ID, supplied test artwork SHA-256 and attribution, assigned non-production SKU, one color/size matrix, operator, UTC window, cost cap and incident authority. No automatic cleanup deletion. Missing fields block execution.

## Setup checklist for later authorization

- [ ] Austin uses a dedicated MFA account with dev-store creation permission in a separate Shopify developer organization. Use a clean browser profile and isolated machine without production logins, tokens, browser extensions, ADC, sync folders, CLI profiles or Worker jobs. No staff, collaborators, shared organizations, production data copies or delegated publishers.
- [ ] [Dev Dashboard](https://dev.shopify.com/) > Stores > Create store > Dev. Use the approved name, US, Basic simulation if offered, no preview or generated data. Record permanent myshopify.com domain and shop ID independently from store admin/owner records. Never accept 76973965603. No paid plan, real payments, domains, shipping, POS locations for selling, social feeds, headless clients, public previews or password sharing.
- [ ] [Dev stores](https://shopify.dev/docs/apps/build/stores/development-stores) are test-only with a mandatory password page. A public password prompt is possible. If even a login page is forbidden, stop. In Settings > Sales channels inspect all entries. Under separate configuration authority use the [channel removal controls](https://help.shopify.com/en/manual/online-sales-channels/manage) for defaults including Online Store, Shop and POS. If any channel must remain, STOP. Password protection or autoPublish off alone fails. Confirm logged-out root and product URLs expose no catalog, purchase or checkout. Do not enter a password. Capture dated evidence.
- [ ] Inspect Settings > Apps, Users, sales channels, custom apps, webhooks, catalogs, schedules and Flow. Require no unrelated publishers, workflows, feeds or integrations. Record all built-ins and permissions. Any uninspectable actor or required publication is a hold. Recheck before and after each connection and after review.
- [ ] Under gate 2 install a dedicated same-organization Admin verifier app restricted to read_products and read_publications. No write, customer, order, storefront, webhook or publication-write permissions. Use its own short-lived shop-specific token from secure storage, never Mockupify credentials. Capture empty baseline below before connecting Mockupify.
- [ ] Use a fresh Mockupify tenant and separate login with exactly one test destination. No shared account, switching production destinations, API keys or imported production templates. Install only from [Mockupify](https://apps.shopify.com/mockupify) on the confirmed dev domain. Maximum read_products and write_products (observed existing integration), no write_publications, inventory, orders, customers, themes or extra grants. Decline broader access. No background export, automatic publish, retries or other integrations. If no verifiable isolated route or no dev eligibility, stop.
- [ ] Cost ceiling USD 0. Shopify Dev testing requires no paid subscription. Third-party paid plans must be eligible for free development testing. Mockupify advertises Basic USD 15/month (150 designs, unlimited exports), Unlimited USD 50/month, seven-day trials. A trial does not prove free Dev eligibility or API access. No paid fallback, billing approval, SMS, domain, additional services or production subscription reuse. Record actual offer, renewal date and API entitlement. Stop on any charge or unsupported test plan.
- [ ] Repeat empty baseline and compare permission screenshots. Owner records IDs, UTC, API version, request IDs and signed evidence hashes outside Git. No raw authorization headers, cookies or secrets.

## Read-only evidence capture after approval

Node 24 offline test from repository root is safe now.

```powershell
node scripts/pr35-isolation-offline.mjs --self-test
```

For later use only, in a fresh PowerShell 7 session on the isolated machine. Replace the two placeholders only from gate 2 signed records. Pre-create a private C:\IsolatedEvidence folder outside Git on the isolated host under setup authorization. If the proposed domain is unavailable stop for a revised approved pin. Run from the checkout with absolute output paths. Never use production environment variables. Verify the query against the approved commit first.

```powershell
$domain = '<approved-dev-domain>'
$shop = '<approved-numeric-shop-id>'
if ($domain -cne 'tees4-isolation-01.myshopify.com' -or $domain -cnotmatch '^[a-z0-9][a-z0-9-]*\.myshopify\.com$' -or $shop -notmatch '^[1-9][0-9]*$' -or $shop -eq '76973965603') { throw 'Unapproved identity' }
$body = @{query=(Get-Content -Raw docs/pr35-isolation.graphql)} | ConvertTo-Json -Compress
function Save-IsolationObservation([string]$File, [string]$Product) {
  $ErrorActionPreference = 'Stop'
  if (!( [IO.Path]::IsPathFullyQualified($File)) -or (Test-Path -LiteralPath $File)) { throw 'Need new absolute evidence path' }
  $token = Read-Host 'Dev verifier token only' -MaskInput
  try {
    $response = Invoke-WebRequest -Method Post -Uri "https://$domain/admin/api/2026-10/graphql.json" -MaximumRedirection 0 -MaximumRetryCount 0 -TimeoutSec 30 -Headers @{'X-Shopify-Access-Token'=$token} -ContentType 'application/json' -Body $body
  } finally { Remove-Variable token }
  if (!$response.Headers['X-Request-ID'] -or $response.StatusCode -ne 200 -or $response.Headers['X-Shopify-API-Version'][0] -ne '2026-10') { throw 'Transport/version hold' }
  $stream = [IO.File]::Open($File,'CreateNew','Write')
  try { $response.RawContentStream.Position=0; $response.RawContentStream.CopyTo($stream) } finally { $stream.Dispose() }
  [DateTime]::UtcNow.ToString('o')
  $response.Headers['X-Request-ID']
  node scripts/pr35-isolation-offline.mjs $File $domain $shop $Product
  if ($LASTEXITCODE) { throw 'Evidence hold' }
}
Save-IsolationObservation 'C:\IsolatedEvidence\before.json' 'empty'
# Later, only with the independently correlated numeric product ID
# Save-IsolationObservation 'C:\IsolatedEvidence\first.json' 'REPLACE_WITH_PRODUCT_ID'
```

The [fixed query](pr35-isolation.graphql) uses [publications](https://shopify.dev/docs/api/admin-graphql/2026-10/queries/publications) and [resource publication records](https://shopify.dev/docs/api/admin-graphql/2026-10/objects/ResourcePublicationV2) including staged records. One publication or a second product already fails, so no pagination beyond the first page is accepted. Confirm in Admin independently. Preserve failed observations. Hashing detects later changes only if hashes are retained separately. A response file alone cannot authenticate origin.

## Single authorized observation

1. Gate 3 only. Confirm no prior attempt, fresh EMPTY evidence, no outstanding export and exactly one selected isolated destination. Use the same documented export route as production or mark the comparison inconclusive. Respect the 16:15-22:00 America/Chicago protected window and require more than 60 minutes until cutoff for export. No production grant, spreadsheets, Drive, SKU updates, channels or test purchases.
2. Use one approved isolated template and one assigned test design for one product. Record exact inputs and hash in a separate durable attempt log before each operation. Create one batch, upload one design once and record acknowledgments. Recheck EMPTY. Persist one export claim before submitting once. Disable retries. Any ambiguous response freezes the claim permanently pending read-only reconciliation. Never resend.
3. Record batch, design, template, export and Shopify product/variant IDs from response, detail and independent Admin records. Require exact correlation, never title alone. Capture the first available product response immediately and retain it even if ID correlation is pending. Check again at export completion, +1, +5, +15 minutes and reviewer sign-off with unique files. Observe Admin activity and provider history throughout. Honor throttling and log any coverage gap as inconclusive. No manual status changes.
4. DRAFT_ZERO_OBSERVED supports draft at sampled times only. ACTIVE_ZERO_OBSERVED disproves draft at that sample and requires hold. Any publication, staged record, unexpected identity, extra product, missing evidence or error stops the test. Zero channels cannot demonstrate what would happen with channels present or exclude transient publication attempts. Never promote these results automatically to production route evidence. Preserve five approvals and 6240 quarantine unchanged.

## Containment and rollback

On any anomaly stop immediately and retain all claims. Under explicit incident authority revoke only test exporter access and disable isolated integrations. Otherwise escalate to Austin immediately without changing settings. Never reconnect or rerun. Record final independent read and app, access and channel inventories before revoking verifier credentials. Confirm no recurring billing. Securely retain redacted IDs, timestamped evidence, hashes, screenshots, attempt log and decision under Austin's control through review. No deletion until separate written retention/disposal approval. Then remove only listed test products, assets, connections and store if authorized and supported, confirm removal and billing state and retain audit receipt. No production rollback action is needed for an isolated test.
