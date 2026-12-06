/**
 * Crypto activity monitor — a live, in-memory record of every cryptographic operation the
 * kernel performs (AES-GCM seal/open, PBKDF2 derivations). It exists so users can *watch*
 * their data being encrypted instead of taking it on faith.
 *
 * Nothing here is persisted or transmitted. Events carry only the record label (the AAD,
 * e.g. "blob:k3j9…" or "fs:index"), byte counts and timings — never keys or plaintext.
 */
import { create } from 'zustand';

export type CryptoOp = 'seal' | 'open' | 'derive' | 'fail';

export interface CryptoEvent {
  id: number;
  t: number;
  op: CryptoOp;
  /** Record label derived from the associated data, e.g. "blob:abc…", "fs:index", "vault:dek". */
  label: string;
  bytes: number;
  ms: number;
}

export interface CryptoTotals {
  seal: number;
  open: number;
  derive: number;
  fail: number;
  sealBytes: number;
  openBytes: number;
  sealMs: number;
  openMs: number;
  lastDeriveMs: number;
  lastDeriveIter: number;
}

interface CryptoLogState {
  totals: CryptoTotals;
  recent: CryptoEvent[];
  /** Increments on every flushed batch; UI can key subtle "activity" pulses off this. */
  pulse: number;
  /** Rolling throughput samples (bytes processed per second), newest last. */
  rate: number[];
}

const ZERO: CryptoTotals = { seal: 0, open: 0, derive: 0, fail: 0, sealBytes: 0, openBytes: 0, sealMs: 0, openMs: 0, lastDeriveMs: 0, lastDeriveIter: 0 };
const RECENT = 80;
const RATE_SAMPLES = 40;

export const useCryptoLog = create<CryptoLogState>(() => ({ totals: { ...ZERO }, recent: [], pulse: 0, rate: Array(RATE_SAMPLES).fill(0) }));

let seq = 0;
let queue: CryptoEvent[] = [];
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let windowBytes = 0;
let rateTimer: ReturnType<typeof setInterval> | null = null;

/** Batch state updates so bulk operations (imports, backups) don't trigger a render per record. */
function flush() {
  flushTimer = null;
  const batch = queue;
  queue = [];
  if (!batch.length) return;
  useCryptoLog.setState((s) => {
    const t = { ...s.totals };
    for (const e of batch) {
      t[e.op]++;
      if (e.op === 'seal') { t.sealBytes += e.bytes; t.sealMs += e.ms; }
      else if (e.op === 'open') { t.openBytes += e.bytes; t.openMs += e.ms; }
    }
    return { totals: t, recent: [...batch.reverse(), ...s.recent].slice(0, RECENT), pulse: s.pulse + 1 };
  });
}

function ensureRateSampler() {
  if (rateTimer || typeof window === 'undefined') return;
  rateTimer = setInterval(() => {
    const b = windowBytes;
    windowBytes = 0;
    const s = useCryptoLog.getState();
    if (b === 0 && s.rate[s.rate.length - 1] === 0) return; // idle: avoid needless renders
    useCryptoLog.setState({ rate: [...s.rate.slice(1), b] });
  }, 1000);
}

const dec = new TextDecoder();

/** Human label for a record from its associated data. */
export function labelFor(aad?: Uint8Array): string {
  if (!aad || !aad.byteLength) return 'unbound';
  const s = dec.decode(aad);
  if (s.startsWith('aether:dek')) return 'vault:dek';
  if (s.length > 64) return s.slice(0, 24) + '…';
  return s;
}

export function record(op: CryptoOp, label: string, bytes: number, ms: number, iter?: number) {
  const e: CryptoEvent = { id: ++seq, t: Date.now(), op, label, bytes, ms };
  if (op === 'derive') {
    // Derivations are rare and important (unlock latency) — publish immediately.
    useCryptoLog.setState((s) => ({
      totals: { ...s.totals, derive: s.totals.derive + 1, lastDeriveMs: ms, lastDeriveIter: iter ?? s.totals.lastDeriveIter },
      recent: [e, ...s.recent].slice(0, RECENT),
      pulse: s.pulse + 1,
    }));
    return;
  }
  windowBytes += bytes;
  ensureRateSampler();
  queue.push(e);
  if (!flushTimer) flushTimer = setTimeout(flush, 120);
}

export function resetCryptoLog() {
  queue = [];
  windowBytes = 0;
  useCryptoLog.setState((s) => ({ totals: { ...ZERO, lastDeriveMs: s.totals.lastDeriveMs, lastDeriveIter: s.totals.lastDeriveIter }, recent: [], rate: Array(RATE_SAMPLES).fill(0) }));
}
