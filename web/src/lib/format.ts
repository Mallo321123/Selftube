export function formatDuration(s: number | undefined | null): string {
  if (s == null || !Number.isFinite(s)) return '';
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}` : `${m}:${String(sec).padStart(2, '0')}`;
}

const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });

export function compactNumber(n: number): string {
  if (n >= 1e9) return `${nf.format(n / 1e9)} Mrd.`;
  if (n >= 1e6) return `${nf.format(n / 1e6)} Mio.`;
  if (n >= 1e3) return `${nf.format(Math.floor(n / 100) / 10)} Tsd.`;
  return String(n);
}

export function viewsLabel(v: { viewsText?: string; views?: number; kind?: string }): string | undefined {
  if ((v.kind === 'premiere' || v.kind === 'upcoming') && !v.viewsText && !v.views) return undefined; // "0 Aufrufe"
  if (v.viewsText) return /^[\d.,\s]+(Tsd\.|Mio\.|Mrd\.)?$/.test(v.viewsText.trim()) ? `${v.viewsText} Aufrufe` : v.viewsText;
  if (v.views != null) return `${compactNumber(v.views)} Aufrufe`;
  return undefined;
}

const rtf = new Intl.RelativeTimeFormat('de', { numeric: 'always' });

export function relativeTime(iso: string | undefined): string | undefined {
  if (!iso) return undefined;
  const diff = (Date.parse(iso) - Date.now()) / 1000;
  const abs = Math.abs(diff);
  const units: [Intl.RelativeTimeFormatUnit, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['week', 604800],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, sec] of units) if (abs >= sec) return rtf.format(Math.round(diff / sec), unit);
  return 'gerade eben';
}

export function publishedLabel(v: { publishedText?: string; publishedAt?: string; kind?: string; scheduledAt?: string }): string | undefined {
  if (v.scheduledAt && (v.kind === 'premiere' || v.kind === 'upcoming')) {
    const what = v.kind === 'premiere' ? 'Premiere' : 'Livestream';
    return Date.parse(v.scheduledAt) > Date.now() ? `${what} ${startLabel(v.scheduledAt)}` : `${what} läuft`;
  }
  return v.publishedText || relativeTime(v.publishedAt);
}

/** "heute um 13:00", "morgen um 9:30", "am 24.12. um 20:00" */
export function startLabel(iso: string): string {
  const d = new Date(iso);
  const time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const days = Math.round((new Date(d).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
  if (days === 0) return `heute um ${time}`;
  if (days === 1) return `morgen um ${time}`;
  return `am ${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'numeric', ...(days > 300 ? { year: 'numeric' } : {}) })} um ${time}`;
}

/** "in 2 Std. 5 Min.", "in 45 Sek." */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `in ${d} ${d === 1 ? 'Tag' : 'Tagen'}${h ? ` ${h} Std.` : ''}`;
  if (h) return `in ${h} Std.${m ? ` ${m} Min.` : ''}`;
  if (m) return `in ${m} Min.`;
  return `in ${s} Sek.`;
}

export function dayLabel(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const days = Math.round((start(today) - start(d)) / 86400000);
  if (days === 0) return 'Heute';
  if (days === 1) return 'Gestern';
  if (days < 7) return d.toLocaleDateString('de-DE', { weekday: 'long' });
  return d.toLocaleDateString('de-DE', { day: 'numeric', month: 'long', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
}

export const thumb = (id: string, q: 'mq' | 'hq' | 'sd' | 'maxres' = 'hq') => `/img/i.ytimg.com/vi/${id}/${q}default.jpg`;
export const shortThumb = (id: string) => `/img/i.ytimg.com/vi/${id}/oardefault.jpg`;

export function linkify(text: string): (string | { href: string; text: string; time?: number })[] {
  const out: (string | { href: string; text: string; time?: number })[] = [];
  const re = /(https?:\/\/[^\s]+)|(?:^|(?<=\s))((?:\d{1,2}:)?\d{1,2}:\d{2})(?=\s|$)|(#[\p{L}\d_]+)/gu;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (m[1]) {
      let href = m[1];
      // keep YouTube links inside the app
      try {
        const u = new URL(href);
        if (/(^|\.)youtube\.com$/.test(u.hostname) && u.pathname === '/watch' && u.searchParams.get('v')) href = `/watch?v=${u.searchParams.get('v')}`;
        else if (u.hostname === 'youtu.be') href = `/watch?v=${u.pathname.slice(1)}`;
        else if (/(^|\.)youtube\.com$/.test(u.hostname) && u.pathname.startsWith('/@')) href = `/channel/${u.pathname.slice(1)}`;
      } catch {}
      out.push({ href, text: m[1] });
    } else if (m[2]) {
      const t = m[2].split(':').map(Number).reduce((a, n) => a * 60 + n, 0);
      out.push({ href: '#', text: m[2], time: t });
    } else if (m[3]) {
      out.push({ href: `/search?q=${encodeURIComponent(m[3])}`, text: m[3] });
    }
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** 1536000 → "1,5 MB" */
export function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(0, Math.round(n / 1024))} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toLocaleString('de-DE', { maximumFractionDigits: n < 10 * 1024 ** 2 ? 1 : 0 })} MB`;
  return `${(n / 1024 ** 3).toLocaleString('de-DE', { maximumFractionDigits: 1 })} GB`;
}

export const qualityLabel = (q: string) => (q === 'audio' ? 'Nur Ton' : `${q}p`);
