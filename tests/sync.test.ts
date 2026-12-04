import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain JS module (the Cloudflare Worker)
import worker from '../worker/index.js';
import { memoryKV } from '@/storage/kv';
import { VocabStore } from '@/storage/vocab-store';
import { buildSyncCode, deriveIds, newKey, open, parseSyncCode, seal, syncVocabOnce, mergeVocab } from '@/modules/sync';
import type { VocabEntry } from '@/shared/types';

function fakeKv() {
  const m = new Map<string, { v: string; meta?: unknown }>();
  return {
    get: async (k: string) => m.get(k)?.v ?? null,
    getWithMetadata: async (k: string) => ({ value: m.get(k)?.v ?? null, metadata: m.get(k)?.meta ?? null }),
    put: async (k: string, v: string, o?: { metadata?: unknown }) => void m.set(k, { v, meta: o?.metadata }),
  };
}

const entry = (lemma: string, over: Partial<VocabEntry> = {}): VocabEntry => ({ id: 'id-' + lemma, word: lemma, lemma, meaning: 'm', status: 'new', createdAt: 1, updatedAt: 1, ...over });

describe('sync code', () => {
  it('round-trips and rejects junk', () => {
    const key = newKey();
    const t = buildSyncCode({ host: 'lingolens-sync.example.workers.dev', key });
    expect(t.startsWith('LL2~lingolens-sync.example.workers.dev~')).toBe(true);
    expect(parseSyncCode(t)?.key).toEqual(key);
    expect(parseSyncCode('LL2~nohost~abc')).toBeNull();
    expect(parseSyncCode('LL1~a/b~abc')).toBeNull();
    expect(parseSyncCode('')).toBeNull();
  });

  it('derives stable ids and a token from the key; encrypts and decrypts', async () => {
    const key = newKey();
    const a = await deriveIds(key);
    expect(await deriveIds(key)).toEqual(a);
    expect(a.vocabId).toMatch(/^[0-9a-f]{32}$/);
    expect(a.widgetId).not.toBe(a.vocabId);
    expect(a.token).toMatch(/^[0-9a-f]{64}$/);
    const file = await seal('xin chào', key);
    expect(file).not.toContain('xin');
    expect(await open(file, key)).toBe('xin chào');
    await expect(open(file, newKey())).rejects.toThrow(/giải mã/);
  });
});

describe('mergeVocab', () => {
  it('keeps the newest edit and the local id; adds missing words', () => {
    const r = mergeVocab(
      { entries: [entry('cat', { meaning: 'old', updatedAt: 5 })], tombs: {} },
      { entries: [entry('cat', { id: 'other', meaning: 'new', updatedAt: 9 }), entry('dog')], tombs: {} },
    );
    expect(r.entries.find((e) => e.lemma === 'cat')).toMatchObject({ id: 'id-cat', meaning: 'new' });
    expect(r.entries.map((e) => e.lemma).sort()).toEqual(['cat', 'dog']);
  });

  it('a deletion wins over an older entry, but not over one edited later', () => {
    const r = mergeVocab({ entries: [entry('cat', { updatedAt: 5 }), entry('dog', { updatedAt: 20 })], tombs: {} }, { entries: [], tombs: { cat: 10, dog: 10 } });
    expect(r.entries.map((e) => e.lemma)).toEqual(['dog']);
  });
});

describe('two devices through the relay', () => {
  const kvStore = fakeKv();
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit = {}) => worker.fetch(new Request(url, init), { SYNC: kvStore })),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it('words added, edited and deleted on one device reach the other', async () => {
    const code = { host: 'relay.example.dev', key: newKey() };
    const kvA = memoryKV();
    const kvB = memoryKV();
    const a = new VocabStore(kvA);
    const b = new VocabStore(kvB);

    await a.add({ word: 'apple', lemma: 'apple', meaning: 'quả táo' });
    await a.add({ word: 'pear', lemma: 'pear', meaning: 'quả lê' });
    await syncVocabOnce(kvA, a, code);
    await syncVocabOnce(kvB, b, code);
    expect((await b.list()).map((e) => e.lemma).sort()).toEqual(['apple', 'pear']);

    // B edits one and deletes the other; A also adds a word meanwhile
    const apple = (await b.findByLemma('apple'))!;
    await b.update(apple.id, { meaning: 'táo tây' });
    await b.remove((await b.findByLemma('pear'))!.id);
    await a.add({ word: 'plum', lemma: 'plum', meaning: 'quả mận' });
    await syncVocabOnce(kvB, b, code);
    await syncVocabOnce(kvA, a, code);
    await syncVocabOnce(kvB, b, code);

    const finalA = (await a.list()).map((e) => `${e.lemma}:${e.meaning}`).sort();
    const finalB = (await b.list()).map((e) => `${e.lemma}:${e.meaning}`).sort();
    expect(finalA).toEqual(['apple:táo tây', 'plum:quả mận']);
    expect(finalB).toEqual(finalA);
  });

  it('a wrong key is refused instead of overwriting', async () => {
    const kvA = memoryKV();
    const a = new VocabStore(kvA);
    await a.add({ word: 'x', lemma: 'x', meaning: 'y' });
    const code = { host: 'relay.example.dev', key: newKey() };
    await syncVocabOnce(kvA, a, code);
    // same address, different key: decryption fails, nothing is written
    const ids = await deriveIds(code.key);
    const evil = await fetch(`https://relay.example.dev/v1/${ids.vocabId}`, { method: 'PUT', headers: { 'X-Token': 'f'.repeat(64) }, body: 'x' });
    expect(evil.status).toBe(403);
  });
});
