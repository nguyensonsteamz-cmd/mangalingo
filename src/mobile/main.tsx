// The chrome.* shim and the in-page router must be installed before the UI modules load.
import './shim';
import './translator-shim';
import './engine';
import { createRoot } from 'react-dom/client';
import '@/ui/styles.css';
import { installGlassMotion } from '@/ui/motion';
import { installReaderBridge } from './reader-install';
import { App } from './App';
import { startWidgetAutoSync } from './WidgetCard';
import { startAppThemeSync } from './app-theme';
import { SidePanel } from '@/sidepanel/SidePanel';
import { send } from '@/shared/messages';
import { chromeLocal } from '@/storage/kv';
import { vocabStore } from '@/ui/VocabManager';
import { CODE_KEY, parseSyncCode, setSyncCode, startVocabSync } from '@/modules/sync';
import { widgetRelay } from './ios';
import { WIDGET_ORDER_EVENT } from './widget';

installGlassMotion();

/** Notebook sync (see SyncPanel): runs in every web view of the app, and tells the native widget the code whenever it changes. */
function startSync() {
  const kv = chromeLocal();
  const tell = () => void kv.get<string>(CODE_KEY).then((c) => widgetRelay(c ?? null).then(() => window.dispatchEvent(new Event(WIDGET_ORDER_EVENT)))); // then the words go to the widget's file
  tell();
  kv.onChange((c) => {
    if (CODE_KEY in c) tell();
  });
  startVocabSync(kv, vocabStore);
}
document.documentElement.dataset.app = 'mobile'; // edge-to-edge layout rules in styles.css

// The Web Reader's sidebar: the same page, opened by the native Reader in a second web view at #reader-sidebar. It shows only the
// extension's sidebar (Dịch / Từ vựng / Ngữ pháp / Ngữ cảnh / Đã lưu / Ghi chú) and receives its content from the native side.
if (location.hash.startsWith('#reader-sidebar')) {
  document.documentElement.dataset.readerSidebar = '1'; // follows the phone's light / dark mode (see applyPageTheme)
  const g = globalThis as { __mlSidebar?: (p: unknown) => Promise<unknown>; __mlSidebarTab?: (t: string) => void; __mlNextSidebarTab?: string };
  g.__mlSidebar = (payload) => send({ type: 'sidebar:push', payload: payload as never });
  g.__mlSidebarTab = (t) => {
    g.__mlNextSidebarTab = t;
    window.dispatchEvent(new Event('ml-sidebar-tab'));
  };
  createRoot(document.getElementById('root')!).render(<SidePanel />);
  startSync();
  startWidgetAutoSync(); // words saved here (Lưu, Đã lưu, Ghi chú) reach the widget even while the main page is covered
} else {
  startSync();
  installReaderBridge(); // the in-app Web Reader asks this page's engine to translate
  start();
}

/** A pairing QR code opened with the Camera: the app opens with lingolens://sync?k=… and the native side hands the key to this page. */
function joinFromLink() {
  const g = globalThis as { __mlPendingSync?: { k?: string; h?: string } };
  const p = g.__mlPendingSync;
  if (!p?.k) return;
  delete g.__mlPendingSync;
  const code = parseSyncCode(`lingolens://sync?k=${encodeURIComponent(p.k)}${p.h ? `&h=${encodeURIComponent(p.h)}` : ''}`);
  if (code) void setSyncCode(chromeLocal(), code); // sync starts by itself (see startVocabSync) and the widget is told (see startSync)
}

function start() {
  window.addEventListener('ml-sync-link', joinFromLink);
  joinFromLink();

  createRoot(document.getElementById('root')!).render(<App />);
  startAppThemeSync(); // the Web Reader takes the same theme as the app
}
