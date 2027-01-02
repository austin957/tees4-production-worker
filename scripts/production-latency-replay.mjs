// Read-only model. Run after npm run build. No provider clients or database.
import { runScheduledPasses } from '../dist/src/production-mockupify-authorized-cycle.js';
// Export, admission tail, full admission, batch, upload, dispatch, finish,
// claim to first observed finished read, actual admission to receipts (ms).
const traces = [
  [20268,29902,135490,48401,60813,254013,23177,651882,7988951],
  [20269,32246,133649,43433,53153,252054,20557,653778,3494379],
  [20270,25755,116340,39600,49379,263022,20305,643896,3506475],
  [20280,52920,245150,91488,119685,318942,31455,601080,3414123],
  [20283,34036,158542,50874,64603,276676,26590,632532,9778574],
  [20284,32384,148872,46159,54772,270391,28617,641728,3487515],
  [20285,37535,187324,61519,87305,296226,27181,583430,20554469],
  [20290,27015,125356,40573,50815,267848,24940,639203,3446620],
  [20291,30120,147318,43683,53331,263105,24331,642789,3308144],
];
function median(values) {
  const s = values.toSorted((a,b) => a-b);
  return (s[Math.floor((s.length-1)/2)] + s[Math.floor(s.length/2)]) / 2;
}
const clean = traces.filter(([id]) => ![20280,20283,20285].includes(id));
console.log({ historicalMedianMs: median(traces.map(t=>t[8])), subsetMedianMs: median(clean.map(t=>t[8])) });
for (const readiness of [60000,180000,'firstObserved']) {
  const times = [];
  for (const [exportId,tail,admit,batch,upload,dispatch,finish,observed] of clean) {
    const start = Date.UTC(2026,11,23,14);
    const admitted = start+admit-tail;
    const sent = start+admit+batch+upload+dispatch;
    if (sent-start >= 600000) throw Error('Outside creation budget');
    const ready = sent+(readiness === 'firstObserved' ? observed : readiness);
    const scope = { exportId, sku:'fixture', correlationId:'fixture', policyDigest:'fixture', journalDigest:'fixture' };
    let now = start, done = false;
    for (let tick = 0; !done && tick < 3; tick++) {
      now = Math.max(now, start+tick*900000);
      await runScheduledPasses(async (_,arm) => {
        if (now === start) now = sent;
        else if (now >= ready) { now += finish; done = true; return; }
        else now += 1000;
        arm(scope);
      }, () => now, async ms => { now += ms; }, () => {});
    }
    if (!done) throw Error('Incomplete simulation');
    times.push(now-admitted);
  }
  console.log({ readiness, simulatedMedianMs: median(times), maxMs: Math.max(...times) });
}
