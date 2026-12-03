# Tees-4 Production Worker

The TypeScript and Node.js worker exercises artwork intake, product processing, manual publication approval, and initial variant SKU assignment with simulated services. All job and simulated effect records are stored in local SQLite.

The production queue supports read-only Shopify catalog discovery, duplicate review, and operator next actions. The [Phase C preparation guide](docs/production-preparation.md) covers assembling a read-only Mockupify review packet for an assignment. The [Phase D artwork guide](docs/production-artwork.md) covers read-only Google Drive discovery and compatible evidence drafts. The [Phase E artwork guide](docs/production-artwork-automatic.md) covers automatic PNG sizing, local review and the upload plan. See the [production discovery guide](docs/production-discovery.md).

## Setup

Use Node.js 24 and npm. Run these commands from the repository root.

```sh
npm ci
npm run typecheck
npm test
npm run build
npm run worker -- help
```

### Windows test validation

From PowerShell in the checkout, use Node.js 24 and run:

```powershell
node --version
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run build
```

Use a local NTFS workspace and temporary directory so the filesystem supports the hard-link and junction fixtures. The suite checks directory links, dangling SQLite sidecar links, traversal, and protected database paths without requiring Developer Mode. A dedicated staged-PNG test also checks a native file symlink. On Windows it reports a skip only if the OS denies fixture creation with `EPERM`. To exercise that case as well, enable Windows Developer Mode or run PowerShell with the symbolic-link privilege and rerun `npm.cmd test`. No live service credentials or production databases are needed.

## Run a dry-run job

```sh
npm run --silent worker -- submit examples/artwork.json
npm run --silent worker -- run
npm run --silent worker -- list
```

Copy the `jobId` from the submit output. Review the planned actions and recorded designer before approving this fixture.

```sh
npm run --silent worker -- inspect JOB_ID
npm run --silent worker -- approve JOB_ID approve-publication --by local-operator
npm run --silent worker -- run
npm run --silent worker -- inspect JOB_ID
npm run --silent worker -- effects
```

The final report shows `completed` and three `planned` stages. The effects command returns `{}` on a fresh database used for dry runs only. Dry-run writes job, approval, and checkpoint records to SQLite.

## Configuration and usage

| Variable | Default | Purpose |
| --- | --- | --- |
| `TEES4_CONFIG` | `examples/workflow.json` | Workflow JSON used when submitting new jobs |
| `TEES4_DATABASE` | `.tees4/worker.sqlite` | Local queue, simulated effects, and product binding registry |
| `TEES4_MOCKUPIFY_API_KEY` | Unset | Bearer credential for the private Mockupify read commands |
| `TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES` | Unset | Positive whole-minute safety margin required to start a new simulated Mockupify export |

Relative paths are resolved from the current working directory. Repeat `run` after a retry becomes due or after approving a gate. The command processes currently eligible stages and exits. Use `--limit N` to cap the number of stage claims, and `--mode simulate` on submission to exercise simulated writes. The job runner registers simulated write adapters. Execution logs are newline-delimited JSON on stderr. Commands emit JSON results on stdout and return a nonzero status for command errors or terminal failures encountered by `run`.

- [Architecture](docs/architecture.md)
- [Workflow configuration and recovery walkthrough](docs/workflow.md)
- [Product binding registry](docs/product-bindings.md)
- [Development instructions](AGENTS.md)

## Phase 2 sheet-backed SKU workflow

Use the [SKU processing guide](docs/sku-processing.md) to run a two-garment fixture, preview variant assignments, or simulate local SKU writes. The guide describes the read-only Master Input adapter, Shopify ID bindings, and the Central-time protection window.

## Phase 3 Google Sheets intake

The [Google Sheets intake guide](docs/google-sheets.md) covers read-only authorization, header and eligibility configuration, and previewing or queuing verified garment assignments.

## Phase 4 garment completion

The [garment completion guide](docs/garment-completion.md) shows how to simulate a Master Input column I update and inspect independent results for each garment.

## Phase 5 Mockupify export preparation

The [Mockupify guide](docs/mockupify.md) covers read-only API commands, the Phase 18 live-catalog export preview, the simulated export queue, and Shopify ID reconciliation.

## Phase 6 Shopify read-only inspection

The [Shopify read-only guide](docs/shopify-readonly.md) covers authorizing the dedicated app, inspecting products and variants, and comparing explicit Shopify bindings against Master Input.

## Phase 9 source SKU reconciliation

Use [source SKU reconciliation](docs/shopify-reconciliation.md) to compare independently reviewed source evidence and Master Input rows against a known Shopify product. The command only reports possible bindings for owner review.

## Phase 10 product matching

Use the [product matching guide](docs/shopify-product-matching.md) to rank Shopify candidates against Master Input and produce binding proposals for owner review.
