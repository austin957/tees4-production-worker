import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { parseGroupLaunchManifest, runGroupLauncher } from '../src/mockupify-export-group-launcher.js';
import { exportGroupDigest } from '../src/mockupify-export-group-journal.js';
import { sha256 } from '../src/mockupify-writer-model.js';
import type { SupervisedMockupifyPlan } from '../src/mockupify-writer-model.js';
import { authenticatedTrackedCompletionSheet, markTrackedMasterInput, pendingIntegrationHeaders,
  savePendingIntegration, verifyPendingIntegration } from '../src/pending-integrations.js';
import type { PendingIntegration } from '../src/pending-integrations.js';

test('group launcher is default-off and requires exact separately reviewed placement for each template', async () => {
  assert.deepEqual(await runGroupLauncher(['missing-file'], {}), { status: 'EXPORT_GROUP_DISABLED' });
  assert.deepEqual(await runGroupLauncher(['missing-file'], { TEES4_MOCKUPIFY_GROUP_EXECUTION_ENABLED: 'true' }),
    { status: 'EXPORT_GROUP_DISABLED' });
  const plans = [10681, 10683].map((templateId, index) => ({ mode: 'production',
    correlation: { mockupifyTemplateId: templateId, productSku: `fixture-${index}` },
    artwork: { preparedSha256: '9'.repeat(64) },
  })) as SupervisedMockupifyPlan[];
  const manifests = { schemaVersion: 1, operation: 'finish', database: resolve('fixture.sqlite'),
    artworkJournal: resolve('fixture-artwork.sqlite'), artworkPng: resolve('fixture.png'), observation: resolve('fixture-observation.json'),
    admissionPolicy: resolve('fixture-policy.json'), colorMappings: resolve('fixture-colors.json'), plans,
    placementEvidence: plans.map(plan => ({ templateId: plan.correlation.mockupifyTemplateId,
      mockupSha256: plan.artwork.preparedSha256, reference: 'Reviewed synthetic placement' })),
    pilot: { enabled: true, mode: 'production', expiresAt: Date.now() + 60000, manifestDigest: exportGroupDigest(plans),
      approval: { by: 'Fixture owner', evidence: 'Fixture approval' }, reviewedSiblings: [],
      targets: plans.map(plan => ({ productSku: plan.correlation.productSku, templateId: plan.correlation.mockupifyTemplateId })) },
    finishSku: plans[0]!.correlation.productSku,
  };
  const raw = (value: unknown) => Buffer.from(JSON.stringify(value));
  const parse = (value: unknown) => parseGroupLaunchManifest(raw(value), sha256(raw(value)));
  assert.equal(parse(manifests).finishSku, 'fixture-0');
  assert.throws(() => parseGroupLaunchManifest(raw(manifests), '1'.repeat(64)), { code: 'EXPORT_GROUP_LAUNCH_MANIFEST_CHANGED' });
  assert.throws(() => parse({ ...manifests, placementEvidence: [manifests.placementEvidence[0]] }),
    { code: 'EXPORT_GROUP_LAUNCH_MANIFEST_INVALID' });
  assert.throws(() => parse({ ...manifests, finishSku: 'outside-pilot' }), { code: 'EXPORT_GROUP_LAUNCH_MANIFEST_INVALID' });
});

test('Sheets request adapter independently appends, reads back and completes two synthetic garments', async () => {
  const headers = ['Product SKU', 'Tees-4 Completed', 'Artwork SKU', 'TeeInBlue Completed?'];
  const source = [['fixture-sweatshirt', '', 'fixture-art', 'Pending'], ['fixture-sleeve', '', 'fixture-art', 'Pending']];
  const backlog = [[...pendingIntegrationHeaders] as string[]];
  const writes: string[] = [];
  const metadataIds = new Set<number>();
  let authentications = 0;
  let loseSecondAcknowledgement = true;
  const auth = { async getClient() {
    authentications++;
    return { async request(options: { url: string; method: string; retry: boolean; data?: Record<string, unknown> }) {
      const url = new URL(options.url);
      assert.equal(url.origin, 'https://sheets.googleapis.com');
      assert.equal(options.retry, false);
      const path = decodeURIComponent(url.pathname);
      if (options.method === 'GET') {
        if (url.searchParams.has('fields')) return { data: { sheets: [{ properties: { sheetId: 431, title: 'Pending Integrations' } }] } };
        if (path.endsWith("'Pending Integrations'!A:R")) return { data: { values: structuredClone(backlog) } };
        if (path.endsWith("'Master Input'!1:1")) return { data: { values: [headers] } };
        const row = Number(/!(12|13):\d+$/.exec(path)?.[1]);
        assert.ok(url.searchParams.get('valueRenderOption'));
        return { data: { values: [structuredClone(source[row - 12])] } };
      }
      assert.equal(options.method, 'POST');
      if (path.endsWith('/values:batchUpdate')) {
        assert.equal(options.data?.valueInputOption, 'RAW');
        for (const write of options.data!.data as { range: string; values: string[][] }[]) {
          const row = Number(/!B(12|13)$/.exec(write.range)?.[1]);
          assert.equal(write.values[0]![0], 'Yes');
          source[row - 12]![1] = 'Yes';
          writes.push(write.range);
        }
        return { data: {} };
      }
      const requests = options.data?.requests as [{ createDeveloperMetadata: { developerMetadata: { metadataId: number } } },
        { appendCells: { sheetId: number; rows: { values: { userEnteredValue: { stringValue: string } }[] }[] } }];
      const id = requests[0].createDeveloperMetadata.developerMetadata.metadataId;
      assert.ok(!metadataIds.has(id));
      metadataIds.add(id);
      assert.equal(requests[1].appendCells.sheetId, 431);
      backlog.push(requests[1].appendCells.rows[0]!.values.map(cell => cell.userEnteredValue.stringValue));
      if (backlog.length === 3 && loseSecondAcknowledgement) {
        loseSecondAcknowledgement = false;
        throw new Error('synthetic disconnect after append');
      }
      return { data: {} };
    } };
  } };
  const sheet = authenticatedTrackedCompletionSheet(auth as unknown as Parameters<typeof authenticatedTrackedCompletionSheet>[0]);
  const fixtures: PendingIntegration[] = source.map(([productSku], index) => ({
    artworkSku: 'fixture-art', productSku: productSku!, title: 'Synthetic design', designer: 'Fixture artist',
    sourceRow: 12 + index, shopDomain: 'fixture.myshopify.com', productGid: `gid://shopify/Product/${21 + index}`,
    correlationId: `fixture-correlation-${index}`, completedAt: 2000, synchronizedAt: 2000,
  }));
  for (const record of fixtures) {
    await savePendingIntegration(record, sheet, () => {});
    await verifyPendingIntegration(record, sheet);
    await markTrackedMasterInput(record, sheet, () => {});
    if (record.sourceRow === 12) assert.equal(source[1]![1], '');
  }
  assert.ok(authentications > 10);
  assert.deepEqual(writes, ["'Master Input'!B12", "'Master Input'!B13"]);
  assert.deepEqual(source.map(row => row.slice(1)), [['Yes', 'fixture-art', 'Pending'], ['Yes', 'fixture-art', 'Pending']]);
  assert.deepEqual(backlog.slice(1).map(row => [row[1], row[5], row[9], row[10]]), [
    ['fixture-sweatshirt', 'gid://shopify/Product/21', 'Pending', 'Pending'],
    ['fixture-sleeve', 'gid://shopify/Product/22', 'Pending', 'Pending'],
  ]);
});
