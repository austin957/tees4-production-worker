import { AsyncLocalStorage } from 'node:async_hooks';
import { WorkerError } from './model.js';

const minuteMs = 60_000;
const protectedStart = 16 * 60 + 15;
const protectedEnd = 22 * 60;

const central = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
});

function centralParts(timestamp: number) {
  const fields = Object.fromEntries(central.formatToParts(timestamp).map(part => [part.type, Number(part.value)]));
  return {
    year: fields.year!, month: fields.month!, day: fields.day!,
    minuteOfDay: fields.hour! * 60 + fields.minute!,
  };
}

function centralAfternoon(year: number, month: number, day: number, minuteOfDay: number): number {
  const utcGuess = Date.UTC(year, month - 1, day, 0, minuteOfDay);
  const local = centralParts(utcGuess);
  // Both the UTC guess and the target are on the same side of any Chicago DST transition.
  const offset = Date.UTC(local.year, local.month - 1, local.day, 0, local.minuteOfDay) - utcGuess;
  return utcGuess - offset;
}

export function protectedUntil(now: number): number | undefined {
  const { minuteOfDay } = centralParts(now);
  if (minuteOfDay < protectedStart || minuteOfDay >= protectedEnd) return undefined;
  return Math.floor(now / minuteMs) * minuteMs + (protectedEnd - minuteOfDay) * minuteMs;
}

export class ProductionWriteDeferred extends WorkerError {
  constructor(code: string, message: string, readonly retryAt: number) {
    super(code, message);
  }
}

function nextBoundary(now: number, minute: number) {
  const { year, month, day, minuteOfDay } = centralParts(now);
  return centralAfternoon(year, month, day + Number(minuteOfDay >= minute), minute);
}

function writeDeferredUntil(now: number, reserveMs: number): number | undefined {
  return protectedUntil(now) ??
    (nextBoundary(now, protectedStart) - now <= reserveMs ? nextBoundary(now, protectedEnd) : undefined);
}

// The mutation has a 15-second deadline. Leave room to checkpoint the result.
const skuWriteReserveMs = 30_000;
export function skuWriteDeferredUntil(now: number) {
  return writeDeferredUntil(now, skuWriteReserveMs);
}

export function assertProductionWindow(now: number, reserveMs: number, code = 'PRODUCTION_WINDOW'): void {
  const until = writeDeferredUntil(now, reserveMs);
  if (until !== undefined) {
    throw new ProductionWriteDeferred(code,
      'Production is deferred until 10:00 PM America/Chicago to leave time to checkpoint before cutoff.',
      until);
  }
}

export function assertSkuWindow(now: number): void {
  assertProductionWindow(now, skuWriteReserveMs, 'HEXTOM_WINDOW');
}

export function sameProductionWindow(start: number, end: number): boolean {
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end &&
    protectedUntil(start) === undefined && protectedUntil(end) === undefined &&
    end < nextBoundary(start, protectedStart);
}

export function exportVerificationMargin(configured: number | undefined, minimumMinutes: number | undefined) {
  if (configured === undefined || !Number.isSafeInteger(configured) || configured < 1 ||
      minimumMinutes === undefined || !Number.isSafeInteger(minimumMinutes) || minimumMinutes < 1) return configured;
  return Math.max(configured, minimumMinutes);
}

export function hasExportVerificationTime(now: number, startsAt: number, endsAt: number, marginMinutes: number | undefined) {
  return Number.isSafeInteger(startsAt) && Number.isSafeInteger(endsAt) && startsAt <= now &&
    marginMinutes !== undefined && Number.isSafeInteger(marginMinutes) && marginMinutes > 0 &&
    marginMinutes < (endsAt - now) / minuteMs;
}

export function assertExportWindow(now: number, marginMinutes: number | undefined): void {
  const until = protectedUntil(now);
  if (until !== undefined) {
    throw new ProductionWriteDeferred('MOCKUPIFY_WINDOW', 'Mockupify exports are deferred until 10:00 PM America/Chicago.', until);
  }
  if (marginMinutes === undefined || !Number.isSafeInteger(marginMinutes) || marginMinutes < 1) {
    throw new ProductionWriteDeferred(
      'EXPORT_MARGIN_REQUIRED', 'Configure TEES4_MOCKUPIFY_EXPORT_MARGIN_MINUTES before starting a new export.', now + minuteMs,
    );
  }
  const cutoff = nextBoundary(now, protectedStart);
  if (marginMinutes >= (cutoff - now) / minuteMs) {
    const resume = nextBoundary(now, protectedEnd);
    throw new ProductionWriteDeferred(
      'EXPORT_SAFETY_MARGIN', 'Insufficient time before the next protected window. Mockupify exports resume at 10:00 PM America/Chicago.',
      resume,
    );
  }
}

// Reserve room for bounded authentication, a request, and its durable checkpoint.
export const unattendedCheckpointReserveMs = 120_000;

export function unattendedDeferredUntil(now: number) {
  return writeDeferredUntil(now, unattendedCheckpointReserveMs);
}

const unattendedClock = new AsyncLocalStorage<() => number>();

export function runInUnattendedWindow<T>(clock: () => number, work: () => T): T {
  return unattendedClock.run(clock, work);
}

export function guardUnattendedRequest(): void {
  const clock = unattendedClock.getStore();
  if (clock) assertProductionWindow(clock(), unattendedCheckpointReserveMs);
}
