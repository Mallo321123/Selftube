import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// ---------- toast ----------
interface ToastMsg { id: number; text: string; action?: { label: string; onClick: () => void } }
const ToastCtx = createContext<(text: string, action?: ToastMsg['action']) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<ToastMsg | null>(null);
  const timer = useRef<number>(0);
  const show = useCallback((text: string, action?: ToastMsg['action']) => {
    window.clearTimeout(timer.current);
    setMsg({ id: Date.now(), text, action });
    timer.current = window.setTimeout(() => setMsg(null), 4000);
  }, []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {msg &&
        createPortal(
          <div className="toast" key={msg.id} role="status">
            <span>{msg.text}</span>
            {msg.action && (
              <button
                onClick={() => {
                  msg.action!.onClick();
                  setMsg(null);
                }}
              >
                {msg.action.label}
              </button>
            )}
          </div>,
          document.body,
        )}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------- popover menu ----------
export function Menu({ anchor, onClose, children, align = 'right' }: { anchor: HTMLElement; onClose: () => void; children: ReactNode; align?: 'left' | 'right' }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number }>({ top: -9999, left: -9999 });
  useLayoutEffect(() => {
    const r = anchor.getBoundingClientRect();
    const m = ref.current!.getBoundingClientRect();
    let top = r.bottom + 4;
    if (top + m.height > window.innerHeight - 8) top = Math.max(8, r.top - m.height - 4);
    let left = align === 'right' ? r.right - m.width : r.left;
    left = Math.min(Math.max(8, left), window.innerWidth - m.width - 8);
    setPos({ top, left });
  }, [anchor, align]);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node) && !anchor.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onClose, { passive: true, capture: true });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('scroll', onClose, { capture: true } as any);
    };
  }, [anchor, onClose]);
  return createPortal(
    <div className="menu" ref={ref} style={pos} onClick={(e) => e.stopPropagation()}>
      {children}
    </div>,
    document.body,
  );
}

export function Dialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog">
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button className="switch-btn" role="switch" aria-checked={on} aria-label={label} onClick={() => onChange(!on)}>
      <div className={`switch ${on ? 'on' : ''}`} />
    </button>
  );
}

const COLORS = ['#c2185b', '#7b1fa2', '#512da8', '#1976d2', '#0097a7', '#388e3c', '#f57c00', '#5d4037', '#455a64'];
export function Avatar({ src, name, channelId, size = 36, className = '' }: { src?: string; name?: string; channelId?: string; size?: number; className?: string }) {
  const [broken, setBroken] = useState(false);
  // Without a known image, ask the server – it looks the channel up once and caches it.
  if (!src && channelId && /^UC[\w-]{22}$/.test(channelId)) src = `/api/channels/${channelId}/avatar`;
  if (src && !broken) {
    return <img src={src} alt="" className={`card-avatar ${className}`} style={{ width: size, height: size }} loading="lazy" onError={() => setBroken(true)} />;
  }
  const letter = (name ?? '?').replace(/^@/, '').charAt(0).toUpperCase() || '?';
  const color = COLORS[[...(name ?? '')].reduce((a, c) => a + c.charCodeAt(0), 0) % COLORS.length];
  return (
    <div className={`card-avatar letter ${className}`} style={{ width: size, height: size, background: color, fontSize: size * 0.45 }}>
      {letter}
    </div>
  );
}

export function Spinner() {
  return (
    <div className="center-spin">
      <div className="spinner" />
    </div>
  );
}

/** Calls onVisible when the sentinel scrolls into view (infinite scrolling). */
export function Sentinel({ onVisible, disabled }: { onVisible: () => void; disabled?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useEffect(() => {
    if (disabled || !ref.current) return;
    const io = new IntersectionObserver((e) => e[0].isIntersecting && cb.current(), { rootMargin: '800px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [disabled]);
  return <div ref={ref} className="sentinel" />;
}

export function ErrorBox({ error, retry }: { error: unknown; retry?: () => void }) {
  return (
    <div className="empty">
      <h2>Das hat leider nicht geklappt</h2>
      <p>{(error as any)?.message ?? String(error)}</p>
      {retry && (
        <button className="pill" onClick={retry}>
          Erneut versuchen
        </button>
      )}
    </div>
  );
}

export function useDocumentTitle(title: string | undefined) {
  useEffect(() => {
    document.title = title ? `${title} – Selftube` : 'Selftube';
  }, [title]);
}
