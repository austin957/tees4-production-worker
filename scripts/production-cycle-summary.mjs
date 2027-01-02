// Read only local scheduler output. Never open the Worker, a database or a provider.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export function summarizeCycles(directory, from, until) {
  if (!Number.isFinite(from) || !Number.isFinite(until) || from >= until) throw Error('Invalid reporting interval');
  const outcomes = new Map(), targets = new Map(), stages = new Map();
  const report = { from, until, malformedFiles: 0, outcomes: {}, targetResults: {}, stages: {} };
  const count = (map, key) => map.set(key, (map.get(key) ?? 0) + 1);
  const inside = at => Number.isSafeInteger(at) && at >= from && at < until;
  const label = s => typeof s === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,95}$/.test(s) ? s : 'unknown';
  for (const file of readdirSync(directory)) {
    if (!/^cycle-[0-9a-f]{32}\.(stdout\.json|stderr\.log)$/i.test(file)) continue;
    const text = readFileSync(join(directory, file), 'utf8').replace(/^\uFEFF/, '');
    if (file.endsWith('.json')) {
      try {
        const result = JSON.parse(text);
        if (inside(result?.throughput?.observedAt)) count(outcomes, label(result.outcome));
      } catch { report.malformedFiles++; }
      continue;
    }
    for (const line of text.split(/\r?\n/)) {
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (!inside(event?.at)) continue;
      if (event.event === 'phase_c_target' && event.state !== 'started') count(targets, label(event.issue ?? event.state));
      if (event.state !== 'completed' || !event.stage || !Number.isFinite(event.elapsedMs) || event.elapsedMs < 0) continue;
      const stage = label(event.stage);
      if (!stages.has(stage)) stages.set(stage, []);
      stages.get(stage).push(event.elapsedMs);
    }
  }
  report.outcomes = Object.fromEntries(outcomes);
  report.targetResults = Object.fromEntries(targets);
  report.stages = Object.fromEntries([...stages].map(([stage, samples]) => {
    samples.sort((a, b) => a - b);
    const mid = Math.floor(samples.length / 2);
    return [stage, { count: samples.length, medianMs: (samples[mid] + samples[samples.length - 1 - mid]) / 2 }];
  }));
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , directory, from, until] = process.argv;
  console.log(JSON.stringify(summarizeCycles(directory, Date.parse(from), Date.parse(until)), null, 2));
}
