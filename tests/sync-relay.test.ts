import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS module (the Cloudflare Worker)
import worker from '../worker/index.js';

function fakeKv() {
  const m = new Map<string, { v: string; meta?: unknown }>();
  return {
    async get(k: string) {
      return m.get(k)?.v ?? null;
    },
    async getWithMetadata(k: string) {
      const e = m.get(k);
      return { value: e?.v ?? null, metadata: e?.meta ?? null };
    },
    async put(k: string, v: string, o?: { metadata?: unknown }) {
      m.set(k, { v, meta: o?.metadata });
    },
  };
}
const id = 'a'.repeat(32);
const tok = 'b'.repeat(64);
const call = (env: unknown, method: string, path: string, body?: string, headers: Record<string, string> = {}) =>
  worker.fetch(new Request('https://x.test' + path, { method, body, headers }), env) as Promise<Response>;

describe('sync relay', () => {
  it('stores, returns and versions an encrypted file', async () => {
    const env = { SYNC: fakeKv() };
    expect((await call(env, 'GET', `/v1/${id}`)).status).toBe(404);
    const put = await call(env, 'PUT', `/v1/${id}`, '{"v":"1","d":"abc"}', { 'X-Token': tok });
    expect(put.status).toBe(200);
    expect(put.headers.get('X-Version')).toBe('1');
    const got = await call(env, 'GET', `/v1/${id}`);
    expect(await got.text()).toBe('{"v":"1","d":"abc"}');
    expect(got.headers.get('X-Version')).toBe('1');
    expect(got.headers.get('Access-Control-Allow-Origin')).toBe('*');
  });

  it('only the creator may overwrite, and If-Match detects a concurrent write', async () => {
    const env = { SYNC: fakeKv() };
    await call(env, 'PUT', `/v1/${id}`, 'one', { 'X-Token': tok });
    expect((await call(env, 'PUT', `/v1/${id}`, 'evil', { 'X-Token': 'c'.repeat(64) })).status).toBe(403);
    expect((await call(env, 'PUT', `/v1/${id}`, 'two', { 'X-Token': tok, 'If-Match': '1' })).status).toBe(200);
    expect((await call(env, 'PUT', `/v1/${id}`, 'three', { 'X-Token': tok, 'If-Match': '1' })).status).toBe(412);
    expect(await (await call(env, 'GET', `/v1/${id}`)).text()).toBe('two');
  });

  it('rejects bad ids, missing tokens and other methods', async () => {
    const env = { SYNC: fakeKv() };
    expect((await call(env, 'GET', '/v1/short')).status).toBe(404);
    expect((await call(env, 'PUT', `/v1/${id}`, 'x')).status).toBe(401);
    expect((await call(env, 'DELETE', `/v1/${id}`)).status).toBe(405);
    expect((await call(env, 'OPTIONS', `/v1/${id}`)).status).toBe(204);
  });
});
