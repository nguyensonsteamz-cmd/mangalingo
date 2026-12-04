/** "Đồng bộ sổ từ": one sync code shared by the iPhone app and the Chrome extension. No account, no login. */
import { useEffect, useState } from 'react';
import { chromeLocal } from '@/storage/kv';
import { Button, Notice } from './components';
import { CopyButton } from './CopyButton';
import { QrCode } from './QrCode';
import { vocabStore } from './VocabManager';
import {
  CODE_KEY,
  DEFAULT_RELAY_HOST,
  STATUS_KEY,
  buildSyncCode,
  clearSync,
  getSyncCode,
  getSyncStatus,
  newKey,
  parseSyncCode,
  syncLink,
  setSyncCode,
  syncNow,
  validHost,
  type SyncStatus,
} from '@/modules/sync';

const kv = chromeLocal();
const pad = (n: number) => String(n).padStart(2, '0');
const when = (t: number) => {
  const d = new Date(t);
  return `${pad(d.getHours())}:${pad(d.getMinutes())} ${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
};

export function SyncPanel() {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState<string | null>(null);
  const [status, setStatus] = useState<SyncStatus | undefined>();
  const [input, setInput] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const link = (() => {
    const c = code ? parseSyncCode(code) : null;
    return c ? syncLink(c) : null;
  })();

  useEffect(() => {
    const load = () => {
      void getSyncCode(kv).then((c) => setCode(c ? buildSyncCode(c) : null));
      void getSyncStatus(kv).then(setStatus);
    };
    load();
    return kv.onChange((c) => {
      if (CODE_KEY in c || STATUS_KEY in c) load();
    });
  }, []);

  const run = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const st = await syncNow(kv, vocabStore);
      setStatus(st ?? undefined);
    } finally {
      setBusy(false);
    }
  };

  const create = async () => {
    if (!validHost(DEFAULT_RELAY_HOST) || DEFAULT_RELAY_HOST.endsWith('.invalid')) {
      setMsg('Bản này chưa có máy chủ đồng bộ được cấu hình.');
      return;
    }
    await setSyncCode(kv, { host: DEFAULT_RELAY_HOST, key: newKey() });
    void run();
  };

  const join = async () => {
    const parsed = parseSyncCode(input);
    if (!parsed) {
      setMsg('Mã không hợp lệ. Hãy dán nguyên văn mã (LL2~…) hoặc liên kết (lingolens://sync?…) từ thiết bị kia.');
      return;
    }
    await setSyncCode(kv, parsed);
    setInput('');
    void run();
  };

  return (
    <div className="ml-glass-card rounded-xl px-3 py-2" data-ml-sync="">
      <button type="button" className="ml-focus flex w-full items-center gap-2 text-left text-[13px] font-semibold text-text" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span aria-hidden="true">🔄</span> Đồng bộ giữa các thiết bị
        <span className="ml-auto text-[11.5px] font-normal text-muted" data-ml-sync-state="">
          {!code ? 'Tắt' : status ? (status.ok ? `Đã đồng bộ ${when(status.at)}` : 'Lỗi') : 'Đang chờ…'}
        </span>
      </button>
      {open && (
        <div className="mt-2 space-y-2 text-[12.5px] text-muted">
          {!code ? (
            <>
              <div>Dùng chung sổ từ giữa app iPhone và tiện ích Chrome bằng một mã, không cần tài khoản hay đăng nhập. Dữ liệu được mã hóa trên máy trước khi gửi đi.</div>
              <Button variant="primary" size="sm" onClick={() => void create()} data-ml-sync-create="">
                Bật đồng bộ (tạo mã mới)
              </Button>
              <div className="pt-1">Đã có mã từ thiết bị khác?</div>
              <div className="flex items-center gap-1.5">
                <input
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder="Dán mã LL2~… hoặc liên kết"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  className="ml-focus ml-glass-field h-8 min-w-0 flex-1 rounded-full px-3 text-[12.5px] text-text placeholder:text-subtle"
                  data-ml-sync-input=""
                />
                <Button size="sm" onClick={() => void join()} disabled={!input.trim()} data-ml-sync-join="">
                  Nối
                </Button>
              </div>
            </>
          ) : (
            <>
              {status && !status.ok && <Notice tone="warn">{status.error}</Notice>}
              {status?.ok && (
                <div>
                  Sổ từ có {status.count} từ, đồng bộ lúc {when(status.at)}. Từ thêm, sửa hoặc xóa trên một máy sẽ tự sang máy kia sau vài giây.
                </div>
              )}
              <div className="flex items-center gap-1.5">
                <code className="min-w-0 flex-1 truncate rounded-md bg-text/[0.06] px-2 py-1 text-[11px] text-text" data-ml-sync-code="">
                  {code}
                </code>
                <CopyButton text={code} label="Sao chép mã" />
              </div>
              {link && (
                <div className="flex flex-col items-center gap-1.5 py-1" data-ml-sync-qr-box="">
                  <QrCode text={link} label="Mã QR để nối iPhone" />
                  <div className="text-center text-[11.5px]">Trên iPhone: mở <b>Camera</b>, quét mã này, bấm vào thông báo hiện ra. LingoLens tự mở và nối sổ từ.</div>
                </div>
              )}
              <div>Trên máy tính, dán mã ở trên vào ô “Nối”. Giữ mã riêng tư: ai có mã (hoặc ảnh QR) đọc được sổ từ.</div>
              <div className="flex gap-1.5">
                <Button size="sm" onClick={() => void run()} disabled={busy} data-ml-sync-now="">
                  {busy ? 'Đang đồng bộ…' : 'Đồng bộ ngay'}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  onClick={() => {
                    if (confirm('Tắt đồng bộ trên máy này? Sổ từ trên máy vẫn giữ nguyên; dữ liệu đã gửi lên máy chủ không bị xóa.')) void clearSync(kv);
                  }}
                  data-ml-sync-off=""
                >
                  Tắt đồng bộ
                </Button>
              </div>
            </>
          )}
          {msg && <Notice tone="warn">{msg}</Notice>}
        </div>
      )}
    </div>
  );
}
