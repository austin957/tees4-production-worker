import { createHash } from 'node:crypto';

// Shared by registry, preflight and disposable restore. Exact additive v1 extension.
export function groupInventory(db) {
  const ddl = db.prepare("SELECT sql FROM sqlite_schema WHERE name GLOB 'mockupify_export_group*' OR name GLOB 'export_group_*' ORDER BY name")
    .all().map(row => row.sql.replaceAll('\r', ''));
  if (!ddl.length) return;
  const require = valid => { if (!valid) throw Error('EXPORT_GROUP_INVENTORY_INVALID'); };
  require(createHash('sha256').update(JSON.stringify(ddl)).digest('hex') ===
    '56a2692d3806fd4c4bf01a37e5fa0c0cddc107e3295aa9cbbe3b7676cab59290');
  const parents = db.prepare('SELECT * FROM mockupify_export_groups ORDER BY id').all();
  const members = db.prepare('SELECT * FROM mockupify_export_group_children WHERE group_id=? ORDER BY product_sku');
  const reservations = [];
  let pending = null, incomplete = 0, uncertain = 0;
  for (const row of parents) {
    const group = JSON.parse(row.body);
    const children = members.all(row.id);
    require(group.id === row.id && group.batchId === row.batch_id && group.designId === row.design_id &&
      group.exportId === row.export_id && group.revision === row.revision && children.length >= 2 && children.length <= 4);
    const claims = Object.values(group.claims);
    uncertain += claims.filter(c => !['acknowledged', 'recovered'].includes(c.state)).length;
    for (const child of children) {
      const item = JSON.parse(child.body), j = item.journal, c = j.plan.correlation;
      require(item.groupId === row.id && item.templateId === child.template_id && c.mockupifyTemplateId === child.template_id &&
        c.productSku === child.product_sku && c.sourceRow === child.source_row && j.revision === child.revision &&
        j.shopifyProductGid === child.shopify_gid);
      const completed = j.trackedCompletion?.completedAt;
      if (completed !== undefined) {
        require(Number.isSafeInteger(completed) && completed > 0 && !item.issue && group.terminal === true &&
          claims.length === 3 && ['create_batch', 'upload_design', 'start_export'].every(op =>
            ['acknowledged', 'recovered'].includes(group.claims[op]?.state)) && group.exportId && group.exportId === j.exportId && j.designId === group.designId &&
          j.batchId === group.batchId && j.skuHandoff?.assignment.productId === child.shopify_gid &&
          j.directFinalization?.verifiedAt && j.trackedCompletion.backlogVerifiedAt &&
          j.trackedCompletion.verificationDigest === j.directFinalization.digest);
      } else {
        require(!pending || pending === row.id);
        pending = row.id;
        incomplete++;
      }
      reservations.push({ sku: child.product_sku, row: child.source_row, gid: child.shopify_gid, groupId: row.id });
    }
  }
  require(reservations.length === db.prepare('SELECT count(*) n FROM mockupify_export_group_children').get().n);
  require(!uncertain || pending);
  return { version: 1, parents: parents.length, pending, incomplete, uncertain, reservations };
}
