import { useEffect, useRef, useState, type RefObject } from 'react';

// 360°/VR180 videos: draws the video onto the mesh from the server and looks
// at it from the inside. Plain WebGL – it is one textured mesh.

const VERTEX = `
attribute vec3 pos; attribute vec2 uv; uniform mat4 view; varying vec2 tex;
void main() { tex = uv; gl_Position = view * vec4(pos, 1.0); }`;
const FRAGMENT = `
precision mediump float; varying vec2 tex; uniform sampler2D frame;
void main() { gl_FragColor = vec4(texture2D(frame, tex).rgb, 1.0); }`;

const MIN_FOV = 30;
const MAX_FOV = 100;
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

let maxTexture: number | undefined;
/** Largest video width the graphics card can show on a sphere (0 = no WebGL). */
export function maxSphereWidth(): number {
  if (maxTexture == null) {
    const gl = document.createElement('canvas').getContext('webgl');
    maxTexture = gl ? (gl.getParameter(gl.MAX_TEXTURE_SIZE) as number) : 0;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return maxTexture;
}

/** Projection × rotation for a viewer in the centre; angles in degrees, column-major. */
export function viewMatrix(yaw: number, pitch: number, fov: number, aspect: number): Float32Array {
  const rad = Math.PI / 180;
  const [sy, cy, sp, cp] = [Math.sin(yaw * rad), Math.cos(yaw * rad), Math.sin(pitch * rad), Math.cos(pitch * rad)];
  const f = 1 / Math.tan((fov * rad) / 2);
  const [near, far] = [0.01, 10];
  const a = (far + near) / (near - far);
  const b = (2 * far * near) / (near - far);
  // rows of the rotation: right, up, backwards
  const r = [cy, 0, sy];
  const u = [-sy * sp, cp, cy * sp];
  const n = [-sy * cp, -sp, cy * cp];
  const m = new Float32Array(16);
  for (let i = 0; i < 3; i++) {
    m[i * 4] = (r[i] * f) / aspect;
    m[i * 4 + 1] = u[i] * f;
    m[i * 4 + 2] = n[i] * a;
    m[i * 4 + 3] = -n[i];
  }
  m[14] = b;
  return m;
}

interface Mesh {
  vertices: Float32Array;
  indices: Uint16Array;
  /** VR180: there is nothing behind the viewer */
  half: boolean;
}

async function loadMesh(videoId: string): Promise<Mesh> {
  const res = await fetch(`/api/videos/${videoId}/projection`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = await res.arrayBuffer();
  const [vertexCount, indexCount] = new Uint32Array(buf, 0, 2);
  const vertices = new Float32Array(buf, 8, vertexCount * 5);
  const indices = new Uint16Array(buf, 8 + vertexCount * 20, indexCount);
  let half = true;
  for (let i = 2; i < vertices.length && half; i += 5) half = vertices[i] < 0.01;
  return { vertices, indices, half };
}

function createRenderer(canvas: HTMLCanvasElement, mesh: Mesh) {
  const gl = canvas.getContext('webgl', { alpha: true, antialias: false });
  if (!gl) return null;
  const program = gl.createProgram()!;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    gl.attachShader(program, s);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, mesh.vertices, gl.STATIC_DRAW);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
  for (const [name, size, offset] of [['pos', 3, 0], ['uv', 2, 12]] as const) {
    const loc = gl.getAttribLocation(program, name);
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 20, offset);
  }
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.LINEAR);
  for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
  const view = gl.getUniformLocation(program, 'view');
  return {
    frame: (v: HTMLVideoElement) => gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v),
    draw(matrix: Float32Array) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniformMatrix4fv(view, false, matrix);
      gl.drawElements(gl.TRIANGLES, mesh.indices.length, gl.UNSIGNED_SHORT, 0);
    },
    destroy: () => gl.getExtension('WEBGL_lose_context')?.loseContext(),
  };
}

interface Props {
  videoId: string;
  videoRef: RefObject<HTMLVideoElement | null>;
  onClick: () => void;
  onDoubleClick: () => void;
}

export function SphereView({ videoId, videoRef, onClick, onDoubleClick }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const [hint, setHint] = useState(true);
  const [failed, setFailed] = useState(false);
  const moved = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current!;
    const video = videoRef.current!;
    const cam = { yaw: 0, pitch: 0, fov: 75 };
    const keys = new Set<string>();
    const pointers = new Map<number, { x: number; y: number }>();
    let half = false;
    let renderer: ReturnType<typeof createRenderer> = null;
    let newFrame = true;
    let dirty = true;
    let shown = false; // a first frame is on the canvas
    let raf = 0;
    let callback = 0;
    let last = 0;
    let cancelled = false;

    const turn = (yaw: number, pitch: number, zoom = 1) => {
      cam.fov = clamp(cam.fov * zoom, MIN_FOV, MAX_FOV);
      let maxPitch = 90;
      cam.yaw += yaw;
      if (half) {
        // keep the black back half out of view
        const aspect = canvas.width / canvas.height || 16 / 9;
        const hfov = (Math.atan(Math.tan((cam.fov * Math.PI) / 360) * aspect) * 360) / Math.PI;
        const maxYaw = Math.max(0, 90 - hfov / 2);
        cam.yaw = clamp(cam.yaw, -maxYaw, maxYaw);
        maxPitch = Math.max(0, 90 - cam.fov / 2);
      }
      cam.pitch = clamp(cam.pitch + pitch, -maxPitch, maxPitch);
      dirty = true;
    };

    const onFrame = () => {
      newFrame = true;
      callback = video.requestVideoFrameCallback(onFrame);
    };
    const hasCallback: boolean = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
    const refresh = () => (newFrame = true);

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      const dt = Math.min(100, now - last) / 1000;
      last = now;
      if (keys.size) {
        const s = 60 * dt;
        turn((keys.has('d') ? s : 0) - (keys.has('a') ? s : 0), (keys.has('w') ? s : 0) - (keys.has('s') ? s : 0));
      }
      if (!hasCallback && !video.paused) newFrame = true;
      if (newFrame && video.readyState >= 2 && video.videoWidth) {
        renderer!.frame(video);
        newFrame = false;
        shown = dirty = true;
      }
      if (dirty && shown) {
        renderer!.draw(viewMatrix(cam.yaw, cam.pitch, cam.fov, canvas.width / canvas.height));
        dirty = false;
      }
      // the canvas covers the browser's own captions
      const track = [...video.textTracks].find((t) => t.mode === 'showing');
      const text = [...(track?.activeCues ?? [])].map((c) => (c as VTTCue).getCueAsHTML?.().textContent ?? '').join('\n');
      if (captionRef.current && captionRef.current.textContent !== text) captionRef.current.textContent = text;
    };

    const resize = new ResizeObserver(() => {
      const scale = Math.min(2, window.devicePixelRatio || 1);
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * scale));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * scale));
      turn(0, 0);
    });

    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (!pointers.size) moved.current = false;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      canvas.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      const other = [...pointers].find(([id]) => id !== e.pointerId)?.[1];
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      if (!moved.current && !other && Math.hypot(dx, dy) < 5) return; // still a click
      moved.current = true;
      setHint(false);
      if (other) {
        const before = Math.hypot(p.x - other.x, p.y - other.y);
        const after = Math.hypot(e.clientX - other.x, e.clientY - other.y);
        if (before > 0 && after > 0) turn(0, 0, before / after);
      } else {
        // the picture follows the pointer
        const perPixel = cam.fov / canvas.clientHeight;
        turn(-dx * perPixel, dy * perPixel);
      }
      p.x = e.clientX;
      p.y = e.clientY;
    };
    const up = (e: PointerEvent) => void pointers.delete(e.pointerId);
    const wheel = (e: WheelEvent) => {
      if (!document.fullscreenElement) return; // otherwise the page scrolls
      e.preventDefault();
      turn(0, 0, Math.exp(e.deltaY * 0.001));
    };
    const typing = (t: EventTarget | null) => t instanceof HTMLElement && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable);
    const keyDown = (e: KeyboardEvent) => {
      if (typing(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if ('wasd'.includes(k) && k.length === 1) keys.add(k);
      else if (k === '+' || k === '=') turn(0, 0, 0.9);
      else if (k === '-') turn(0, 0, 1 / 0.9);
      else return;
      setHint(false);
    };
    const keyUp = (e: KeyboardEvent) => void keys.delete(e.key.toLowerCase());
    const blur = () => keys.clear();
    const lost = () => setFailed(true);

    loadMesh(videoId)
      .then((mesh) => {
        if (cancelled) return;
        renderer = createRenderer(canvas, mesh);
        if (!renderer) return setFailed(true);
        half = mesh.half;
        turn(0, 0);
        raf = requestAnimationFrame(loop);
        if (hasCallback) callback = video.requestVideoFrameCallback(onFrame);
      })
      .catch(() => !cancelled && setFailed(true));

    resize.observe(canvas);
    for (const ev of ['loadeddata', 'seeked', 'resize']) video.addEventListener(ev, refresh);
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('webglcontextlost', lost);
    document.addEventListener('keydown', keyDown);
    document.addEventListener('keyup', keyUp);
    window.addEventListener('blur', blur);
    const hintTimer = window.setTimeout(() => setHint(false), 8000);
    return () => {
      cancelled = true;
      clearTimeout(hintTimer);
      cancelAnimationFrame(raf);
      if (hasCallback) video.cancelVideoFrameCallback(callback);
      resize.disconnect();
      for (const ev of ['loadeddata', 'seeked', 'resize']) video.removeEventListener(ev, refresh);
      canvas.removeEventListener('webglcontextlost', lost);
      document.removeEventListener('keydown', keyDown);
      document.removeEventListener('keyup', keyUp);
      window.removeEventListener('blur', blur);
      renderer?.destroy();
    };
  }, [videoId, videoRef]);

  if (failed) return null; // the flat picture below stays visible
  return (
    <>
      <canvas ref={canvasRef} className="p-sphere" onClick={() => !moved.current && onClick()} onDoubleClick={() => !moved.current && onDoubleClick()} />
      <div ref={captionRef} className="p-sphere-captions" />
      {hint && <div className="p-sphere-hint">360° – zum Umsehen ziehen</div>}
    </>
  );
}
