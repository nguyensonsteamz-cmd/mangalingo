import { describe, expect, it } from 'vitest';
import { formatBits, qrDecode, qrMatrix } from '@/modules/sync/qr';
import { DEFAULT_RELAY_HOST, buildSyncCode, newKey, parseSyncCode, syncLink } from '@/modules/sync';

describe('qr encoder', () => {
  it('format information for level L / mask 0 is the standard 0x77C4', () => {
    expect(formatBits(0)).toBe(0x77c4);
  });

  it('reads back what it wrote (data placement, mask and Reed-Solomon agree) for every size', () => {
    for (const text of ['hi', 'a'.repeat(20), 'b'.repeat(40), 'c'.repeat(70), 'd'.repeat(100), 'lingolens://sync?k=' + 'x'.repeat(43)]) {
      const m = qrMatrix(text);
      expect(qrDecode(m)).toBe(text);
    }
  });

  it('has the finder patterns, the timing lines and the dark module', () => {
    const m = qrMatrix('lingolens://sync?k=' + 'A'.repeat(43));
    const n = m.length;
    expect(n).toBe(33); // version 4
    for (const [x0, y0] of [[0, 0], [n - 7, 0], [0, n - 7]]) {
      expect(m[y0][x0]).toBe(true);
      expect(m[y0 + 3][x0 + 3]).toBe(true);
      expect(m[y0 + 1][x0 + 1]).toBe(false);
      expect(m[y0 + 6][x0 + 6]).toBe(true);
    }
    expect(m[6][8]).toBe(true);
    expect(m[6][9]).toBe(false);
    expect(m[n - 8][8]).toBe(true);
  });

  it('refuses text that does not fit', () => {
    expect(() => qrMatrix('z'.repeat(200))).toThrow();
  });
});

describe('pairing link', () => {
  it('round-trips with the default host and fits a QR code', () => {
    const c = { host: DEFAULT_RELAY_HOST, key: newKey() };
    const link = syncLink(c);
    expect(link.startsWith('lingolens://sync?k=')).toBe(true);
    expect(link).not.toContain('~');
    expect(parseSyncCode(link)?.key).toEqual(c.key);
    expect(parseSyncCode(link)?.host).toBe(DEFAULT_RELAY_HOST);
    expect(qrDecode(qrMatrix(link))).toBe(link);
    expect(parseSyncCode(buildSyncCode(c))?.key).toEqual(c.key);
  });

  it('keeps a custom host and rejects junk', () => {
    const c = { host: 'relay.example.dev', key: newKey() };
    expect(parseSyncCode(syncLink(c))?.host).toBe('relay.example.dev');
    expect(parseSyncCode('lingolens://sync?k=short')).toBeNull();
    expect(parseSyncCode('lingolens://vocab')).toBeNull();
  });
});
