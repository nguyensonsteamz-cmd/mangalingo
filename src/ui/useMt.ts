import { useEffect, useState } from 'react';
import type { Settings } from '@/shared/settings';
import { getTranslator, googleActive, machineTranslate, mtAvailability, translatorReady } from '@/translation/chrome-mt';
import { describeActive } from '@/translation/mt-providers';

export interface MtOptions {
  /**
   * An extra (a cross-check under a dictionary meaning, the translation of an example sentence): with Google Translate (web) selected
   * it is NOT requested by itself, because a page of them is a burst of requests and Google then refuses all of them. It is requested
   * when `force` is true (the user asked for it).
   */
  optional?: boolean;
  force?: boolean;
}

/**
 * Machine-translates a short text (a word, a definition) with the translator the user selected (Google Translate web, or the device's
 * own translator) when the translation mode is "machine". Returns undefined while pending, null when unavailable.
 * Starts the one-time model download only if the user has just clicked (Chrome requires a gesture);
 * otherwise waits for a download started elsewhere (preload, "Tải mô hình dịch" button).
 */
export function useMt(text: string | undefined, s: Settings, always = false, opts: MtOptions = {}): string | null | undefined {
  // `always`: translate whatever the translation mode is (example sentences) unless the reader wants English only
  const on = (always ? s.reading.targetLanguage !== 'en' : s.reading.translationMode === 'machine') && !!text?.trim();
  const [out, setOut] = useState<string | null | undefined>(on ? undefined : null);
  const { optional = false, force = false } = opts;
  useEffect(() => {
    if (!on) {
      setOut(null);
      return;
    }
    let alive = true;
    setOut(undefined);
    const run = () =>
      void mtAvailability().then((a) => {
        if (!alive) return;
        if (a === 'unsupported' || a === 'unavailable') return setOut(null);
        if (a === 'downloadable' && (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive) {
          void getTranslator().catch(() => {});
        }
        (a === 'available' ? Promise.resolve() : translatorReady())
          .then(() => machineTranslate(text!))
          .then(
            (r) => alive && setOut(r),
            () => alive && setOut(null),
          );
      });
    if (optional && !force) {
      void googleActive().then((g) => {
        if (!alive) return;
        if (g) setOut(null);
        else run();
      });
    } else run();
    return () => {
      alive = false;
    };
  }, [text, on, optional, force]);
  return on ? out : null;
}

/** The translator that answers right now (so the screen never claims "on your device" while Google Translate is selected). */
export function useActiveTranslator(): { label: string; google: boolean; local: boolean } {
  const [v, setV] = useState({ label: 'Dịch máy', google: false, local: true });
  useEffect(() => {
    let alive = true;
    void describeActive().then((d) => alive && setV({ label: d.label, google: d.id === 'google-web', local: d.local }));
    return () => {
      alive = false;
    };
  }, []);
  return v;
}
