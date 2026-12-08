import { Link } from 'react-router-dom';
import { linkify } from '../lib/format';

export function seekTo(t: number, scroll = true) {
  const v = document.querySelector<HTMLVideoElement>('.player-shell video');
  if (v) {
    v.currentTime = t;
    void v.play().catch(() => {});
    if (scroll) window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

export function RichText({ text }: { text: string }) {
  return (
    <>
      {linkify(text).map((p, i) =>
        typeof p === 'string' ? (
          <span key={i}>{p}</span>
        ) : p.time != null ? (
          <a key={i} href="#" onClick={(e) => (e.preventDefault(), seekTo(p.time!))}>
            {p.text}
          </a>
        ) : p.href.startsWith('/') ? (
          <Link key={i} to={p.href}>
            {p.text}
          </Link>
        ) : (
          <a key={i} href={p.href} target="_blank" rel="noopener noreferrer nofollow">
            {p.text}
          </a>
        ),
      )}
    </>
  );
}
