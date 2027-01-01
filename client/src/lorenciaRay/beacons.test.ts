import { describe, expect, it, vi } from 'vitest';
import { collectBeacons, readBeacons } from './beacons';
import { hearths } from './hearth';
import type { LightEmitter } from '../lighting/mapObjectLights';

const { download, parse, rows } = vi.hoisted(() => ({
  download: vi.fn(),
  parse: vi.fn(),
  rows: vi.fn(),
}));
vi.mock('../common/utils', () => ({ downloadDataBytesBuffer: download }));
vi.mock('../common/terrain/parseTerrainObjects', () => ({ parseTerrainObjects: parse }));
vi.mock('../lighting/mapObjectLights', () => ({ lightEmittersFor: rows }));

const place = (id: number, x: number, y: number, z: number, angle = 0) => ({
  id,
  pos: { x: 100 * x, y: 100 * y, z: 100 * z },
  rot: { x: 0, y: 0, z: angle },
});
const emitter = (x: number, y: number, z: number): LightEmitter => ({
  offset: [x, y, z],
  terrain: { range: 4, color: [1, 0.6, 0.4] },
});

describe('Lorencia outdoor lights', () => {
  it('centres the street lamp on its glass after rotation, in right-handed metres', () => {
    const lamps = collectBeacons(
      [place(90, 143.07, 140.44, 0.55, 2160), place(90, 95.5, 125.5, 1.65, 2790)],
      () => [emitter(0, -62, 226)]
    );
    expect(lamps.map((l) => l.kind)).toEqual(['street', 'street']);
    expect(lamps[0].position[1]).toBeCloseTo(2.81);
    expect(lamps[0].position[2]).toBeCloseTo(-139.82);
    expect(lamps[1].position[0]).toBeCloseTo(94.88);
    expect(lamps[1].position[2]).toBeCloseTo(-125.5);
  });

  it('keeps both bridge lights except where a dedicated brazier is already present', () => {
    const {
      at: [x, y, z],
    } = hearths[2];
    const pair = () => [emitter(90, -200, 30), emitter(90, 200, 30)];
    expect(collectBeacons([place(80, 100, 125, 1.7)], pair)).toHaveLength(2);
    const lamps = collectBeacons([place(80, x - 0.9, 2 - z, y - 0.3)], pair);
    expect(lamps).toHaveLength(1);
    expect(lamps[0].kind).toBe('bridge');
    expect(lamps[0].position[2]).toBeCloseTo(z - 4);
  });

  it('skips candles, off-map records and invalid anchors', () => {
    const lamps = collectBeacons(
      [
        place(150, 122, 134, 2.75),
        place(51, -1.2, 40.96, 0),
        place(50, 100, 256, 1),
        place(52, 10, 20, NaN),
      ],
      () => [emitter(0, 0, 60)]
    );
    expect(lamps).toEqual([]);
  });

  it('retries a failed map read, then shares a successful load across captures', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      download.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValue(new Uint8Array(4));
      parse.mockReturnValue([place(50, 100.5, 69.5, 1.65), place(52, 34.5, 51.5, 1.77)]);
      rows.mockReturnValue([emitter(0, 0, 60)]);
      expect(await readBeacons()).toEqual([]);
      const [first, second] = await Promise.all([readBeacons(), readBeacons()]);
      expect(download).toHaveBeenCalledWith('World1/EncTerrain1.obj');
      expect(download).toHaveBeenCalledTimes(2);
      expect(parse).toHaveBeenCalledTimes(1);
      expect(rows).toHaveBeenCalledWith(0, 50);
      expect(first.map((l) => l.kind)).toEqual(['torch', 'fire']);
      expect(first).toBe(second);
    } finally {
      warning.mockRestore();
    }
  });
});
