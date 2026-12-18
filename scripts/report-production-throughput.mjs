// Read-only aggregation of Phase C cycle logs from the reviewed Worker build.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { protectedUntil } from '../dist/src/production-schedule.js';

const [directory, from, to] = process.argv.slice(2);
const start = Date.parse(from);
const end = Date.parse(to);
const offset = /(?:Z|[+-][0-9]{2}:[0-9]{2})$/u;
if (!directory || !offset.test(from ?? '') || !offset.test(to ?? '') ||
    !Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
  throw new Error('Usage: node scripts/report-production-throughput.mjs <log directory> <ISO start with offset> <ISO end with offset>');
}

let eligibleMs = 0;
const minute = 60_000;
for (let at = start; at < end;) {
  const next = Math.min(end, (Math.floor(at / minute) + 1) * minute);
  if (protectedUntil(at) === undefined) eligibleMs += next - at;
  at = next;
}

const completions = new Map();
const stages = {};
let cycles = 0;
let lockDeferrals = 0;
let unreadableReports = 0;
for (const name of readdirSync(directory)) {
  if (!/^cycle-[0-9a-f]+\.stdout\.json$/u.test(name)) continue;
  const body = readFileSync(join(directory, name), 'utf8').trim();
  if (!body) continue;
  let report;
  try {
    report = JSON.parse(body);
  } catch {
    unreadableReports++;
    continue;
  }
  const sample = report.throughput;
  if (!sample) continue;
  for (const receipt of sample.verifiedCompletions) {
    if (receipt.completedAt >= start && receipt.completedAt < end && protectedUntil(receipt.completedAt) === undefined) {
      completions.set(receipt.productGid, receipt);
    }
  }
  if (sample.observedAt < start || sample.observedAt >= end) continue;
  cycles++;
  lockDeferrals += sample.lockDeferrals;
  for (const step of sample.productiveSteps) {
    const stage = stages[step.operation] ??= { attempts: 0, acknowledged: 0, elapsedMs: 0 };
    stage.attempts++;
    stage.acknowledged += Number(step.acknowledged);
    stage.elapsedMs += step.elapsedMs;
  }
}
const eligibleHours = eligibleMs / 3_600_000;
console.log(JSON.stringify({
  from, to, eligibleHours, cycles, workbookLockDeferrals: lockDeferrals, stages,
  fullyVerifiedShopifyProducts: completions.size,
  verifiedProductsPerEligibleHour: cycles && eligibleHours ? completions.size / eligibleHours : null,
  unreadableReports,
}, null, 2));
