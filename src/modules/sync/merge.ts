import type { VocabEntry } from '@/shared/types';

export interface VocabPayload {
  entries: VocabEntry[];
  /** lemma -> time it was deleted */
  tombs: Record<string, number>;
}

/**
 * Merges two notebooks, word by word (by lemma). The version edited last wins; a deletion wins over an entry that was not edited after
 * it (so a word deleted on one device does not come back from another). An entry added or edited after a deletion keeps the word.
 * An entry keeps the id of the local copy, so the app's own references stay valid.
 */
export function mergeVocab(local: VocabPayload, remote: VocabPayload): VocabPayload {
  const byLemma = new Map<string, VocabEntry>();
  for (const e of local.entries) byLemma.set(e.lemma, e);
  for (const r of remote.entries) {
    const l = byLemma.get(r.lemma);
    if (!l) byLemma.set(r.lemma, r);
    else if (r.updatedAt > l.updatedAt) byLemma.set(r.lemma, { ...r, id: l.id, createdAt: Math.min(l.createdAt, r.createdAt) });
  }
  const tombs: Record<string, number> = { ...remote.tombs };
  for (const [k, v] of Object.entries(local.tombs)) tombs[k] = Math.max(tombs[k] ?? 0, v);
  const entries: VocabEntry[] = [];
  for (const [lemma, e] of byLemma) {
    if ((tombs[lemma] ?? 0) >= e.updatedAt) continue; // deleted after its last edit
    entries.push(e);
  }
  return { entries, tombs };
}

/** Same content (order and ids aside)? Used to skip an upload / a local write when nothing changed. */
export function canonical(p: VocabPayload): string {
  const entries = [...p.entries].sort((a, b) => (a.lemma < b.lemma ? -1 : 1)).map((e) => ({ ...e, id: undefined }));
  const tombs = Object.keys(p.tombs).sort().map((k) => [k, p.tombs[k]]);
  return JSON.stringify({ entries, tombs });
}
