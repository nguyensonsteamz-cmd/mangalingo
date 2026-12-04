/**
 * Notebook sync between the devices that share one sync code (iPhone app, Chrome extension): read the remote copy, merge it with the local
 * one, write the local result, and upload the merge when it differs from what the relay holds. Nothing is lost on either side; a failed
 * round changes nothing. Runs on start, a few seconds after the notebook changes, every few minutes, and when the page comes back.
 */
import type { KV } from '@/storage/kv';
import { TOMB_KEY, VOCAB_KEY, type VocabStore } from '@/storage/vocab-store';
import { buildSyncCode, deriveIds, open, parseSyncCode, seal, type SyncCode } from './code';
import { canonical, mergeVocab, type VocabPayload } from './merge';
import { relayGet, relayPut } from './relay';

export * from './code';
export { mergeVocab } from './merge';

export const CODE_KEY = 'sync:code';
export const STATUS_KEY = 'sync:status';

export interface SyncStatus {
  /** when the last round ended */
  at: number;
  ok: boolean;
  /** readable reason when it failed */
  error?: string;
  /** words in the notebook after the round */
  count?: number;
}

export async function getSyncCode(kv: KV): Promise<SyncCode | null> {
  const t = await kv.get<string>(CODE_KEY);
  return t ? parseSyncCode(t) : null;
}
export async function setSyncCode(kv: KV, code: SyncCode): Promise<void> {
  await kv.set({ [CODE_KEY]: buildSyncCode(code) });
}
export async function clearSync(kv: KV): Promise<void> {
  await kv.remove([CODE_KEY, STATUS_KEY]);
}
export const getSyncStatus = (kv: KV) => kv.get<SyncStatus>(STATUS_KEY);

async function localPayload(store: VocabStore): Promise<VocabPayload> {
  return { entries: await store.list(), tombs: await store.tombs() };
}

function parsePayload(text: string): VocabPayload {
  const d = JSON.parse(text) as Partial<VocabPayload>;
  return { entries: Array.isArray(d.entries) ? d.entries : [], tombs: d.tombs && typeof d.tombs === 'object' ? d.tombs : {} };
}

/** One round. Throws a readable Error when it cannot finish (the local notebook is then untouched). */
export async function syncVocabOnce(_kv: KV, store: VocabStore, code: SyncCode): Promise<number> {
  const ids = await deriveIds(code.key);
  for (let attempt = 0; attempt < 3; attempt++) {
    const remote = await relayGet(code.host, ids.vocabId);
    const remoteData = remote ? parsePayload(await open(remote.text, code.key)) : { entries: [], tombs: {} };
    const local = await localPayload(store);
    const merged = mergeVocab(local, remoteData);
    if (canonical(merged) !== canonical(local)) await store.replaceAll(merged.entries, merged.tombs);
    if (remote && canonical(merged) === canonical(remoteData)) return merged.entries.length; // nothing to upload
    const res = await relayPut(code.host, ids.vocabId, ids.token, await seal(JSON.stringify(merged), code.key), remote?.ver ?? 0);
    if (res === 'ok') return merged.entries.length;
    // 'conflict': another device wrote after we read: read again and merge again
  }
  throw new Error('Nhiều thiết bị đang ghi cùng lúc. Sẽ thử lại sau ít phút.');
}

let running: Promise<SyncStatus | null> | null = null;

/** One guarded round with the stored code (null = no code: sync is off). Concurrent calls share the same round. */
export function syncNow(kv: KV, store: VocabStore): Promise<SyncStatus | null> {
  running ??= (async () => {
    const code = await getSyncCode(kv);
    if (!code) return null;
    let st: SyncStatus;
    try {
      st = { at: Date.now(), ok: true, count: await syncVocabOnce(kv, store, code) };
    } catch (e) {
      st = { at: Date.now(), ok: false, error: String((e as Error)?.message ?? e) };
    }
    await kv.set({ [STATUS_KEY]: st }).catch(() => {});
    return st;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Keeps the notebook in sync while this page / worker is alive. Returns a function that stops it. */
export function startVocabSync(kv: KV, store: VocabStore, opts: { intervalMs?: number } = {}): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const later = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => void syncNow(kv, store), ms);
  };
  const off = kv.onChange((c) => {
    if (VOCAB_KEY in c || TOMB_KEY in c) later(3000); // after the notebook changed (also what a round itself wrote: it ends with no change)
    if (CODE_KEY in c) later(300); // the code was just entered or created
  });
  const onVisible = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') later(500);
  };
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
  const interval = setInterval(() => void syncNow(kv, store), opts.intervalMs ?? 5 * 60_000);
  later(800);
  return () => {
    clearTimeout(timer);
    clearInterval(interval);
    off();
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
  };
}
