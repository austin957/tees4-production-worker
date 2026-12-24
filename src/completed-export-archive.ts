import { mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal } from './mockupify-writer-model.js';
import type { parseExportDetail } from './mockupify-readonly.js';

type Detail = ReturnType<typeof parseExportDetail>;
const retained = new Map([
  [20280, '3ea73c0887202cc2e260424a3dc6b0accb184428dd21b582a4c884a24a4032c0'],
  [20283, '9b44176f3e72cc4c0c3d51bc926cc3d0c02bb98f286d8050bb81d92c1bff1d2e'],
  [20284, 'fc96db78e817230fc052de0f6d5ba850d7c4fb9eb28295ccf904ff6c88d5aaf2'],
  [20285, '0df00f00b31b1856b8b052369421ec4bb3af3ce732ecc875367a304bdf1e9bba'],
]);

// Only for completed duplicate checks. Never supply this to binding or write paths.
export function completedArchive(j: MockupifyJournal, id: number): Detail | undefined {
  const cleanup = (j as MockupifyJournal & { exportCleanup?: {
    state: string; exportId: number; batchId: number; digest: string;
    snapshot?: { detail: Detail; productId: string; correlationId: string; verificationDigest: string };
  } }).exportCleanup;
  const s = cleanup?.snapshot;
  if (cleanup?.state === 'confirmed' && s && j.trackedCompletion?.completedAt &&
      cleanup.exportId === id && j.exportId === id && cleanup.batchId === j.batchId &&
      s.detail?.id === id && s.detail.batch?.id === j.batchId && s.productId === j.shopifyProductGid &&
      s.correlationId === j.plan.correlation.correlationId && s.verificationDigest === j.trackedCompletion.verificationDigest &&
      retained.get(id) === cleanup.digest && mockupifyDigest(s) === cleanup.digest) return s.detail;
}
