import { isDeepStrictEqual } from 'node:util';
import { object, onlyKeys, requiredText } from './config.js';
import { electricianPilot } from './electrician-mockupify-pilot.js';
import { matchesInitialDescription } from './mockupify-description.js';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal } from './mockupify-writer-model.js';
import { exportVerificationMargin, hasExportVerificationTime } from './production-schedule.js';

export function reviewElectricianExportEvidence(value: unknown, journal: MockupifyJournal, requestDigest: string,
  expectedVariants: { color: string; size: string; price: string }[], now: number, margin?: number) {
  const packet = object(value, 'Electrician export evidence');
  onlyKeys(packet, ['requestDigest', 'shopId', 'templateId', 'mockupify', 'hextom'], 'Electrician export evidence');
  const provider = object(packet.mockupify, 'Mockupify evidence');
  const hextom = object(packet.hextom, 'Hextom evidence');
  onlyKeys(provider, ['reference', 'title', 'descriptionHtml', 'vendor', 'tags', 'status', 'optionNames', 'variants',
    'livePublications', 'scheduledOrStagedPublications', 'remainsUnpublishedUntilReview'], 'Mockupify evidence');
  onlyKeys(hextom, ['rulesReference', 'scheduleReference', 'queueReference', 'checkedAt', 'startsAt', 'endsAt',
    'minimumMinutes', 'eligibleForAutomation', 'queuedWorkAffectsPilot'], 'Hextom evidence');
  const sortVariants = (variants: unknown[]) => variants.map(mockupifyDigest).sort();
  const issues: string[] = [];
  if (packet.requestDigest !== requestDigest || packet.shopId !== journal.plan.review.shop.id || packet.templateId !== electricianPilot.templateId) {
    issues.push('EXPORT_EVIDENCE_SCOPE_MISMATCH');
  }
  requiredText(provider.reference, 'Mockupify account-specific evidence reference');
  if (provider.title !== electricianPilot.title || provider.vendor !== electricianPilot.vendor ||
      typeof provider.descriptionHtml !== 'string' ||
      !matchesInitialDescription(provider.descriptionHtml, journal.plan.review.design.description) ||
      !Array.isArray(provider.tags) || !provider.tags.every(tag => typeof tag === 'string') ||
      !isDeepStrictEqual([...provider.tags].sort(), [...journal.plan.review.product.tags].sort()) ||
      provider.tags.includes('adjust')) issues.push('EXPORT_INITIAL_METADATA_MISMATCH');
  if (!isDeepStrictEqual(provider.optionNames, ['Color', 'Size']) || expectedVariants.length !== 140 ||
      !Array.isArray(provider.variants) || !isDeepStrictEqual(sortVariants(provider.variants), sortVariants(expectedVariants))) {
    issues.push('EXPORT_VARIANTS_OR_RETAIL_PRICES_MISMATCH');
  }
  if (provider.status !== 'ACTIVE' || provider.livePublications !== 0 || provider.scheduledOrStagedPublications !== 0 ||
      provider.remainsUnpublishedUntilReview !== true) issues.push('EXPORT_PUBLICATION_EVIDENCE_MISMATCH');
  requiredText(hextom.rulesReference, 'Hextom rules evidence reference');
  requiredText(hextom.scheduleReference, 'Hextom schedule evidence reference');
  requiredText(hextom.queueReference, 'Hextom queued and running work evidence reference');
  if (hextom.eligibleForAutomation !== false || hextom.queuedWorkAffectsPilot !== false) issues.push('EXPORT_HEXTOM_ELIGIBILITY_UNSAFE');
  const { checkedAt, startsAt, endsAt, minimumMinutes } = hextom;
  if (typeof checkedAt !== 'number' || !Number.isSafeInteger(checkedAt) || checkedAt > now ||
      typeof startsAt !== 'number' || checkedAt < startsAt || typeof endsAt !== 'number' || typeof minimumMinutes !== 'number' ||
      !Number.isSafeInteger(minimumMinutes) || minimumMinutes < 1 ||
      !hasExportVerificationTime(now, startsAt, endsAt, exportVerificationMargin(margin, minimumMinutes))) {
    issues.push('EXPORT_HEXTOM_INTERVAL_UNVERIFIED');
  }
  return { packetDigest: mockupifyDigest(packet), matchesRequirements: issues.length === 0,
    independentlyVerified: false, issues };
}
