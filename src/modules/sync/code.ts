/**
 * The sync code: "LL2~<relay host>~<key>". No account and no login: the key is 32 random bytes made on the first device and typed / pasted
 * on the others. The addresses on the relay and the write token are DERIVED from the key (SHA-256), and the data is encrypted with the key
 * (AES-256-GCM) before it leaves the device, so the relay only ever holds ciphertext it cannot read.
 *
 * The Swift side (ios/Shared/WidgetCloud.swift, SyncRelay) derives the same values: keep both in step.
 */

/** The relay deployed for LingoLens (a Cloudflare Worker). A code carries its own host, so it can be moved without changing the app. */
export const DEFAULT_RELAY_HOST = 'lingolens-sync.lingolens-sync-app.workers.dev';

export interface SyncCode {
  host: string;
  key: Uint8Array;
}

export interface SyncIds {
  /** the full notebook (app + Chrome) */
  vocabId: string;
  /** the encrypted list the widget reads */
  widgetId: string;
  /** proves who may overwrite (the relay stores only its hash) */
  token: string;
}

export function b64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const b64url = (u: Uint8Array) => b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function fromB64url(s: string): Uint8Array {
  let b = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  return fromB64(b);
}

const HOST = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;
export const validHost = (h: string) => h.length <= 100 && HOST.test(h);

/** WebCrypto wants a plain ArrayBuffer view (not a SharedArrayBuffer one). */
type Bytes = Uint8Array<ArrayBuffer>;
const bytes = (u: Uint8Array): Bytes => new Uint8Array(u) as Bytes;

export function newKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

export function buildSyncCode(c: SyncCode): string {
  return `LL2~${c.host}~${b64url(c.key)}`;
}

/** The pairing link shown as a QR code: opening it on the iPhone (the system Camera) opens the app and joins the sync. Short on purpose (QR size). */
export function syncLink(c: SyncCode): string {
  return `lingolens://sync?k=${b64url(c.key)}${c.host === DEFAULT_RELAY_HOST ? '' : `&h=${encodeURIComponent(c.host)}`}`;
}

/** The code ("LL2~host~key") or the pairing link ("lingolens://sync?k=…"). */
export function parseSyncCode(text: string): SyncCode | null {
  const raw = String(text ?? '').trim();
  const link = /^lingolens:\/\/sync\?(.*)$/i.exec(raw);
  if (link) {
    const q = new URLSearchParams(link[1]);
    const k = q.get('k');
    const h = (q.get('h') || DEFAULT_RELAY_HOST).toLowerCase();
    if (!k || !validHost(h)) return null;
    try {
      const key = fromB64url(k);
      return key.length === 32 ? { host: h, key } : null;
    } catch {
      return null;
    }
  }
  const p = raw.split('~');
  if (p.length !== 3 || p[0] !== 'LL2' || !validHost(p[1])) return null;
  try {
    const key = fromB64url(p[2]);
    return key.length === 32 ? { host: p[1].toLowerCase(), key } : null;
  } catch {
    return null;
  }
}

async function sha256Hex(text: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function deriveIds(key: Uint8Array): Promise<SyncIds> {
  const k = b64url(key);
  return {
    vocabId: (await sha256Hex('lingolens/v/' + k)).slice(0, 32),
    widgetId: (await sha256Hex('lingolens/w/' + k)).slice(0, 32),
    token: await sha256Hex('lingolens/t/' + k),
  };
}

/** AES-256-GCM. The file is {"v":"1","d":base64(nonce 12 + ciphertext + tag 16)}: the same bytes CryptoKit's `combined` produces. */
export async function seal(plain: string, key: Uint8Array): Promise<string> {
  const k = await crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode(plain)));
  const all = new Uint8Array(12 + ct.length);
  all.set(iv);
  all.set(ct, 12);
  return JSON.stringify({ v: '1', d: b64(all) });
}

export async function open(file: string, key: Uint8Array): Promise<string> {
  const obj = JSON.parse(file) as { d?: string };
  if (typeof obj.d !== 'string') throw new Error('Dữ liệu đồng bộ không đọc được.');
  const all = fromB64(obj.d);
  const k = await crypto.subtle.importKey('raw', bytes(key), 'AES-GCM', false, ['decrypt']);
  try {
    return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(all.subarray(0, 12)) }, k, bytes(all.subarray(12))));
  } catch {
    throw new Error('Không giải mã được: mã đồng bộ không khớp với dữ liệu.');
  }
}
