/** Client of the sync relay (worker/index.js). Plain fetch: GET reads, PUT writes with the token and an optional version check. */

export interface RelayFile {
  ver: number;
  text: string;
}

const url = (host: string, id: string) => `https://${host}/v1/${id}`;

async function guarded<T>(what: string, f: () => Promise<T>): Promise<T> {
  try {
    return await f();
  } catch (e) {
    if (e instanceof RelayError) throw e;
    throw new RelayError(`Không kết nối được máy chủ đồng bộ (${what}). Kiểm tra mạng rồi thử lại.`);
  }
}

export class RelayError extends Error {
  constructor(
    message: string,
    public status = 0,
  ) {
    super(message);
    this.name = 'RelayError';
  }
}

export async function relayGet(host: string, id: string, signal?: AbortSignal): Promise<RelayFile | null> {
  return guarded('đọc', async () => {
    const r = await fetch(url(host, id), { method: 'GET', cache: 'no-store', credentials: 'omit', signal });
    if (r.status === 404) return null;
    if (!r.ok) throw new RelayError(`Máy chủ đồng bộ trả lỗi ${r.status}.`, r.status);
    return { ver: Number(r.headers.get('X-Version') ?? 0), text: await r.text() };
  });
}

/** 'conflict' = somebody wrote after `ifMatch` was read: read again, merge, try again. */
export async function relayPut(host: string, id: string, token: string, text: string, ifMatch?: number, signal?: AbortSignal): Promise<'ok' | 'conflict'> {
  return guarded('ghi', async () => {
    const headers: Record<string, string> = { 'X-Token': token, 'Content-Type': 'text/plain' };
    if (ifMatch !== undefined) headers['If-Match'] = String(ifMatch);
    const r = await fetch(url(host, id), { method: 'PUT', headers, body: text, cache: 'no-store', credentials: 'omit', signal });
    if (r.status === 412) return 'conflict';
    if (r.status === 403) throw new RelayError('Mã đồng bộ này đang thuộc về dữ liệu khác (sai khóa ghi).', 403);
    if (!r.ok) throw new RelayError(`Máy chủ đồng bộ trả lỗi ${r.status}.`, r.status);
    return 'ok';
  });
}
