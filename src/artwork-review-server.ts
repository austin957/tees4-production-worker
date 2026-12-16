import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { object } from './config.js';
import { artworkVariations } from './production-artwork-config.js';
import type { ArtworkVariation } from './production-artwork-config.js';
import type { VisualAction } from './artwork-upload-journal.js';
import type { artworkReviewService } from './artwork-review-service.js';
import { reviewPage, reviewScript, reviewStyle } from './artwork-review-page.js';
import { WorkerError } from './model.js';

const localAddress = '127.0.0.1';
const digest = /^[a-f0-9]{64}$/;
const ticketAgeMs = 30 * 60 * 1000;

function respond(response: ServerResponse, status: number, type: string, value: string | Buffer) {
  response.writeHead(status, { 'Content-Type': type });
  response.end(value);
}

async function readDecision(request: IncomingMessage) {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 16000) throw new WorkerError('ARTWORK_REVIEW_REQUEST', 'The review request is too large.');
    chunks.push(chunk);
  }
  let raw: unknown;
  try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new WorkerError('ARTWORK_REVIEW_REQUEST', 'The review request is invalid.'); }
  const payload = object(raw, 'Review request');
  const { action, entries, variation, note } = payload;
  if (typeof action !== 'string' || !['approve', 'reject', 'correction', 'upscale'].includes(action) ||
      !Array.isArray(entries) || !entries.length || entries.length > (action === 'approve' ? 20 : 1) ||
      typeof note !== 'string' || note.length > 1000 || action !== 'approve' && !note.trim() ||
      (action === 'upscale' ? !artworkVariations.some(size => size === variation) : variation !== undefined)) {
    throw new WorkerError('ARTWORK_REVIEW_REQUEST', 'Select valid originals and supply any required review note.');
  }
  const selections = entries.map(value => {
    const entry = object(value, 'Review selection');
    const { id, snapshot, ticket } = entry;
    if (typeof id !== 'string' || typeof snapshot !== 'string' || !digest.test(id) || !digest.test(snapshot)) {
      throw new WorkerError('ARTWORK_REVIEW_REQUEST', 'Invalid source selection.');
    }
    return { id, snapshot, ticket };
  });
  if (new Set(selections.map(entry => entry.id)).size !== selections.length) {
    throw new WorkerError('ARTWORK_REVIEW_REQUEST', 'Each original can be included only once.');
  }
  return { action: action as VisualAction, selections, note: note.trim(), variation: variation as ArtworkVariation | undefined };
}

export async function startArtworkReviewServer(service: ReturnType<typeof artworkReviewService>, operator: string, port: number) {
  const actionToken = randomBytes(32).toString('hex');
  const tickets = new Map<string, { id: string; snapshot: string; expires: number }>();
  let origin: string;
  let host: string;
  const server = createServer(async (request, response) => {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' blob:; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    const json = (status: number, value: unknown) => respond(response, status, 'application/json; charset=utf-8', JSON.stringify(value));
    if (request.socket.remoteAddress !== localAddress || request.headers.host !== host ||
        request.headers.origin && request.headers.origin !== origin || request.headers['sec-fetch-site'] === 'cross-site' ||
        !request.url?.startsWith('/') || request.url.startsWith('//')) {
      json(403, { message: 'Open the review interface on this machine using its loopback URL.' });
      return;
    }
    try {
      const url = new URL(request.url, origin);
      if (request.method === 'GET') {
        if (url.pathname === '/') return respond(response, 200, 'text/html; charset=utf-8', reviewPage);
        if (url.pathname === '/review.css') return respond(response, 200, 'text/css; charset=utf-8', reviewStyle);
        if (url.pathname === '/review.js') return respond(response, 200, 'text/javascript; charset=utf-8', reviewScript);
        if (url.pathname === '/api/queue') {
          const started = performance.now();
          const snapshot = service.queue(url.searchParams.get('refresh') === '1');
          const elapsed = performance.now() - started;
          response.setHeader('Server-Timing', `queue;dur=${elapsed.toFixed(2)}`);
          return json(200, { ...snapshot, operator, actionToken });
        }
        if (url.pathname === '/api/preview') {
          const id = url.searchParams.get('id') ?? '';
          const snapshot = url.searchParams.get('snapshot') ?? '';
          if (!digest.test(id) || !digest.test(snapshot)) return json(400, { message: 'Invalid original preview selection.' });
          const { bytes, source, file } = await service.preview({ id, snapshot });
          const ticket = randomBytes(24).toString('hex');
          const now = Date.now();
          for (const [key, entry] of tickets) if (entry.expires < now) tickets.delete(key);
          if (tickets.size >= 500) tickets.delete(tickets.keys().next().value!);
          tickets.set(ticket, { id, snapshot, expires: now + ticketAgeMs });
          response.setHeader('X-Artwork-Preview', ticket);
          response.setHeader('X-Artwork-Image', encodeURIComponent(JSON.stringify({ filename: source.filename, image: source.image, driveCredit: file.attributions })));
          return respond(response, 200, 'image/png', bytes);
        }
      }
      if (request.method === 'POST' && url.pathname === '/api/decisions') {
        if (request.headers.origin !== origin || request.headers['x-artwork-action'] !== actionToken ||
            request.headers['content-type'] !== 'application/json') return json(403, { message: 'Refresh the local review page.' });
        const { action, selections, note, variation } = await readDecision(request);
        if (action === 'approve' || action === 'upscale') {
          for (const selection of selections) {
            const ticket = typeof selection.ticket === 'string' ? tickets.get(selection.ticket) : undefined;
            if (!ticket || ticket.expires < Date.now() || ticket.id !== selection.id || ticket.snapshot !== selection.snapshot) {
              return json(409, { message: 'Open a fresh preview of each original before approving.' });
            }
          }
        }
        await service.decide(selections, action, note, variation);
        for (const selection of selections) if (typeof selection.ticket === 'string') tickets.delete(selection.ticket);
        return json(200, { saved: selections.length });
      }
      json(404, { message: 'Page not found.' });
    } catch (error) {
      const known = error instanceof WorkerError;
      if (!response.headersSent) json(known ? 409 : 500, { code: known ? error.code : 'ARTWORK_REVIEW_UNEXPECTED',
        message: known ? error.message : 'The review failed. Refresh and try again.' });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, localAddress, () => { server.off('error', reject); resolve(); });
  });
  const listener = server.address();
  if (!listener || typeof listener === 'string') throw new Error('Local review listener did not start.');
  host = localAddress + ':' + listener.port;
  origin = 'http://' + host;
  return { server, url: origin };
}
