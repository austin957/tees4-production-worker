import type { ApprovedArtworkLink } from './production-artwork-config.js';
import { mockupifyDigest } from './mockupify-writer-model.js';

export const kittensStandingVersion = {
  fileId: '1uTqqD3gvY24__DnCDQyRXSo63QVczXl4',
  filename: '2.png',
  revisionId: '0Bxp2bQCH2I1McmhVNGFaUWlZSlFWYVk5aGpPRnVXcWhTbVZrPQ',
  sha256: '29fe79a6b6843659876a3df7842716d38c59b04868712a7bd05d5607f39b3a71',
  fromVersion: '4',
  toVersion: '6',
  artworkSkus: ['2874528761', '7216454957'],
  designer: 'test test',
} as const;

export type StandingSourceRecord = { authorization: string; pin: ApprovedArtworkLink; approvedAt: number };

export type StandingVersionEvidence = {
  folderId: string;
  driveId: string | null;
  fileId: string;
  filename: string;
  revisionId: string;
  sha256: string;
  fromVersion: string;
  toVersion: string;
  designer: string;
  width: number;
  height: number;
  sheetDigest: string;
  originals: StandingSourceRecord[];
};

export type StandingVersionTransition = StandingVersionEvidence & {
  reviewDigest: string; approvedAt: number; approvedBy: string; reason: string;
};

export function standingVersionFingerprint(fileId: string, version: string, revisionId: string, sha256: string) {
  return mockupifyDigest([fileId, version, revisionId, sha256]);
}

export function previousMatchingDriveVersion(previous: string, fileId: string, version: string, revisionId: string, sha256: string) {
  if (!/^[1-9][0-9]{0,18}$/u.test(version)) return undefined;
  const current = BigInt(version);
  // Legacy observations saved only the hash. Reconstruct a bounded number of
  // earlier hashes using the same file, revision and freshly verified PNG bytes.
  for (let candidate = current - 1n; candidate > 0n && current - candidate <= 128n; candidate--) {
    const prior = candidate.toString();
    if (standingVersionFingerprint(fileId, prior, revisionId, sha256) === previous) return prior;
  }
  return undefined;
}

export function isKittensStandingVersion(evidence: StandingVersionEvidence) {
  const scope = kittensStandingVersion;
  return evidence.fileId === scope.fileId && evidence.filename === scope.filename && evidence.revisionId === scope.revisionId &&
    evidence.sha256 === scope.sha256 && evidence.fromVersion === scope.fromVersion && evidence.toVersion === scope.toVersion &&
    !!evidence.folderId && !!evidence.driveId && /^[a-f0-9]{64}$/u.test(evidence.sheetDigest) &&
    evidence.designer === scope.designer && evidence.width === 4000 && evidence.height === 4000 &&
    evidence.originals.length === scope.artworkSkus.length && evidence.originals.every(({ pin, authorization, approvedAt }, index) =>
      /^[a-f0-9]{64}$/u.test(authorization) && authorization === evidence.originals[0]?.authorization &&
      Number.isSafeInteger(approvedAt) && approvedAt > 0 && pin.artworkSku === scope.artworkSkus[index] && pin.folderId === evidence.folderId && pin.slot === 'original' &&
      pin.fileId === scope.fileId && pin.revisionId === scope.revisionId && pin.version === scope.fromVersion && pin.sha256 === scope.sha256);
}
