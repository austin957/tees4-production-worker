import { reserved6240 } from './quarantine-6240.mjs';
import { mockupifyDigest } from './mockupify-writer-model.js';
import type { MockupifyJournal } from './mockupify-writer-model.js';
import type { parseExportDetail } from './mockupify-readonly.js';

type Detail = ReturnType<typeof parseExportDetail>;
const retained = new Map<number, { snapshot: string; journal?: string }>([
  [20280, { snapshot: '3ea73c0887202cc2e260424a3dc6b0accb184428dd21b582a4c884a24a4032c0' }],
  [20283, { snapshot: '9b44176f3e72cc4c0c3d51bc926cc3d0c02bb98f286d8050bb81d92c1bff1d2e' }],
  [20284, { snapshot: 'fc96db78e817230fc052de0f6d5ba850d7c4fb9eb28295ccf904ff6c88d5aaf2' }],
  [20285, { snapshot: '0df00f00b31b1856b8b052369421ec4bb3af3ce732ecc875367a304bdf1e9bba' }],
  // Dec 25: independently verified export, SKU and both sheet receipts.
  [20290, { snapshot: '74aefda7a1641ed5bf5648c4fb7b39f7a5155e6b0d630a33c5311088242d17fd',
    journal: '91c217889674b31ad4d67ed9af5d53a62cd1c639e2f7bf0a42b2ebea620aaa90' }],
  [20291, { snapshot: '22519107d42bcf4e9ce4bfe5cec3e68ea5d6011866336616647f34953db56816',
    journal: 'd88312dd9a3e7abb038955f28723a90a6339507eeba4435ca0537d462618a2b9' }],
  [20292, { snapshot: '9ed79f96a8931a21bec032003415f488fc8c687bed46704184ba18b61bee9799',
    journal: '051cd5ffe8370e1db98a49a943e28f97880415615ada74831405ea9b4325c421' }],
  [20293, { snapshot: '210d335617b3b0c4ca582ad18b5894cfb4c2361eb4003e172232400bb0c7a787',
    journal: 'b8da16e8d20fdf987799638e4704b4162e6dda58cd97e996e062c648e7800a1b' }],
  [20294, { snapshot: 'c66e150c69b3cdff8ca15e1f2abe773df2d2d1fb796db33ba28a089f820c3342',
    journal: '475816fe1dd6562736f51d5e59796d4babe726d957a58294df047ae3570b7cf2' }],
  [20295, { snapshot: '6c4db202ab98fcdc52e5f1eec1777787722b87bd28c64030e3a31415849213ea',
    journal: '74b73e534b7a75656251ed32908e9d231acd8c2364fcdba5c75f598dcab2df11' }],
  [20298, { snapshot: 'd31592e919f732c7fef5bb16760e2f8e409eaf82bc1d0224e4e4af01305359a5',
    journal: '7130dba277aef79308a55ac4ae6dba3b69aa4d214fff3e0eab93318895cf95de' }],
  [20299, { snapshot: '1addf37999fc8853540c4d7fe1ae3a1957e09dc35019df48d6bf6624307955d7',
    journal: 'f80653b351b67a1dc25e20a786266456cf3ca544d058e77bbef5a048b4c9e858' }],
  [20300, { snapshot: 'ab6403796a6cd709c98679b20601a69bdcbf75e2b365f7eabafaacbe8f9f5013',
    journal: '2b153eb467dc3ec51595b7c19fdbaaeb2b221cbb79ed47a9e7dd4f1c834a8591' }],
]);

// Only for completed duplicate checks. Never supply this to binding or write paths.
export function completedArchive(j: MockupifyJournal, id: number): Detail | undefined {
  const pin = retained.get(id);
  if (!pin || reserved6240(j) || j.exportId !== id) return;
  const cleanup = (j as MockupifyJournal & { exportCleanup?: {
    state: string; exportId: number; batchId: number; digest: string;
    snapshot?: { detail: Detail; productId: string; correlationId: string; verificationDigest: string };
  } }).exportCleanup;
  const s = cleanup?.snapshot;
  if (cleanup?.state === 'confirmed' && s && j.trackedCompletion?.completedAt &&
      cleanup.exportId === id && j.exportId === id && cleanup.batchId === j.batchId &&
      s.detail?.id === id && s.detail.batch?.id === j.batchId && s.productId === j.shopifyProductGid &&
      s.correlationId === j.plan.correlation.correlationId && s.verificationDigest === j.trackedCompletion.verificationDigest &&
      pin.snapshot === cleanup.digest && mockupifyDigest(s) === cleanup.digest &&
      (!pin.journal || mockupifyDigest(j) === pin.journal)) return s.detail;
}
