import assert from 'node:assert/strict';
import test from 'node:test';
import { assertExportWindow, assertProductionWindow, assertSkuWindow, guardUnattendedRequest, hasExportVerificationTime,
  protectedUntil, requireExclusiveProductWrite, runProductCycle, runInUnattendedWindow, sameProductionWindow,
  skuWriteDeferredUntil, unattendedDeferredUntil } from '../src/production-schedule.js';

test('scheduled Worker can start, checkpoint and verify SKU operations across former Central cutoffs', async () => {
  for (const date of ['2026-07-01T21:15:00Z','2026-12-31T02:55:00Z','2026-12-31T03:59:59Z']) {
    const now = Date.parse(date);
    assert.ok(protectedUntil(now));
    await runProductCycle(() => runInUnattendedWindow(() => now, async () => {
      await Promise.resolve();
      guardUnattendedRequest();
      assert.equal(unattendedDeferredUntil(now), undefined);
      assert.equal(skuWriteDeferredUntil(now), undefined);
      assert.equal(sameProductionWindow(now - 3600000, now + 3600000), true);
      assertProductionWindow(now, 120000);
      assertSkuWindow(now);
      assertExportWindow(now, 60);
      assert.throws(() => assertExportWindow(now, 59));
      assert.throws(() => assertExportWindow(now, undefined));
      assert.equal(hasExportVerificationTime(now, now - 1, now + 3600000, 60), false);
      assert.throws(() => assertProductionWindow(NaN, 1));
      assert.equal(sameProductionWindow(now, now-1), false);
    }));
    assert.ok(protectedUntil(now), 'no change to separate Artwork scheduling');
  }
});

test('adjust exposure is excluded at any hour until ownership is established', () => {
  for (const time of ['2026-12-30T14:00:00Z','2026-12-31T03:00:00Z']) {
    const now = Date.parse(time);
    runProductCycle(() => {
      for (const op of ['start_export','adjust'] as const) {
        assert.throws(() => requireExclusiveProductWrite(now, op, false), {code:'HEXTOM_PRODUCT_CONFLICT'});
        requireExclusiveProductWrite(now, op, true);
      }
      assertSkuWindow(now);
    });
  }
});
