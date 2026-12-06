// YouTube's "Made with AI" / "Altered or synthetic content" disclosure.
// It only exists in the watch page's description panel (howThisWasMadeSectionViewModel),
// never in lists – so we check videos once and remember the result in the DB.
import { sql } from '../db.js';
import { yt } from './client.js';

// The same section is also used for "auto-dubbed" – the help-center link tells them apart
// independent of the UI language.
const AI_ANSWERS = /answer\/(15447836|14328491)\b/;
const DUB_ANSWERS = /answer\/15569972\b/;
const AI_TEXT = /\b(KI|AI|IA)\b|synthe|künstlich|artificial|digital(ly)? (generated|generiert|erzeugt)/i;

export interface AiLabel {
  ai: boolean;
  /** YouTube's own wording, e.g. "Mit KI erstellt". */
  header?: string;
  body?: string;
}

/** Decides whether one "how this was made" section is an AI disclosure. */
export function classifyHowMade(header: string, body: string, links: string): boolean {
  if (AI_ANSWERS.test(links)) return true;
  if (DUB_ANSWERS.test(links)) return false;
  return AI_TEXT.test(`${header} ${body}`);
}

const content = (t: any): string => (typeof t === 'string' ? t : t?.content ?? t?.toString?.() ?? '') || '';

/** Finds the AI disclosure in a raw InnerTube /next response. */
export function aiFromNextResponse(data: unknown): AiLabel {
  const stack: unknown[] = [data];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object') continue;
    const sec = (node as any).howThisWasMadeSectionViewModel;
    if (sec) {
      const header = content(sec.bodyHeader);
      const body = content(sec.bodyText).replace(/\s*(Weitere Informationen|Learn more)\s*$/i, '');
      if (classifyHowMade(header, body, JSON.stringify(sec.bodyText ?? ''))) return { ai: true, header, body };
    }
    for (const v of Object.values(node)) if (v && typeof v === 'object') stack.push(v);
  }
  return { ai: false };
}

/** Same for youtubei.js' parsed VideoInfo (engagement panels). */
export function aiFromVideoInfo(info: any): AiLabel {
  for (const panel of info?.engagement_panels ?? []) {
    for (const item of panel?.content?.items ?? []) {
      if (item?.type !== 'HowThisWasMadeSectionView') continue;
      const header = item.body_header?.toString() ?? '';
      const body = (item.body_text?.toString() ?? '').replace(/\s*(Weitere Informationen|Learn more)\s*$/i, '');
      let links = '';
      try {
        links = JSON.stringify(item.body_text);
      } catch {}
      if (classifyHowMade(header, body, links)) return { ai: true, header, body };
    }
  }
  return { ai: false };
}

// Creators who don't use the label often still say so in the title.
const TITLE_HINT =
  /#(ai|ki|aiart|aiartwork|aimusic|aivideo|aisong|aigenerated|aianimation|sora|midjourney|suno|udio|kling|veo3?|runwayml|stablediffusion)\b|\b(ai|ki)[- ]?(generated|generiert|made|erstellt)\b|\b(made|created) (with|by|using) ai\b|\bmit ki (erstellt|generiert|gemacht)\b/i;

export function titleLooksAi(title: string | null | undefined): boolean {
  return !!title && TITLE_HINT.test(title);
}

export async function storeAi(id: string, ai: boolean): Promise<void> {
  await sql`
    INSERT INTO videos (id, ai, ai_checked_at) VALUES (${id}, ${ai}, now())
    ON CONFLICT (id) DO UPDATE SET ai = EXCLUDED.ai, ai_checked_at = now()`;
}

// ---------- background checks ----------
// One light /next request per video, strictly one at a time, to stay far below
// anything that looks like scraping.
const queue = new Set<string>();
const MAX_QUEUE = 500;
let working = false;

export function queueAiCheck(ids: string[]): void {
  for (const id of ids) {
    if (queue.size >= MAX_QUEUE) break;
    if (/^[\w-]{11}$/.test(id)) queue.add(id);
  }
  if (!working && queue.size) void work();
}

async function work() {
  working = true;
  try {
    while (queue.size) {
      const id = queue.values().next().value as string;
      queue.delete(id);
      try {
        const [row] = await sql<{ ai_checked_at: Date | null }[]>`SELECT ai_checked_at FROM videos WHERE id = ${id}`;
        if (row?.ai_checked_at) continue;
        const res: any = await (await yt()).actions.execute('/next', { videoId: id });
        await storeAi(id, aiFromNextResponse(res.data).ai);
      } catch {
        // try again on a later pass
      }
      await new Promise((r) => setTimeout(r, 1500));
    }
  } finally {
    working = false;
  }
}

/** Scheduler hook: check recent subscription videos, but only if someone filters AI content. */
export async function queueRecentAiChecks(): Promise<void> {
  if (queue.size) return;
  const [any] = await sql`SELECT 1 FROM users WHERE (settings->'content'->>'hideAi')::boolean IS TRUE LIMIT 1`;
  if (!any) return;
  const rows = await sql<{ id: string }[]>`
    SELECT v.id FROM videos v
    WHERE v.ai_checked_at IS NULL AND v.published_at > now() - interval '30 days'
      AND EXISTS (SELECT 1 FROM subscriptions s WHERE s.channel_id = v.channel_id)
    ORDER BY v.published_at DESC LIMIT 100`;
  queueAiCheck(rows.map((r) => r.id));
}

export function _aiQueueSize(): number {
  return queue.size;
}
