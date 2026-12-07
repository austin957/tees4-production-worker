export const reviewPage = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Artwork review · Tees-4</title><link rel="stylesheet" href="/review.css"><script src="/review.js" defer></script></head>
<body><header><div class="brand">Tees-4 <span>Production</span></div><h1>Artwork review</h1><span class="operator" id="operator"></span></header>
<main><nav id="views" aria-label="Queue views"></nav><p id="status" role="status"></p>
<div class="workspace"><aside><label for="search">Search queue</label><input id="search" type="search" placeholder="Filename, artwork SKU or product">
<div id="bulk"></div><ul id="queue" aria-label="Original artwork"></ul></aside><article id="detail" aria-label="Selected artwork"></article></div></main></body></html>`;

export const reviewStyle = `
:root{color-scheme:light;--ink:#232139;--muted:#625d72;--line:#e6e0ed;--brand:#5d52a2;--paper:#fff;--bg:#f8f6fa}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,sans-serif}
header{background:var(--paper);border-bottom:1px solid var(--line);padding:20px max(24px,calc((100vw - 1360px)/2));display:flex;align-items:center;gap:22px}
.brand{font-weight:850;color:var(--brand);white-space:nowrap}.brand span{font-weight:600;color:var(--muted);margin-left:5px}
h1{font-size:23px;margin:0;border-left:1px solid var(--line);padding-left:22px}.operator{margin-left:auto;color:var(--muted);font-size:13px}
main{max-width:1400px;padding:22px 24px 40px;margin:auto}nav{display:flex;gap:10px;flex-wrap:wrap}
button,input,select,textarea{font:inherit}button{cursor:pointer;background:#fff;color:var(--ink);border:1px solid var(--line);border-radius:7px;padding:8px 12px}
button:hover{border-color:var(--brand)}button:disabled{opacity:.55;cursor:default}button[aria-current=true],button.primary{background:var(--brand);color:#fff;border-color:var(--brand)}
button:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible{outline:2px solid var(--brand);outline-offset:2px}
#status{min-height:23px;color:var(--muted);margin:10px 0}.workspace{display:grid;grid-template-columns:minmax(250px,330px) minmax(0,1fr);gap:18px}
aside,article{background:var(--paper);border:1px solid var(--line);border-radius:12px;padding:16px;min-width:0}aside label{font-weight:600}
input,textarea,select{background:#fff;color:var(--ink);padding:8px 10px;border:1px solid var(--line);border-radius:7px}
input[type=search],textarea{width:100%;margin:6px 0}ul{padding:0;margin:12px 0 0;list-style:none}li+li{margin-top:6px}
.queue-item{width:100%;text-align:left;overflow-wrap:anywhere}.queue-item[aria-current=true]{background:#efebfa;color:var(--ink)}
.queue-item small,.muted{color:var(--muted);display:block}.detail-content{display:grid;grid-template-columns:minmax(0,1fr) minmax(220px,.8fr);gap:18px}
h2,h3{margin:0 0 9px;overflow-wrap:anywhere}.preview{display:grid;place-items:center;min-height:260px;overflow:auto;border:1px solid var(--line);border-radius:9px;
background:repeating-conic-gradient(#f3eff7 0% 25%,#fff 0% 50%) 50%/22px 22px}.preview img{display:block;max-width:100%;max-height:560px;object-fit:contain}
dl{margin:0}dt{color:var(--muted);font-size:13px}dd{margin:0 0 9px;overflow-wrap:anywhere}.actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}
table{width:100%;border-collapse:collapse;margin:12px 0;overflow-wrap:anywhere}th,td{text-align:left;border-bottom:1px solid var(--line);padding:6px}
code{font-size:12px;overflow-wrap:anywhere}.issues{margin:10px 0;overflow-wrap:anywhere}.bulk-button{margin-top:6px}
@media(max-width:850px){.detail-content{grid-template-columns:1fr}}@media(max-width:620px){header{flex-wrap:wrap}main{padding:12px}.workspace{grid-template-columns:1fr}aside ul{max-height:270px;overflow:auto}}
`;

export const reviewScript = String.raw`
'use strict';
const get = id => document.getElementById(id);
const views = {pending:'Pending approvals', approved:'Approved artwork', missing:'Missing originals', errors:'Errors'};
let data = [], view = 'pending', active, picture, pictureTicket, pictureUrl, actionToken, updating = false;
const selected = new Map();
function node(tag, text, parent) {
  const item = document.createElement(tag);
  if (text !== null) item.textContent = text;
  if (parent) parent.append(item);
  return item;
}
function button(label, action, parent, primary = false) {
  const item = node('button', label, parent);
  item.type = 'button';
  if (primary) item.className = 'primary';
  item.addEventListener('click', action);
  return item;
}
function status(text) { get('status').textContent = text; }
async function request(path, options) {
  const result = await fetch(path, options);
  if (!result.ok) {
    const error = await result.json().catch(() => ({}));
    throw new Error(error.message || 'Request failed.');
  }
  return result;
}
function clearPreview() {
  if (pictureUrl) URL.revokeObjectURL(pictureUrl);
  pictureTicket = pictureUrl = picture = undefined;
}
function refreshList() {
  const nav = get('views');
  nav.replaceChildren();
  for (const [key, label] of Object.entries(views)) {
    const tab = button(label + ' (' + data.filter(entry => entry.status === key).length + ')', () => {
      clearPreview(); view = key; active = undefined; refreshList(); renderDetail();
    }, nav);
    if (view === key) tab.setAttribute('aria-current', 'true');
  }
  const search = get('search').value.toLowerCase();
  const queue = get('queue');
  queue.replaceChildren();
  for (const entry of data.filter(entry => entry.status === view && [
    entry.source?.filename, ...entry.skus, ...entry.assignments.flatMap(item => [item.productSku, item.title])
  ].join(' ').toLowerCase().includes(search))) {
    const item = button(entry.source?.filename || entry.skus.join(', '), () => {
      clearPreview(); active = entry; refreshList(); renderDetail();
    }, node('li', null, queue));
    item.className = 'queue-item';
    if (entry === active) item.setAttribute('aria-current', 'true');
    node('small', entry.skus.join(', ') + (selected.has(entry.id) ? ' · Selected' : ''), item);
  }
  if (!queue.children.length) node('li', 'No matching artwork.', queue);
  const bulk = get('bulk');
  bulk.replaceChildren();
  if (selected.size) {
    button('Approve selected (' + selected.size + ')', () => {
      if (confirm('Approve all ' + selected.size + ' individually reviewed originals?')) {
        decide('approve', [...selected.values()], '');
      }
    }, bulk, true).classList.add('bulk-button');
    button('Clear selection', () => { selected.clear(); refreshList(); renderDetail(); }, bulk);
  }
}
function renderDetail() {
  const detail = get('detail');
  detail.replaceChildren();
  if (!active) { node('p', 'Select an original to review.', detail); return; }
  const entry = active;
  node('h2', entry.source?.filename || picture?.filename || entry.skus.join(', '), detail);
  const grid = node('div', null, detail);
  grid.className = 'detail-content';
  const preview = node('div', null, grid);
  preview.className = 'preview';
  if (pictureUrl) {
    const img = node('img', null, preview);
    img.alt = 'Original artwork for ' + entry.skus.join(', ');
    img.src = pictureUrl;
    const full = node('a', 'Open full-size image', preview);
    full.href = pictureUrl;
    full.target = '_blank';
    full.rel = 'noopener noreferrer';
  } else if (entry.source?.sha256) {
    button('Open original preview', async () => {
      status('Verifying original artwork…');
      try {
        const params = new URLSearchParams({id:entry.id, snapshot:entry.snapshot});
        const response = await request('/api/preview?' + params);
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        try { const img = new Image(); img.src = url; await img.decode(); }
        catch (error) { URL.revokeObjectURL(url); throw error; }
        if (active !== entry) { URL.revokeObjectURL(url); return; }
        clearPreview();
        pictureUrl = url;
        pictureTicket = response.headers.get('X-Artwork-Preview');
        picture = JSON.parse(decodeURIComponent(response.headers.get('X-Artwork-Image')));
        renderDetail();
        status('Original verified. Inspect the image before approving.');
      } catch (error) { status(error.message); }
    }, preview);
  } else node('p', 'No verified original is available.', preview);
  const facts = node('dl', null, grid);
  function fact(name, value) { node('dt', name, facts); node('dd', value || 'Unavailable', facts); }
  fact('Artwork SKUs', entry.skus.join(', '));
  fact('Reviewed designer attribution', entry.attributions.map(item => item.sku + ' · ' + (item.credit || (item.status === 'conflict' ? 'Conflicting records — review required' : 'Missing'))).join(' / '));
  if (picture?.driveCredit.length) fact('Drive designer attribution', picture.driveCredit.join(' / '));
  const image = picture?.image || entry.source?.image;
  if (image) {
    fact('Dimensions', image.width + ' × ' + image.height + ' px');
    fact('Embedded resolution', image.resolution ? Math.round(image.resolution.xDpi) + ' × ' + Math.round(image.resolution.yDpi) + ' DPI' : 'Unavailable');
  }
  if (entry.source) {
    fact('Drive file ID', entry.source.fileId);
    fact('Drive version / revision', [entry.source.version, entry.source.revisionId].join(' / '));
    fact('SHA-256', entry.source.sha256);
  }
  if (entry.latest) fact('Latest decision', entry.latest.action + ' · ' + entry.latest.approver + ' · ' + new Date(entry.latest.at).toLocaleString() + (entry.latest.note ? ' · ' + entry.latest.note : ''));
  if (entry.issues.length) {
    const issues = node('p', null, detail);
    issues.className = 'issues';
    node('code', entry.issues.join(' · '), issues);
  }
  if (entry.candidates.length && entry.status !== 'approved') {
    node('h3', 'Drive candidates', detail);
    const list = node('ul', null, detail);
    for (const candidate of entry.candidates) node('li', candidate.filename + ' · ' + candidate.fileId, list);
  }
  if (entry.assignments.length) {
    const table = node('table', null, detail);
    const head = node('tr', null, node('thead', null, table));
    for (const title of ['Product', 'Artwork SKU', 'Size', 'Effective DPI']) node('th', title, head);
    const body = node('tbody', null, table);
    for (const item of entry.assignments) {
      const row = node('tr', null, body);
      for (const value of [(item.title ? item.title + ' · ' : '') + item.productSku, item.artworkSku, item.variation,
        item.effectiveDpi === null ? 'Unavailable' : String(item.effectiveDpi)]) node('td', value, row);
    }
  }
  if (entry.assignments.some(item => item.effectiveDpi !== null && item.effectiveDpi < 300)) {
    node('p', 'Sizes below 300 effective DPI require separate upscale approval.', detail);
  }
  const mayUpscale = entry.status === 'approved' && entry.upscales.length;
  if (entry.status === 'approved' && !mayUpscale) return;
  const note = node('textarea', null, detail);
  note.setAttribute('aria-label', 'Review notes');
  note.placeholder = 'Notes (required for rejection, correction or upscaling)';
  const controls = node('div', null, detail);
  controls.className = 'actions';
  const selection = () => ({id:entry.id, snapshot:entry.snapshot, ticket:pictureTicket});
  if (mayUpscale) {
    const sizes = node('select', null, controls);
    sizes.setAttribute('aria-label', 'Size requiring upscale');
    for (const size of new Set(entry.upscales.map(item => item.variation))) {
      const option = node('option', size, sizes); option.value = size;
    }
    button('Approve upscaling', () => decide('upscale', [selection()], note.value, sizes.value), controls, true).disabled = !pictureTicket;
  } else {
    button('Approve original', () => decide('approve', [selection()], note.value), controls, true).disabled = !pictureTicket;
    button(selected.has(entry.id) ? 'Remove from bulk selection' : 'Add to bulk selection', () => {
      if (selected.has(entry.id)) selected.delete(entry.id);
      else if (selected.size < 20) selected.set(entry.id, selection());
      else { status('Review a maximum of 20 originals per batch.'); return; }
      refreshList(); renderDetail();
    }, controls).disabled = !pictureTicket;
    button('Reject', () => decide('reject', [selection()], note.value), controls);
    button('Needs Correction', () => decide('correction', [selection()], note.value), controls);
  }
}
async function load() {
  const result = await (await request('/api/queue')).json();
  data = result.entries;
  actionToken = result.actionToken;
  get('operator').textContent = result.operator;
  refreshList();
  renderDetail();
}
async function decide(action, entries, note, variation) {
  if (updating) return;
  if (action !== 'approve' && !note.trim()) { status('Add a review note before continuing.'); return; }
  updating = true;
  status('Checking the review against the live source…');
  try {
    await request('/api/decisions', {method:'POST', headers:{'Content-Type':'application/json','X-Artwork-Action':actionToken},
      body:JSON.stringify({action, entries, note, variation})});
    entries.forEach(item => selected.delete(item.id));
    clearPreview(); active = undefined;
    await load();
    status('Review saved.');
  } catch (error) { status(error.message); }
  finally { updating = false; }
}
get('search').addEventListener('input', refreshList);
load().catch(error => status(error.message));
`;
