/**
 * LingoLens sync relay (Cloudflare Worker + KV). It stores ONE opaque, already-encrypted file per sync id and nothing else: no accounts,
 * no logins, no plaintext. The clients (iPhone app, widget, Chrome extension) derive the id and the write token from the same random
 * key (the "sync code"), encrypt with AES-256-GCM on the device, and only ciphertext ever reaches this service.
 *
 *   GET  /v1/<id>   -> the stored text (404 when empty). Header X-Version = its version number.
 *   PUT  /v1/<id>   -> stores the body. Header X-Token (64 hex) must match the one that created the id (the first PUT claims it).
 *                      Optional If-Match: <version>: 412 when somebody wrote in between (the client reads, merges and tries again).
 *   GET  /          -> "LingoLens sync relay" (health check)
 */
const ID = /^[0-9a-f]{32}$/;
const TOKEN = /^[0-9a-f]{64}$/;
const MAX_BYTES = 1_500_000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Token, If-Match',
  'Access-Control-Expose-Headers': 'X-Version',
  'Access-Control-Max-Age': '86400',
};

const reply = (status, body = '', extra = {}) =>
  new Response(status === 204 ? null : body, { status, headers: { ...CORS, 'Cache-Control': 'no-store', 'Content-Type': 'text/plain; charset=utf-8', ...extra } });

async function sha256Hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function same(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return reply(204);
    if (url.pathname === '/' && req.method === 'GET') return reply(200, 'LingoLens sync relay');
    const m = /^\/v1\/([^/]+)$/.exec(url.pathname);
    if (!m || !ID.test(m[1])) return reply(404, 'not found');
    const id = m[1];

    if (req.method === 'GET') {
      const { value, metadata } = await env.SYNC.getWithMetadata('d:' + id, 'text');
      if (value === null) return reply(404, '', { 'X-Version': '0' });
      return reply(200, value, { 'X-Version': String(metadata?.ver ?? 1), 'Content-Type': 'application/json' });
    }

    if (req.method === 'PUT') {
      const token = req.headers.get('X-Token') ?? '';
      if (!TOKEN.test(token)) return reply(401, 'missing token');
      const len = Number(req.headers.get('Content-Length') ?? 0);
      if (len > MAX_BYTES) return reply(413, 'too large');
      const body = await req.text();
      if (body.length > MAX_BYTES) return reply(413, 'too large');
      if (!body) return reply(400, 'empty');

      const hash = await sha256Hex(token);
      const owner = await env.SYNC.get('a:' + id, 'text');
      if (owner === null) await env.SYNC.put('a:' + id, hash);
      else if (!same(owner, hash)) return reply(403, 'wrong token');

      const cur = await env.SYNC.getWithMetadata('d:' + id, 'text');
      const ver = cur.value === null ? 0 : Number(cur.metadata?.ver ?? 1);
      const want = req.headers.get('If-Match');
      if (want !== null && Number(want) !== ver) return reply(412, 'version changed', { 'X-Version': String(ver) });
      await env.SYNC.put('d:' + id, body, { metadata: { ver: ver + 1 } });
      return reply(200, 'ok', { 'X-Version': String(ver + 1) });
    }

    return reply(405, 'method not allowed');
  },
};
