import { describe, expect, it } from 'vitest';
import { viewMatrix } from './SphereView';

/** screen position (-1 … 1) of a direction, null if it is behind the viewer */
function project(m: Float32Array, [x, y, z]: number[]) {
  const c = [0, 1, 2, 3].map((r) => m[r] * x + m[r + 4] * y + m[r + 8] * z + m[r + 12]);
  return c[3] > 0 ? [c[0] / c[3], c[1] / c[3], c[2] / c[3]] : null;
}

describe('viewMatrix', () => {
  it('looks straight ahead (-z) by default', () => {
    const m = viewMatrix(0, 0, 90, 1);
    const p = project(m, [0, 0, -1])!;
    expect(p[0]).toBeCloseTo(0);
    expect(p[1]).toBeCloseTo(0);
    expect(Math.abs(p[2])).toBeLessThan(1);
    expect(project(m, [0, 0, 1])).toBeNull();
    expect(project(m, [0.5, 0.5, -1])![0]).toBeCloseTo(0.5); // right is right
    expect(project(m, [0.5, 0.5, -1])![1]).toBeCloseTo(0.5); // up is up
  });

  it('turns right and up with positive angles', () => {
    const right = project(viewMatrix(90, 0, 90, 1), [1, 0, 0])!;
    expect(right[0]).toBeCloseTo(0);
    expect(right[1]).toBeCloseTo(0);
    const up = project(viewMatrix(0, 45, 90, 1), [0, 1, -1])!;
    expect(up[0]).toBeCloseTo(0);
    expect(up[1]).toBeCloseTo(0);
    const both = project(viewMatrix(90, 45, 90, 1), [1, 1, 0])!;
    expect(both[0]).toBeCloseTo(0);
    expect(both[1]).toBeCloseTo(0);
  });
});
