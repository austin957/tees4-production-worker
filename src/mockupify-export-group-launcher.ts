import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { openLiveMockupifyGroup } from './mockupify-export-group-live.js';
import { exportGroupDigest, exportGroupIdentity } from './mockupify-export-group-journal.js';
import { sha256 } from './mockupify-writer-model.js';
import type { SupervisedMockupifyPlan } from './mockupify-writer-model.js';
import { WorkerError } from './model.js';
import { assertCurrentMockupHandoff, assertProductionMockupPreview } from './production-mockupify-upload-policy.js';
import { assertProductionWindow, runInUnattendedWindow, unattendedCheckpointReserveMs } from './production-schedule.js';
import { Store } from './store.js';
import { withMasterInputCoordination } from './master-input-coordination.js';

type Options = Parameters<typeof openLiveMockupifyGroup>[0];

type LaunchManifest = {
  schemaVersion: 1;
  operation: 'register' | 'advance' | 'observe' | 'finish';
  database: string;
  artworkJournal: string;
  artworkPng: string;
  observation: string;
  admissionPolicy: string;
  colorMappings: string;
  placementEvidence: readonly { templateId: number; mockupSha256: string; reference: string }[];
  pilot: Options['pilot'];
  plans: SupervisedMockupifyPlan[];
  finishSku?: string;
};

function hold(code: string): never { throw new WorkerError(code, code); }

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
}

export async function runFencedGroup<T>(run: () => Promise<T>, call?: Parameters<typeof withMasterInputCoordination>[2]) {
  const result = await withMasterInputCoordination('worker', run, call);
  return result.acquired ? result.value :
    { status: 'MASTER_INPUT_BUSY', holder: result.holder, heldSince: result.heldSince };
}

export function parseGroupLaunchManifest(bytes: Buffer, expectedHash: string): LaunchManifest {
  if (!/^[a-f0-9]{64}$/iu.test(expectedHash) || sha256(bytes) !== expectedHash.toLowerCase()) {
    return hold('EXPORT_GROUP_LAUNCH_MANIFEST_CHANGED');
  }
  const value = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, '')) as LaunchManifest;
  if (value?.schemaVersion !== 1 || !['register', 'advance', 'observe', 'finish'].includes(value.operation) ||
      ![value.database, value.artworkJournal, value.artworkPng, value.observation, value.admissionPolicy, value.colorMappings]
        .every(path => typeof path === 'string' && isAbsolute(path)) ||
      !Array.isArray(value.plans) || value.plans.length !== 2 || !Array.isArray(value.pilot?.targets) ||
      value.pilot.targets.length !== 2 || !Array.isArray(value.pilot.reviewedSiblings) ||
      !value.pilot.approval?.by?.trim() || !value.pilot.approval?.evidence?.trim() ||
      value.pilot.enabled !== true || value.pilot.mode !== 'production' || !Number.isSafeInteger(value.pilot.expiresAt) ||
      !Array.isArray(value.placementEvidence) || value.placementEvidence.length !== 2 ||
      value.plans.some(plan => plan.mode !== 'production' ||
        value.pilot.targets.filter(target => target.productSku === plan.correlation.productSku &&
          target.templateId === plan.correlation.mockupifyTemplateId).length !== 1 ||
        value.placementEvidence.filter(record => record.templateId === plan.correlation.mockupifyTemplateId &&
          record.mockupSha256 === plan.artwork.preparedSha256 && !!record.reference?.trim()).length !== 1) ||
      new Set(value.plans.map(plan => plan.correlation.mockupifyTemplateId)).size !== 2 ||
      exportGroupDigest(value.plans) !== value.pilot.manifestDigest ||
      (value.operation === 'finish' && !value.pilot.targets.some(target => target.productSku === value.finishSku))) {
    return hold('EXPORT_GROUP_LAUNCH_MANIFEST_INVALID');
  }
  return value;
}

export async function runGroupLauncher(args: readonly string[], env: NodeJS.ProcessEnv) {
  if (env.TEES4_MOCKUPIFY_GROUP_EXECUTION_ENABLED !== 'true' ||
      env.TEES4_MASTER_INPUT_COMPLETION_WRITE_ENABLED !== 'true') return { status: 'EXPORT_GROUP_DISABLED' };
  const [path, expectedHash, parent] = args;
  const hostPid = Number(parent);
  const assertHostAuthority = () => {
    if (process.platform !== 'win32' || !Number.isSafeInteger(hostPid) || hostPid <= 0 || process.ppid !== hostPid) {
      hold('EXPORT_GROUP_LAUNCH_HOST');
    }
    process.kill(hostPid, 0);
  };
  assertHostAuthority();
  if (!path || !isAbsolute(path) || !expectedHash || args.length !== 3) return hold('EXPORT_GROUP_LAUNCH_MANIFEST_INVALID');
  const manifest = parseGroupLaunchManifest(readFileSync(path), expectedHash);
  assertProductionWindow(Date.now(), unattendedCheckpointReserveMs);
  return runInUnattendedWindow(Date.now, () => runFencedGroup(async () => {
    const store = new Store(manifest.database, { existing: true });
    try {
      // Never install or migrate tables in the launcher. Admission must already be current.
      store.openMockupifyExportGroups('production');
      const lock = store.productionPipeline.acquire();
      try {
        const png = readFileSync(manifest.artworkPng);
        const groupId = exportGroupIdentity(manifest.plans);
        const api = openLiveMockupifyGroup({ store, env, pipelineLock: lock, assertHostAuthority,
          shopId: manifest.plans[0]!.review.shop.id, pilot: manifest.pilot,
          readProviderObservation: async () => readJson(manifest.observation),
          readAdmissionPolicy: () => readJson(manifest.admissionPolicy), colorMappingsPath: manifest.colorMappings,
          async verifyArtwork(plan) {
            assertCurrentMockupHandoff(plan, manifest.artworkJournal);
            assertProductionMockupPreview(plan, png);
          },
        });
        const result = manifest.operation === 'register' ? await api.register(manifest.plans) :
          manifest.operation === 'advance' ? await api.advance(groupId, png) :
          manifest.operation === 'observe' ? await api.observe(groupId) :
          await api.finish(groupId, manifest.finishSku!);
        if ('journal' in result) {
          return { status: 'EXPORT_GROUP_CHECKPOINT', groupId, productSku: manifest.finishSku,
            shopifyGid: result.journal.shopifyProductGid, completed: result.journal.trackedCompletion?.completedAt !== undefined };
        }
        return { status: 'EXPORT_GROUP_CHECKPOINT', groupId, batchId: result.batchId, designId: result.designId,
          exportId: result.exportId, terminal: result.terminal };
      } finally {
        store.productionPipeline.release(lock);
      }
    } finally {
      store.close();
    }
  }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { console.log(JSON.stringify(await runGroupLauncher(process.argv.slice(2), process.env))); }
  catch (error) {
    console.error(error instanceof WorkerError && /^[A-Z0-9_]+$/u.test(error.code) ? error.code : 'EXPORT_GROUP_LAUNCH_FAILED');
    process.exitCode = 1;
  }
}
