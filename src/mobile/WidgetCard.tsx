import { useCallback, useEffect, useState } from 'react';
import { VOCAB_KEY } from '@/storage/vocab-store';
import { backfillVocab, vocabStore } from '@/ui/VocabManager';
import { chromeLocal } from '@/storage/kv';
import { clearSync } from '@/modules/sync';
import { copyText, iosBridge, widgetDisconnect, widgetStatus, widgetSync, type WidgetStatus } from './ios';
import { WIDGET_ORDER_EVENT, getWidgetInterval, getWidgetOrder, getWidgetTheme, pasteText, widgetWords } from './widget';

/**
 * Keeps the widget's data fresh: the saved words are sent to the app shell at start, whenever the notebook changes (debounced) and
 * whenever the app comes back to the screen. The shell uploads them (encrypted) when the sync is connected and asks the widget to reload;
 * an unchanged list is not uploaded again, so extra calls cost nothing. Runs in EVERY web view of the app: words saved in the Web
 * Reader's sidebar (a second web view) did not reach the main page's listener while the Reader covered it, so they were never sent.
 * Only on the iPhone app. Returns a stop function.
 */
export function startWidgetAutoSync(): () => void {
  if (!iosBridge()) return () => {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The list goes out at once. Filling in pronunciation / part of speech for older words runs on its own: it may ask a translator,
  // and waiting for it held back every later upload when that request never finished. When it fills something in, the notebook
  // changes and the list is sent again.
  const push = () => void vocabStore.list().then((l) => widgetSync(widgetWords(l), getWidgetOrder(), getWidgetTheme(), getWidgetInterval())).catch(() => {});
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(push, 1500);
  };
  push();
  void backfillVocab();
  window.addEventListener(WIDGET_ORDER_EVENT, push);
  const on = (changes: Record<string, unknown>, area: string) => {
    if (area === 'local' && VOCAB_KEY in changes) later();
  };
  const onVisible = () => {
    if (document.visibilityState === 'visible') later();
  };
  chrome.storage.onChanged.addListener(on);
  document.addEventListener('visibilitychange', onVisible);
  return () => {
    clearTimeout(timer);
    chrome.storage.onChanged.removeListener(on);
    document.removeEventListener('visibilitychange', onVisible);
    window.removeEventListener(WIDGET_ORDER_EVENT, push);
  };
}

export function useWidgetSync() {
  useEffect(() => startWidgetAutoSync(), []);
}

const btnCls = 'ml-press rounded-full bg-text/[0.07] px-3 py-1.5 text-[12.5px] font-semibold text-muted';
const primaryCls = 'ml-btn-primary ml-press rounded-full px-4 py-2 text-[13.5px] font-semibold';

const Step = ({ done, children }: { done: boolean; children: React.ReactNode }) => (
  <li className="flex gap-2 text-[12.5px] leading-snug">
    <span className="w-5 shrink-0 text-center">{done ? '✅' : '⬜'}</span>
    <span className={done ? 'text-muted' : 'text-text'}>{children}</span>
  </li>
);

/**
 * Home-screen card for the widget. The widget reads the same encrypted notebook the sync relay holds, so the set-up is: turn on the
 * notebook sync (Sổ từ → Đồng bộ giữa các thiết bị, no login), add the widget and paste the sync code once.
 */
export function WidgetCard() {
  const [st, setSt] = useState<WidgetStatus | null | 'loading'>('loading');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => setSt(await widgetStatus()), []);
  const sync = useCallback(async () => {
    void backfillVocab(); // never waited for (see useWidgetSync)
    const l = await vocabStore.list();
    const r = await widgetSync(widgetWords(l), getWidgetOrder(), getWidgetTheme(), getWidgetInterval()); // uploads when connected
    await refresh();
    return r;
  }, [refresh]);

  useEffect(() => {
    void sync();
  }, [sync]);

  const status = st === 'loading' ? null : st;
  const connected = !!status?.cloud;
  const linked = !!status?.linked;

  // while the widget has not got the sync code yet, look again every few seconds (the app can see the widgets on the Home Screen)
  useEffect(() => {
    if (!connected || linked) return;
    const t = setInterval(() => void refresh(), 4000);
    return () => clearInterval(t);
  }, [connected, linked, refresh]);

  if (!iosBridge()) return null;

  return (
    <div className="ml-glass-card rounded-[24px] px-4 py-3.5" data-ml-widget-card="">
      <div className="flex items-center gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-accent/15 text-[22px]">🔤</span>
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-bold">Widget từ vựng</span>
          <span className="block text-[12.5px] leading-snug text-muted">Một từ đã lưu hiện trên màn hình chính, đổi mỗi giờ. Bấm mũi tên trên widget để sang từ khác ngay.</span>
        </span>
      </div>

      {status?.ok && (
        <div className="mt-2 text-[12px] font-semibold" data-ml-widget-verdict="group">
          ✅ Widget tự đọc được sổ từ (không cần cài đặt gì thêm).
        </div>
      )}

      {!connected && (
        <div className="mt-3 space-y-2.5" data-ml-widget-connect="">
          <div className="text-[12.5px] leading-snug text-muted">
            Widget lấy từ qua chức năng <b>đồng bộ sổ từ</b> (không cần tài khoản hay đăng nhập). Bật đồng bộ trước, rồi quay lại đây để thêm widget.
          </div>
          <button
            type="button"
            className={primaryCls + ' w-full'}
            onClick={() => {
              location.hash = '#vocab';
            }}
            data-ml-widget-start=""
          >
            Mở Sổ từ để bật đồng bộ
          </button>
        </div>
      )}

      {connected && (
        <div className="mt-3 space-y-2" data-ml-widget-connected="">
          <ol className="space-y-1.5">
            <Step done>Đồng bộ sổ từ đã bật. {status?.last}</Step>
            <Step done={(status?.widgets ?? 0) > 0}>
              Thêm widget: giữ màn hình chính → dấu <b>+</b> → LingoLens → <b>Thêm tiện ích</b>.
              {(status?.widgets ?? 0) > 0 ? ` (đã thấy ${status?.widgets} widget)` : ''}
            </Step>
            <Step done={linked}>
              Giữ widget → <b>Chỉnh sửa widget</b> → dán vào ô <b>Mã đồng bộ</b>. {linked ? 'Widget đã nhận mã.' : 'Đang chờ…'}
            </Step>
          </ol>
          {linked ? (
            <div className="rounded-xl bg-ok/10 px-3 py-2 text-[12.5px] font-semibold text-ok" data-ml-widget-done="">
              🎉 Xong! Từ giờ widget tự đổi khi bạn lưu từ mới.
            </div>
          ) : (
            <button
              type="button"
              className={primaryCls}
              data-ml-widget-copy-code=""
              onClick={async () => setMsg(status?.code && (await copyText(status.code)) ? 'Đã chép mã đồng bộ. Dán vào ô “Mã đồng bộ” của widget.' : 'Không chép được.')}
            >
              Chép mã đồng bộ
            </button>
          )}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btnCls}
              disabled={busy}
              data-ml-widget-sync-now=""
              onClick={async () => {
                setBusy(true);
                const r = await sync();
                setMsg(r.cloud === 'ok' ? 'Đã đồng bộ.' : r.cloud);
                setBusy(false);
              }}
            >
              {busy ? 'Đang gửi…' : 'Đồng bộ ngay'}
            </button>
            <button type="button" className={btnCls} onClick={async () => setMsg(status?.code && (await copyText(status.code)) ? 'Đã chép mã đồng bộ.' : 'Không chép được.')}>
              Chép mã
            </button>
            <button
              type="button"
              className={btnCls}
              onClick={async () => {
                await clearSync(chromeLocal()); // switches the notebook sync off on this phone (the words stay)
                setSt(await widgetDisconnect());
                setMsg('Đã tắt đồng bộ trên máy này. Sổ từ vẫn giữ nguyên.');
              }}
            >
              Tắt đồng bộ
            </button>
          </div>
        </div>
      )}

      {msg && (
        <div className="mt-2 text-[12px] leading-snug text-muted" role="status" data-ml-widget-msg="">
          {msg}
        </div>
      )}

      <details className="mt-2 text-[11px] text-subtle">
        <summary>Cách dự phòng và chi tiết kỹ thuật</summary>
        <div className="mt-1.5 space-y-1.5">
          <div className="leading-snug text-muted">Không muốn dùng đồng bộ: bấm nút dưới, rồi giữ widget → Chỉnh sửa widget → dán vào ô “Danh sách từ (cách dự phòng)”. Phải chép và dán lại khi sổ từ đổi nhiều.</div>
          <button
            type="button"
            className={btnCls}
            data-ml-widget-copy=""
            onClick={async () => {
              const words = widgetWords(await vocabStore.list());
              if (!words.length) return setMsg('Chưa có từ nào để chép: hãy lưu vài từ trước.');
              const ok = await copyText(pasteText(words));
              setMsg(ok ? `Đã chép ${Math.min(words.length, 150)} từ. Dán vào ô “Danh sách từ”.` : 'Không chép được.');
            }}
          >
            Chép danh sách (cách dự phòng)
          </button>
          <pre className="whitespace-pre-wrap rounded-xl bg-text/[0.05] p-2 leading-snug text-muted" data-ml-widget-status="">
            {st === 'loading' ? 'Đang kiểm tra…' : st ? st.text : 'Không có cầu nối với ứng dụng iPhone.'}
          </pre>
        </div>
      </details>
    </div>
  );
}
