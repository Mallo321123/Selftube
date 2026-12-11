import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { encodeMesh, equirectangular, parseProjection, type SphereMesh } from './projection.js';

// headers (ftyp + moov) of real YouTube files
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.init`, import.meta.url));

/** u/v of the vertex closest to a direction */
function uvAt(m: SphereMesh, dir: [number, number, number]): [number, number] {
  let best = -Infinity;
  let uv: [number, number] = [0, 0];
  for (let i = 0; i < m.vertices.length; i += 5) {
    const [x, y, z, u, v] = m.vertices.subarray(i, i + 5);
    const dot = (x * dir[0] + y * dir[1] + z * dir[2]) / Math.hypot(x, y, z);
    if (dot > best) [best, uv] = [dot, [u, v]];
  }
  return uv;
}
const range = (m: SphereMesh, o: number) => {
  const a = [...m.vertices].filter((_, i) => i % 5 === o);
  return [Math.min(...a), Math.max(...a)];
};

describe('parseProjection', () => {
  it('reads an equirectangular panorama', () => {
    const m = parseProjection(fixture('360-equirectangular'))!;
    const front = uvAt(m, [0, 0, -1]);
    expect(front[0]).toBeCloseTo(0.5);
    expect(front[1]).toBeCloseTo(0.5);
    expect(uvAt(m, [1, 0, 0])[0]).toBeCloseTo(0.75); // to the right
    expect(uvAt(m, [0, 1, 0])[1]).toBeCloseTo(0); // up = top of the frame
  });

  it('reads a packed mesh', () => {
    const m = parseProjection(fixture('360-mesh'))!;
    expect(m.vertices.length / 5).toBe(6402);
    expect(m.indices.length % 3).toBe(0);
    expect(Math.max(...m.indices)).toBe(6401);
    expect(range(m, 2)).toEqual([-1, 1]); // all around
    expect(uvAt(m, [0, 0, -1])).toEqual([0.5, 0.25]);
  });

  it('uses only the left eye of a 3D video', () => {
    const m = parseProjection(fixture('vr180-mesh'))!;
    const [min, max] = range(m, 3);
    expect(min).toBeCloseTo(0);
    expect(max).toBeCloseTo(0.5);
    expect(range(m, 2)[1]).toBeCloseTo(0); // front half only
  });

  it('ignores normal and broken files', () => {
    expect(parseProjection(new Uint8Array(0))).toBeNull();
    expect(parseProjection(fixture('360-mesh').subarray(0, 500))).toBeNull();
    const flat = Buffer.from(fixture('360-mesh'));
    flat.write('free', flat.indexOf('sv3d'), 'latin1');
    expect(parseProjection(flat)).toBeNull();
  });
});

it('encodes the mesh for the player', () => {
  const m = equirectangular(1);
  const b = encodeMesh(m);
  expect([b.readUInt32LE(0), b.readUInt32LE(4)]).toEqual([m.vertices.length / 5, m.indices.length]);
  expect(b.length).toBe(8 + m.vertices.byteLength + m.indices.byteLength);
  expect(range(m, 4)).toEqual([0, 0.5]); // top/bottom 3D: upper half
});
