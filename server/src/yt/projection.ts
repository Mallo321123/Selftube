// 360°/VR180 videos. The picture is a panorama or an arbitrary texture; how it
// is wrapped around the viewer is described in the MP4 header (Google's
// "Spherical Video V2": st3d + sv3d boxes). Either it is a plain
// equirectangular panorama, or – for nearly all newer videos – a 3D mesh with
// texture coordinates. Both are turned into one triangle mesh for the player.

import { inflateRawSync } from 'node:zlib';

export interface SphereMesh {
  /** x, y, z, u, v per vertex: viewer at the origin looking along -z, y up; u/v from the top left of the frame */
  vertices: Float32Array;
  /** triangle list */
  indices: Uint16Array;
}

interface Box {
  type: string;
  body: Buffer;
}

function* boxes(buf: Buffer): Generator<Box> {
  let off = 0;
  while (off + 8 <= buf.length) {
    const size = buf.readUInt32BE(off);
    if (size < 8 || off + size > buf.length) return;
    yield { type: buf.toString('latin1', off + 4, off + 8), body: buf.subarray(off + 8, off + size) };
    off += size;
  }
}
const child = (buf: Buffer | undefined, type: string) => buf && [...boxes(buf)].find((b) => b.type === type)?.body;

/** The sample description of the video track, where the projection boxes live. */
function videoSampleEntry(init: Buffer): Buffer | undefined {
  for (const trak of boxes(child(init, 'moov') ?? Buffer.alloc(0))) {
    if (trak.type !== 'trak') continue;
    const stsd = ['mdia', 'minf', 'stbl', 'stsd'].reduce<Buffer | undefined>((b, t) => child(b, t), trak.body);
    for (const entry of boxes(stsd?.subarray(8) ?? Buffer.alloc(0))) {
      const inner = entry.body.subarray(78); // fixed part of a VisualSampleEntry
      if (child(inner, 'sv3d')) return inner;
    }
  }
}

/** Both eyes share one frame in 3D videos – use the left one. Input v counts from the bottom. */
function leftEye(stereo: number, u: number, v: number): [number, number] {
  if (stereo === 1) return [u, 0.5 - v / 2]; // top/bottom
  if (stereo === 2) return [u / 2, 1 - v]; // left/right
  return [u, 1 - v];
}

export function parseProjection(initSegment: Uint8Array): SphereMesh | null {
  const entry = videoSampleEntry(Buffer.from(initSegment.buffer, initSegment.byteOffset, initSegment.byteLength));
  const proj = child(child(entry, 'sv3d'), 'proj');
  if (!proj) return null;
  const stereo = child(entry, 'st3d')?.[4] ?? 0;
  const equi = child(proj, 'equi');
  if (equi) {
    const [top, bottom, left, right] = [4, 8, 12, 16].map((o) => equi.readUInt32BE(o) / 2 ** 32);
    return equirectangular(stereo, { top, bottom, left, right });
  }
  const mesh = child(proj, 'mshp') ?? child(proj, 'ytmp');
  return mesh ? parseMesh(mesh, stereo) : null;
}

export function equirectangular(stereo: number, crop = { top: 0, bottom: 0, left: 0, right: 0 }): SphereMesh {
  const cols = 96;
  const rows = 48;
  const vertices = new Float32Array((cols + 1) * (rows + 1) * 5);
  const indices = new Uint16Array(cols * rows * 6);
  let i = 0;
  let k = 0;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const lon = (crop.left + (c / cols) * (1 - crop.left - crop.right) - 0.5) * 2 * Math.PI;
      const lat = (0.5 - crop.top - (r / rows) * (1 - crop.top - crop.bottom)) * Math.PI;
      vertices.set([Math.cos(lat) * Math.sin(lon), Math.sin(lat), -Math.cos(lat) * Math.cos(lon), ...leftEye(stereo, c / cols, 1 - r / rows)], i);
      i += 5;
      if (r < rows && c < cols) {
        const a = r * (cols + 1) + c;
        indices.set([a, a + 1, a + cols + 1, a + 1, a + cols + 2, a + cols + 1], k);
        k += 6;
      }
    }
  }
  return { vertices, indices };
}

const MAX_MESH_BYTES = 16 * 1024 * 1024;

function parseMesh(box: Buffer, stereo: number): SphereMesh | null {
  const encoding = box.toString('latin1', 8, 12);
  const data = encoding === 'dfl8' ? inflateRawSync(box.subarray(12), { maxOutputLength: MAX_MESH_BYTES }) : encoding === 'raw ' ? box.subarray(12) : null;
  // a second mesh would be for the right eye
  const mesh = data && child(data, 'mesh');
  if (!mesh) return null;

  const coordCount = mesh.readUInt32BE(0);
  const coord = (n: number) => {
    if (n < 0 || n >= coordCount) throw new Error('invalid mesh');
    return mesh.readFloatBE(4 + n * 4);
  };
  const vertexCount = mesh.readUInt32BE(4 + coordCount * 4);
  if (vertexCount > 65535) return null;

  // indices are packed as zigzag-encoded differences with just enough bits
  let pos = (8 + coordCount * 4) * 8;
  const bits = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++, pos++) v = v * 2 + ((mesh.readUInt8(pos >> 3) >> (7 - (pos & 7))) & 1);
    return v;
  };
  const delta = (n: number) => {
    const v = bits(n);
    return v & 1 ? -(v + 1) / 2 : v / 2;
  };
  const align = () => (pos = Math.ceil(pos / 8) * 8);

  const vertices = new Float32Array(vertexCount * 5);
  const coordBits = Math.ceil(Math.log2(coordCount * 2));
  const at = [0, 0, 0, 0, 0];
  for (let i = 0; i < vertexCount; i++) {
    const [x, y, z, u, v] = at.map((_, j) => coord((at[j] += delta(coordBits))));
    vertices.set([x, y, z, ...leftEye(stereo, u, v)], i * 5);
  }
  align();

  const triangles: number[] = [];
  const vertexBits = Math.ceil(Math.log2(vertexCount * 2));
  for (let lists = bits(32); lists > 0; lists--) {
    bits(8); // texture ID, always the video
    const mode = bits(8); // 0 = triangles, 1 = strip, 2 = fan
    const count = bits(32);
    const list: number[] = [];
    let n = 0;
    for (let i = 0; i < count; i++) {
      n += delta(vertexBits);
      if (n < 0 || n >= vertexCount) throw new Error('invalid mesh');
      list.push(n);
    }
    align();
    for (let i = 2; i < count; i += mode === 0 ? 3 : 1) {
      const [a, b, c] = mode === 2 ? [list[0], list[i - 1], list[i]] : [list[i - 2], list[i - 1], list[i]];
      if (a !== b && b !== c && a !== c) triangles.push(a, b, c); // strips are joined by empty triangles
    }
  }
  return { vertices, indices: Uint16Array.from(triangles) };
}

/** Compact form for the player: vertex count, index count (uint32), vertices, indices – little endian. */
export function encodeMesh(m: SphereMesh): Buffer {
  return Buffer.concat([
    Buffer.from(Uint32Array.of(m.vertices.length / 5, m.indices.length).buffer),
    Buffer.from(m.vertices.buffer, m.vertices.byteOffset, m.vertices.byteLength),
    Buffer.from(m.indices.buffer, m.indices.byteOffset, m.indices.byteLength),
  ]);
}
