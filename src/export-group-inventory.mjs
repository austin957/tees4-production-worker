import { createHash } from 'node:crypto';

// Isolation never acknowledges a claim. The owner-approved historical proof
// covers the complete parent, both reserved children and all seven events.
const incident = '459f1958ab4435c55f54df176139f061e5c0eac56de4839c5ce06101722e78df';
const proof = '164d68b1e45b0acd2ad03956dd627655ff61c3b4e81ff5d9c422581359562594';
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function isolated(db, row, group, children) {
  const pinned = row.id === incident || row.batch_id === 6268;
  const claim = group.claims.upload_design;
  if (!pinned && claim?.state !== 'uncertain') return false;
  const events = db.prepare('SELECT * FROM mockupify_export_group_events WHERE group_id=? ORDER BY sequence').all(row.id);
  if (pinned) {
    if (hash([row, children, events]) !== proof) throw Error('EXPORT_GROUP_QUARANTINE_DRIFT');
    return true;
  }
  // Only an explicit, request-local upload rejection, never a timeout,
  // rate limit, ambiguous acknowledgement, or anything after export claim.
  const history = events.map(e => JSON.parse(e.body));
  const last = history.at(-1);
  const diagnostic = last?.diagnostic;
  if (!diagnostic?.isolationSeal) return false;
  const { isolationSeal, ...details } = diagnostic;
  const batch = group.claims.create_batch;
  if (events.length !== 7 || history.map(e => e.event).join(',') !==
      'registered,claimed,transport,acknowledged,claimed,transport,uncertain' ||
      events.some(e => e.product_sku !== null) || group.revision !== 4 || group.terminal !== false ||
      !Number.isSafeInteger(group.batchId) || group.batchId <= 0 || group.batchId === 6240 ||
      group.designId !== null || group.exportId !== null || Object.keys(group.claims).length !== 2 ||
      batch?.state !== 'acknowledged' || history[3].remote !== group.batchId ||
      history[2].digest !== batch.requestDigest || history[5].digest !== claim.requestDigest ||
      details.requestDigest !== claim.requestDigest || last.operation !== 'upload_design' ||
      details.phase !== 'response' || details.timeout !== false || ![413, 422].includes(details.status) ||
      claim.request.fields.batch !== group.batchId || claim.request.fields.design_id !== group.designReference ||
      children.some(c => c.revision !== 0 || c.shopify_gid !== null) ||
      isolationSeal !== hash([row, children, events.slice(0,-1), { ...last, diagnostic: details }])) {
    throw Error('EXPORT_GROUP_QUARANTINE_DRIFT');
  }
  return true;
}

// Called only inside the same transaction that persists a rejected upload.
export function sealUploadRejection(db, id, event) {
  const row = db.prepare('SELECT * FROM mockupify_export_groups WHERE id=?').get(id);
  const children = db.prepare('SELECT * FROM mockupify_export_group_children WHERE group_id=? ORDER BY product_sku').all(id);
  const events = db.prepare('SELECT * FROM mockupify_export_group_events WHERE group_id=? ORDER BY sequence').all(id);
  if (events.length !== 6 || JSON.parse(events[5].body).operation !== 'upload_design' ||
      JSON.parse(events[3].body).event !== 'acknowledged') return event;
  return { ...event, diagnostic: { ...event.diagnostic, isolationSeal: hash([row, children, events, event]) } };
}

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
  const quarantined = [];
  let pending = null, incomplete = 0, uncertain = 0;
  for (const row of parents) {
    const group = JSON.parse(row.body);
    const children = members.all(row.id);
    require(group.id === row.id && group.batchId === row.batch_id && group.designId === row.design_id &&
      group.exportId === row.export_id && group.revision === row.revision && children.length >= 2 && children.length <= 4);
    const held = isolated(db, row, group, children);
    if (held) quarantined.push({ id: row.id, batch: row.batch_id, children: children.length,
      artwork: JSON.parse(children[0].body).journal.plan.source.artworkSku });
    const claims = Object.values(group.claims);
    if (!held) uncertain += claims.filter(c => !['acknowledged', 'recovered'].includes(c.state)).length;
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
      } else if (!held) {
        require(!pending || pending === row.id);
        pending = row.id;
        incomplete++;
      }
      reservations.push({ sku: child.product_sku, row: child.source_row, gid: child.shopify_gid, groupId: row.id });
    }
  }
  require(reservations.length === db.prepare('SELECT count(*) n FROM mockupify_export_group_children').get().n);
  require(!uncertain || pending);
  return { version: 1, parents: parents.length, pending, incomplete, uncertain, reservations, quarantined };
}
