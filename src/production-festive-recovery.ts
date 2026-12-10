import { integer, object, onlyKeys, requiredText } from './config.js';
import { databaseIdentity } from './mockupify-durability.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal, SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import type { AdmissionPolicy } from './production-admission-policy.js';
import { WorkerError } from './model.js';
import { verifyRecoveryHextomPause } from './shopify-sku-hextom.js';

export const festiveRecoverySku = '7447331645-320';
const scope = 'festive_replacement_pilot';
const shopId = 'gid://shopify/Shop/76973965603';
const evidencePrefix = `${scope}:`;

function hold(code: string, message: string): never { throw new WorkerError(code, message); }

export function festiveRecoveryDatabase(path: string) {
  const identity = databaseIdentity(path);
  if (!identity) hold('FESTIVE_RECOVERY_DATABASE', 'The existing isolated SQLite file must have a verifiable file identity.');
  return mockupifyDigest(identity);
}

export function parseFestiveRecovery(value: unknown, policy: AdmissionPolicy, database: string, now: number) {
  const row = object(value, 'Owner’s one-time Festive recovery approval');
  onlyKeys(row, ['schemaVersion', 'scope', 'productSku', 'planDigest', 'database', 'approvedBy', 'evidence', 'approvedAt', 'expiresAt'],
    'Owner’s one-time Festive recovery approval');
  const approvedAt = integer(row.approvedAt, 'Approval time', policy.approvedAt, now);
  const expiresAt = integer(row.expiresAt, 'Approval expiry', now + 1, policy.expiresAt);
  const planDigest = requiredText(row.planDigest, 'Reviewed Festive plan digest');
  const approvedBy = requiredText(row.approvedBy, 'Approving owner');
  if (row.schemaVersion !== 1 || row.scope !== scope || row.productSku !== festiveRecoverySku || row.database !== database ||
      !/^[a-f0-9]{64}$/u.test(planDigest) || approvedBy !== policy.owner || policy.shopId !== shopId ||
      policy.shopDomain !== '64c645.myshopify.com' || policy.continuous || policy.maxProducts !== 1 || policy.templates.length !== 1 ||
      policy.templates[0]?.id !== 10681 || policy.templates[0].garment !== 'Adult Sweatshirt' || policy.templates[0].price !== '33.99') {
    hold('FESTIVE_RECOVERY_AUTHORIZATION', 'Require exact owner approval for the current Festive plan, shop, price and existing isolated SQLite file.');
  }
  return { schemaVersion: 1, scope, productSku: festiveRecoverySku, planDigest, database, approvedBy,
    evidence: requiredText(row.evidence, 'One-time owner authorization reference'), approvedAt, expiresAt };
}

export type FestiveRecovery = ReturnType<typeof parseFestiveRecovery>;
export const festiveRegistrationEvidence = (approval: FestiveRecovery) => evidencePrefix + JSON.stringify(approval);

type JournalRecord = { journal: MockupifyJournal; history: unknown[] };
export function festiveRecoveryReceipt(record: JournalRecord) {
  const approvals = record.history.flatMap(value => {
    if (!value || typeof value !== 'object') return [];
    const event = value as Record<string, unknown>;
    return event.event === 'production_local_registration_approved' && typeof event.evidence === 'string' &&
      event.evidence.startsWith(evidencePrefix) ? [{ evidence: event.evidence, at: event.at, planDigest: event.planDigest }] : [];
  });
  if (!approvals.length) return undefined;
  const [receipt] = approvals;
  const { journal } = record;
  const digest = journal.registrationState === 'finalized' ? journal.phaseCOperationReview?.registeredPlanDigest : mockupifyDigest(journal.plan);
  if (approvals.length !== 1 || typeof receipt!.at !== 'number' || !Number.isSafeInteger(receipt!.at) ||
      typeof receipt!.planDigest !== 'string' || receipt!.planDigest !== digest) {
    hold('FESTIVE_RECOVERY_REPLAY', 'The recovery registration lacks its exact original durable approval.');
  }
  return { ...receipt!, at: receipt!.at, planDigest: receipt!.planDigest };
}

export function assertFestiveRecovery(approval: FestiveRecovery, plan: SupervisedMockupifyPlan, record?: JournalRecord) {
  if (plan.correlation.productSku !== festiveRecoverySku || plan.source.productSku !== festiveRecoverySku ||
      plan.source.artworkSku !== '7447331645' || plan.source.sourceRow !== 245 || plan.source.garment !== 'Adult Sweatshirt' ||
      plan.correlation.mockupifyTemplateId !== 10681 || plan.review.shop.id !== shopId ||
      plan.review.product.variants?.length !== 18 || plan.review.product.variants.some(variant => variant.price !== '33.99') ||
      !plan.artwork.originalRef.startsWith('drive:11QE5HiFd_Jtw_01gpO-BF6sP7jpf_OeM@revision:')) {
    hold('FESTIVE_RECOVERY_PLAN', 'Require the exact approved Festive source, artwork, template, retail and 18 variants.');
  }
  if (record) {
    const receipt = festiveRecoveryReceipt(record);
    if (!receipt || receipt.evidence !== festiveRegistrationEvidence(approval) || receipt.planDigest !== approval.planDigest ||
        receipt.at < approval.approvedAt || receipt.at >= approval.expiresAt || mockupifyDigest(plan) !== mockupifyDigest(record.journal.plan)) {
      hold('FESTIVE_RECOVERY_REPLAY', 'Resume only the existing Festive journal with its original consumed approval.');
    }
    return receipt;
  }
  if (mockupifyDigest(plan) !== approval.planDigest) hold('FESTIVE_RECOVERY_PLAN', 'The independent Festive preview changed. Obtain approval for the current digest.');
  return undefined;
}

export function assertFestiveRecoveryHold(raw: unknown, clock: () => number, heldBy: number) {
  const { heldSince, ...observation } = object(raw, 'Current independent Hextom shop hold');
  if (typeof heldSince !== 'number' || !Number.isSafeInteger(heldSince) || heldSince <= 0 || heldSince > heldBy ||
      typeof observation.verifiedAt !== 'number' || observation.verifiedAt < heldSince || 'productId' in observation) {
    hold('SKU_EXECUTION_HEXTOM_HOLD', 'Verify the continuous shop-wide Hextom hold and empty work queues since Festive registration.');
  }
  verifyRecoveryHextomPause(() => ({ ...observation, productId: festiveRecoverySku }), { shopId, productId: festiveRecoverySku }, clock);
}
