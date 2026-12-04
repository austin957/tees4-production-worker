import assert from 'node:assert/strict';
import test from 'node:test';
import { completeMasterInputRow, assertBuildCompletion, finalShopifyCompletionEvidence } from '../src/master-input-completion.js';
import { incomingArtworkFolder } from '../src/incoming-artwork.js';

const proof = {
  sourceRow: 15,
  productSku: '9412568726-202',
  artworkSku: '9412568726',
  shopifyProductGid: 'gid://shopify/Product/123456',
  verificationReference: 'verified-shopify-snapshot-fixture',
  verifiedVariants: 156,
  unpublished: true as const,
};

test('incoming artwork is separate from existing legacy source and points to the confirmed shared drive', () => {
  assert.equal(incomingArtworkFolder.id, '1Dy_xUy5Q5Q9RZnqJyf2hCdG02bcXv8j_');
  assert.equal(incomingArtworkFolder.driveId, '0ANRupME4E-UlUk9PVA');
});

test('completes only the exact empty physical row and confirms the write', async () => {
  const writes: Array<[string, string]> = [];
  let complete = false;
  const result = await completeMasterInputRow(proof, {
    async get(range) {
      assert.equal(range, "'Master Input'!H15:K15");
      return [[proof.productSku, complete ? 'Yes' : '', '', proof.artworkSku]];
    },
    async put(range, value) {
      writes.push([range, value]);
      complete = true;
    },
  });
  assert.equal(result, 'marked_complete');
  assert.deepEqual(writes, [["'Master Input'!I15", 'Yes']]);
});

test('idempotent completion never rewrites an already completed row', async () => {
  const result = await completeMasterInputRow(proof, {
    async get() { return [[proof.productSku, 'Yes', '', proof.artworkSku]]; },
    async put() { throw new Error('must not write'); },
  });
  assert.equal(result, 'already_complete');
});

test('rejects missing verified Shopify proof, changed row and nonblank completion', async () => {
  assert.throws(() => assertBuildCompletion({ ...proof, verifiedVariants: 0 }), {
    code: 'MASTER_INPUT_COMPLETION_NOT_VERIFIED',
  });
  const rows = [
    ['another-sku', '', '', proof.artworkSku],
    [proof.productSku, '', '', 'other-artwork'],
  ];
  for (const row of rows) {
    await assert.rejects(completeMasterInputRow(proof, {
      async get() { return [row]; },
      async put() { throw new Error('must not write'); },
    }), { code: 'MASTER_INPUT_COMPLETION_ROW_CHANGED' });
  }
  await assert.rejects(completeMasterInputRow(proof, {
    async get() { return [[proof.productSku, 'Pending', '', proof.artworkSku]]; },
    async put() { throw new Error('must not write'); },
  }), { code: 'MASTER_INPUT_COMPLETION_CONFLICT' });
});

test('requires exact post-write readback', async () => {
  let writes = 0;
  await assert.rejects(completeMasterInputRow(proof, {
    async get() { return [[proof.productSku, '', '', proof.artworkSku]]; },
    async put() { writes++; },
  }), { code: 'MASTER_INPUT_COMPLETION_WRITE_UNVERIFIED' });
  assert.equal(writes, 1);
});

test('final Shopify completion rejects pre-SKU handoff and any incomplete variant', () => {
  const product = {
    id: proof.shopifyProductGid, status: 'ACTIVE', publishedAt: null,
    hasSalesChannelPublication: false,
    variants: [
      { id: 'gid://shopify/ProductVariant/1', sku: proof.productSku },
      { id: 'gid://shopify/ProductVariant/2', sku: 'mockupify-initial-sku' },
    ],
  } as Parameters<typeof finalShopifyCompletionEvidence>[1];
  const source = {
    sourceRow: proof.sourceRow, productSku: proof.productSku, artworkSku: proof.artworkSku,
    verificationReference: proof.verificationReference,
  };
  assert.throws(() => finalShopifyCompletionEvidence(source, product), {
    code: 'MASTER_INPUT_COMPLETION_SKU_NOT_VERIFIED',
  });
  assert.throws(() => finalShopifyCompletionEvidence(source, {
    ...product, variants: product.variants.map(variant => ({ ...variant, sku: proof.productSku })),
    hasSalesChannelPublication: true,
  }), { code: 'MASTER_INPUT_COMPLETION_SKU_NOT_VERIFIED' });
  assert.equal(finalShopifyCompletionEvidence(source, {
    ...product, variants: product.variants.map(variant => ({ ...variant, sku: proof.productSku })),
  }).verifiedVariants, 2);
});
