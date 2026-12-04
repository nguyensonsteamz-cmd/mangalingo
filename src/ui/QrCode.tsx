import { useMemo } from 'react';
import { qrMatrix } from '@/modules/sync/qr';

/** A QR code as SVG. Always black on white with a quiet zone (scanners need that, whatever the app theme is). */
export function QrCode({ text, size = 176, label }: { text: string; size?: number; label: string }) {
  const m = useMemo(() => {
    try {
      return qrMatrix(text);
    } catch {
      return null;
    }
  }, [text]);
  if (!m) return null;
  const quiet = 4;
  const n = m.length + quiet * 2;
  let d = '';
  m.forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
    }),
  );
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className="rounded-lg" data-ml-sync-qr="">
      <rect width={n} height={n} fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}
