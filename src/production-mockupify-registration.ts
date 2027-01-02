import { lstatSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { isMockupifyDesignText } from './mockupify-design-upload.js';
import { inspectArtworkPng } from './artwork-png.js';
import { object, onlyKeys, requiredText } from './config.js';
import { WorkerError } from './model.js';
import { mockupifyDigest, unresolvedMockupifyReview } from './mockupify-writer-model.js';
import type { ProductionRegistrationApproval, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { assertCurrentMockupHandoff, assertProductionMockupPreview } from './production-mockupify-upload-policy.js';
import { phaseCRegistrationScope, standingRegistrationScope } from './mockupify-writer-model.js';
import { kittensPhaseCAssignments } from './production-phase-c-artwork-evidence.js';
import { prepareProduction } from './production-preparation.js';
import type { PreparationEvidence } from './production-preparation-input.js';
import { readPilotRetailApproval } from './production-retail-price-approval.js';
import { assertProductionRowPlan, starsRow15 } from './stars-supervised.js';

const pilotVariants = new Map<string, number>([
  ['7216454957-202LS', 24], ['2874528761-235', 20], ['2874528761-320Y', 10], ['7216454957-320', 18],
]);

export function isRegistrationPilotSku(sku: string) {
  return pilotVariants.has(sku);
}

export async function previewPhaseCRegistration(productSku: string, evidence: Parameters<typeof prepareProduction>[1],
  journalPath: string | undefined, clock = Date.now, standing?: { digest: string; price: string; readOnly?: true; continuous?: boolean }) {
  if (isRegistrationPilotSku(productSku) === !!standing) {
    throw new WorkerError('PHASE_C_REGISTRATION_SKU', 'Supply an exact Product SKU from the four-product Christmas Kittens registration pilot.');
  }
  if (!evidence.readStaged) {
    throw new WorkerError('MOCKUPIFY_DISPATCH_MANIFEST_REQUIRED', 'Supply the approved staging manifests and supplier-color crosswalk.');
  }
  const readStaged = evidence.readStaged;
  let verified: PreparationEvidence['stagedMockup'];
  const packet = await prepareProduction(productSku, {
    ...evidence,
    inputs: new Map(),
    readStaged: async (sku, row) => {
      const staged = await readStaged(sku, row);
      verified = staged.stagedMockup;
      return staged;
    },
  }, clock);
  const staged = verified;
  const phaseC = packet.plan;
  const { source, sourceDigest, expectedShopify, mappings, colors } = phaseC;
  const { mockupOnlyApproval, originalRef, originalSha256, preparedSha256, designerAttribution } = phaseC.artwork;
  const scope = standing && staged ? { artworkSku: source.artworkSku, garment: source.garment, variation: staged.variation } :
    [...kittensPhaseCAssignments].find(([sku]) => sku === productSku)?.[1];
  const variants = expectedShopify.variants;
  const price = standing?.price ?? readPilotRetailApproval().get(productSku);
  if (!scope || !staged || !mockupOnlyApproval || !packet.coverage.complete ||
      source.sourceRow < 12 || source.productSku === starsRow15.productSku || source.productSku !== productSku ||
      source.artworkSku !== scope.artworkSku || source.garment !== scope.garment || staged.variation !== scope.variation ||
      (!standing?.readOnly && staged.provenance.preparation?.status !== 'SKIPPED_NOT_REQUIRED' && (!staged.preparedPath || !isAbsolute(staged.preparedPath))) || staged.sourceDigest !== sourceDigest ||
      staged.originalRef !== originalRef || staged.originalSha256 !== originalSha256 || staged.preparedSha256 !== preparedSha256 ||
      staged.provenance.originalSha256 !== originalSha256 || staged.provenance.mockupifySha256 !== preparedSha256 ||
      originalRef !== `drive:${staged.provenance.originalDriveFileId}@revision:${staged.realizedSource.revisionId}` ||
      staged.provenance.designer !== designerAttribution ||
      (!standing && variants.length !== pilotVariants.get(productSku)) || !price || variants.some(variant => variant.price !== price)) {
    throw new WorkerError('PHASE_C_REGISTRATION_SCOPE', 'The verified row, artwork provenance, exact pilot variant count or approved retail does not match.');
  }
  const { width, height } = inspectArtworkPng(staged.png, staged.provenance.preparation?.status === 'SKIPPED_NOT_REQUIRED'
    ? { staticOnly: true } : { staticOnly: true, expectedDpi: 300 });
  if (!standing && (width !== 1800 || height !== 1800)) {
    throw new WorkerError('PHASE_C_MOCKUP_DIMENSIONS', 'Require the exact reviewed 1800 × 1800 mockup PNG.');
  }
  const tags = [...new Set((source.tags ?? '').split(',').map(tag => tag.trim()).filter(tag => tag && tag !== 'adjust'))];
  const description = standing ? source.description : requiredText(source.description, 'Master Input design description');
  if (!isMockupifyDesignText(description) || !description.trim() || /\p{Cc}/u.test(description.replace(/[\r\n\t]/g, ''))) {
    throw new WorkerError('PHASE_C_DESCRIPTION_REQUIRED', 'Use a complete provider-compatible Master Input description.');
  }
  const designDescription = description.includes(designerAttribution) ? description : description + '\n\nDesigned by ' + designerAttribution;
  if (!isMockupifyDesignText(designDescription)) {
    throw new WorkerError('PHASE_C_DESCRIPTION_REQUIRED', 'The provider description must fit without truncating designer attribution.');
  }
  const catalogColors = colors.map(color => ({ id: color.mockupifyColorId, name: color.name, price: color.price, sizes: color.sizes }));
  const plan: SupervisedMockupifyPlan = {
    mode: 'production',
    source,
    sourceEvidence: sourceDigest,
    correlation: {
      ...phaseC.mockupify.correlation,
      planFingerprint: packet.planDigest,
      namedColors: colors.map(({ name, mockupifyColorId }) => ({ name, mockupifyColorId })),
    },
    productionRow: {
      registrationScope: standing ? standingRegistrationScope : phaseCRegistrationScope,
      ...(standing ? { standingPolicyDigest: standing.digest } : {}),
      ...(standing?.continuous ? { continuousCreation: true as const, finalSkuPolicy: 'product-color-v1' as const } : {}),
      phaseCPlanDigest: packet.planDigest,
      artworkApprovalDigest: mockupifyDigest({ originalRef, originalSha256, preparedSha256, mockupOnlyApproval }),
      exportEvidenceDigest: mockupifyDigest({ catalog: phaseC.catalogEvidenceDigest, shop: expectedShopify.shopId, discoveryRun: packet.discoveryRun }),
      preparationEvidenceDigest: mockupifyDigest({ sourceDigest, mappings, colors }),
      variation: scope.variation,
      mockupAsset: {
        status: 'MOCKUP_ASSET_METHOD_APPROVED', policy: mockupOnlyApproval.policy, variation: scope.variation,
        mockupSha256: preparedSha256, width, height, bytes: staged.png.length,
        ...(staged.provenance.preparation ? { preparation: staged.provenance.preparation } :
          { productionSha256: staged.provenance.productionSha256!, driveFileId: staged.provenance.productionDriveFileId! }),
        ...(standing ? { originalVersion: staged.realizedSource.version } : {}),
      },
    },
    artwork: { originalRef, originalSha256, preparedSha256 },
    colors: colors.map(({ sizes: _sizes, price: _price, ...color }) => color),
    catalogColors,
    review: {
      artworkRegistryName: requiredText(source.sheetArtworkName, 'Master Input artwork name'),
      designerAttribution,
      design: {
        title: requiredText(source.title, 'Master Input design title'),
        description: designDescription,
        vendor: expectedShopify.vendor, extra_title: '', extra_price: '0.00', search_tags: tags.join(', '),
      },
      shop: { id: expectedShopify.shopId, domain: expectedShopify.domain, connectionEvidence: '' },
      product: { title: null, descriptionHtml: null, status: 'ACTIVE', vendor: expectedShopify.vendor,
        tags: [...tags, 'adjust'], variants },
      exclusiveBatchControlEvidence: null,
      publicationSafety: null,
    },
  };
  assertProductionRowPlan(plan, true);
  assertProductionMockupPreview(plan, staged.png);
  if (!staged.provenance.preparation) assertCurrentMockupHandoff(plan, journalPath);
  return {
    mode: 'read_only' as const, executionAuthorized: false as const, stage: 'PHASE_C_REGISTRATION_PREVIEW',
    productSku, sourceRow: source.sourceRow, variation: scope.variation, templateId: mappings.template.id,
    variantCount: variants.length, retail: price, discoveryRun: packet.discoveryRun, writeDeferral: packet.writeDeferral,
    ...(standing?.readOnly ? { coverage: packet.coverage } : {}),
    planDigest: mockupifyDigest(plan), pngPath: staged.preparedPath, pngSha256: preparedSha256,
    unresolvedReview: ['shop.connectionEvidence', ...unresolvedMockupifyReview(plan.review)],
    plan,
  };
}

export function registrationApproval(value: unknown, plan: SupervisedMockupifyPlan): ProductionRegistrationApproval {
  const row = object(value, 'Owner local registration approval');
  onlyKeys(row, ['scope', 'planDigest', 'approvedBy', 'evidence'], 'Owner local registration approval');
  if (row.scope !== 'local_registration_only' || row.planDigest !== mockupifyDigest(plan)) {
    throw new WorkerError('MOCKUPIFY_REGISTRATION_APPROVAL_REQUIRED', 'Supply separate owner approval for this exact plan digest and local registration only.');
  }
  return { scope: row.scope, planDigest: row.planDigest,
    approvedBy: requiredText(row.approvedBy, 'Registration approver'), evidence: requiredText(row.evidence, 'Owner approval reference') };
}

export function assertSameRegistrationPlan(current: SupervisedMockupifyPlan, reviewed: SupervisedMockupifyPlan) {
  if (mockupifyDigest(current) !== mockupifyDigest(reviewed)) {
    throw new WorkerError('PHASE_C_REGISTRATION_CHANGED', 'Live Phase C evidence changed. Review a new preview and approve its exact plan digest.');
  }
}

function isolatedFile(path: string | undefined, env: NodeJS.ProcessEnv, name: string, existing = true) {
  const localAppData = requiredText(env.LOCALAPPDATA, 'Local application data directory');
  const root = join(localAppData, 'Tees4-Production-Worker', 'phase-c-isolated-discovery');
  const file = requiredText(path, name);
  const equal = (a: string, b: string) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  const plainDirectory = (directory: string) => lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() &&
    equal(realpathSync(directory), resolve(directory));
  if (!isAbsolute(localAppData) || !isAbsolute(file) || !equal(dirname(resolve(file)), root) || !plainDirectory(root)) {
    throw new WorkerError('PHASE_C_ISOLATED_PATH', `Keep ${name} directly inside the existing phase-c-isolated-discovery directory.`);
  }
  if (existing) {
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile() || info.nlink !== 1) {
      throw new WorkerError('PHASE_C_ISOLATED_PATH', `Use a standalone existing copy of ${name}.`);
    }
  }
  return resolve(file);
}

function verifiedArtworkJournalPath(value: string | undefined) {
  const path = requiredText(value, 'Existing verified artwork upload journal');
  const info = isAbsolute(path) && lstatSync(path, { throwIfNoEntry: false });
  if (!info || !info.isFile() || info.nlink !== 1) {
    throw new WorkerError('PHASE_C_ISOLATED_PATH', 'Use the existing standalone artwork upload journal by absolute path.');
  }
  return realpathSync(path);
}

export function isolatedRegistrationPaths(queue: string, worker: string, env: NodeJS.ProcessEnv, liveArtworkReadOnly = false) {
  const discovery = isolatedFile(queue, env, 'the isolated Christmas Kittens discovery database');
  const registry = isolatedFile(worker, env, 'the isolated worker registry copy');
  const journalPath = env.TEES4_ARTWORK_UPLOAD_JOURNAL;
  const journal = liveArtworkReadOnly ? verifiedArtworkJournalPath(journalPath) :
    isolatedFile(journalPath, env, 'the isolated artwork handoff journal copy');
  if (basename(discovery) !== 'christmas-kittens-queue.sqlite' || new Set([discovery, registry, journal].map(path =>
    process.platform === 'win32' ? path.toLowerCase() : path)).size !== 3) {
    throw new WorkerError('PHASE_C_ISOLATED_PATH', 'Use the named isolated Christmas Kittens queue and distinct registry and artwork journal copies.');
  }
  return journal;
}

export function writeRegistrationPreview(path: string, env: NodeJS.ProcessEnv, plan: SupervisedMockupifyPlan) {
  const output = isolatedFile(path, env, 'the review plan JSON', false);
  if (!output.endsWith('.json')) throw new WorkerError('PHASE_C_ISOLATED_PATH', 'Use a new .json review plan path.');
  writeFileSync(output, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return output;
}
