import { createHash } from 'node:crypto';
import { object, onlyKeys, requiredText } from './config.js';
import { WorkerError } from './model.js';

// SHA-256 of each once-decoded HTML action from three complete December 27–29 receipts.
// Keep mailbox content private. Never use a plain-text email rendering as the fragment.
const fragments = new Map([
  ['202', { spacing: 'default', digest: '40ad8a545216dbcea00b739d885a8e557ecda8f99365d9885f91bfbe791fc76f' }],
  ['213', { spacing: 'none', digest: '4f139233282f115c315104526ea5ea19544d5190a82b8a0e78db55754d96c889' }],
  ['235', { spacing: 'default', digest: '65d98a086b16fbdf18cd0761757e2b0c785a485044cf603d3f177e1ed1cbe491' }],
  ['320', { spacing: 'none', digest: 'b465c7c9e62ca0cdcad4e49fc23a74dd4b3115d58122ac3c9196b4db59cc5276' }],
  ['202ls', { spacing: 'default', digest: '6f2fcff02605a557018dc81aff3f1ec70a10ab6ee303621b671d6feac050a925' }],
  ['S105', { spacing: 'none', digest: 'f7c8a2b88e925884e34656683509e47ff5d6d2a3490b6d8c5df94e21d1bd6fd7' }],
  ['320Y', { spacing: 'none', digest: 'a0678babdf27115515a9dc414344127e2db2a89886d4056268c4c2e4baf53bdf' }],
]);

function hash(text: string) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function compareDescription(base: string, current: string, html: string, separator: '' | ' ') {
  if (!base.trim() || !html.trim() || !base.isWellFormed() || !html.isWellFormed() || base.includes(html)) {
    throw new WorkerError('DESCRIPTION_SOURCE_CONFLICT', 'Missing or overlapping description evidence.');
  }
  const expected = base + separator + html;
  if (current !== base && current !== expected) {
    throw new WorkerError('DESCRIPTION_READBACK_CONFLICT', 'Unexpected Shopify content or duplicate append.');
  }
  return { state: current === expected ? 'matched' : 'append', expected, expectedSha256: hash(expected) };
}

export function descriptionShadow(input: unknown, garment: string, shopId: string, productId: string) {
  const evidence = object(input, 'Description evidence');
  onlyKeys(evidence, ['source', 'currentHtml', 'fragment', 'verifiedPriorHtml'], 'Description evidence');
  const source = object(evidence.source, 'Mockupify source receipt');
  onlyKeys(source, ['shopId', 'productId', 'garment', 'designId', 'baseHtml', 'baseSha256'], 'Mockupify source receipt');
  const fragment = object(evidence.fragment, 'Hextom receipt');
  onlyKeys(fragment, ['html', 'spacing'], 'Hextom receipt');
  const policy = fragments.get(garment);
  const designId = requiredText(source.designId, 'Mockupify design ID');
  const base = source.baseHtml;
  const html = fragment.html;
  const current = evidence.currentHtml;
  if (source.shopId !== shopId || source.productId !== productId || source.garment !== garment ||
      typeof base !== 'string' || !base.trim() || !base.isWellFormed() || hash(base) !== source.baseSha256 ||
      typeof current !== 'string' || !current.isWellFormed() || !policy || typeof html !== 'string' ||
      hash(html) !== policy.digest || fragment.spacing !== policy.spacing || base.includes(html)) {
    throw new WorkerError('DESCRIPTION_EVIDENCE', 'Verify the matching design, base and garment receipt.');
  }
  const provenance = { designId, baseSha256: hash(base), fragmentSha256: policy.digest,
    fragmentPolicy: 'hextom-2026-12-29', currentSha256: hash(current) };
  // Shopify text-ended readbacks consistently have one ASCII space.
  // Markup or trailing whitespace still requires an exact prior composition.
  const prior = evidence.verifiedPriorHtml;
  if (prior !== undefined && prior !== base + html &&
      !(policy.spacing === 'default' && prior === base + ' ' + html)) {
    throw new WorkerError('DESCRIPTION_JOIN_CONFLICT', 'Prior readback differs from the bound design and garment.');
  }
  const textJoin = policy.spacing === 'default' && !/[<>]/.test(base) && !/\s$/.test(base);
  if (policy.spacing === 'default' && current === base && prior === undefined && !textJoin) {
    return { ...provenance, state: 'SPACING_UNVERIFIED' };
  }
  const useSpace = prior === undefined && current === base ? textJoin : (prior ?? current) === base + ' ' + html;
  const separator = policy.spacing === 'default' && useSpace ? ' ' : '';
  const { state, expectedSha256 } = compareDescription(base, current, html, separator);
  return { ...provenance, state, expectedSha256 };
}

export function verifiedFragment(garment: string, input: unknown, base: string) {
  const policy = fragments.get(garment);
  const fragment = object(input, 'Approved garment fragment');
  if (!policy || typeof fragment.html !== 'string' || hash(fragment.html) !== policy.digest ||
      fragment.spacing !== policy.spacing || !base.trim() || base.includes(fragment.html) ||
      (policy.spacing === 'default' && (/[<>]/.test(base) || /\s$/.test(base)))) {
    throw new WorkerError('MAINTENANCE_POLICY_HOLD', 'Verify original description, fragment and spacing.');
  }
  const separator: '' | ' ' = policy.spacing === 'none' ? '' : ' ';
  return { fragment: fragment.html, separator };
}
