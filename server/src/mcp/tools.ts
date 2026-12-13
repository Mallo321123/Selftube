import { z } from 'zod';
import { transcriptText } from './transcript.js';

/** Calls one of Selftube's own API routes as the token's user. */
export type Call = (method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown) => Promise<any>;

export interface Tool {
  name: string;
  title: string;
  description: string;
  input: z.ZodObject;
  /** changes data; only offered to tokens that may write */
  write?: boolean;
  destructive?: boolean;
  run: (args: any, call: Call) => Promise<unknown>;
}

// `run` gets the arguments its own schema has checked
const tool = <S extends z.ZodObject>(t: Omit<Tool, 'input' | 'run'> & { input: S; run: (a: z.output<S>, call: Call) => Promise<unknown> }): Tool => t as Tool;

const video = z
  .string()
  .transform((s) => s.match(/^[\w-]{11}$/)?.[0] ?? s.match(/(?:[?&]v=|youtu\.be\/|\/(?:shorts|live|embed)\/)([\w-]{11})(?![\w-])/)?.[1] ?? '')
  .refine((s) => s.length === 11, 'Not a YouTube video ID or URL')
  .describe('YouTube video ID or URL');
const channel = z.string().min(1).max(100).describe('Channel ID (UC…) or @handle');
const limit = (def: number, max: number) => z.number().int().min(1).max(max).default(def).describe(`Number of results (at most ${max})`);
const playlist = z.string().regex(/^(\d+|watch_later|liked)$/).describe('Playlist ID from list_playlists, or "watch_later" / "liked"');

const qs = (o: Record<string, unknown>) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v != null) p.set(k, String(v));
  return p.toString();
};

/** Only what an assistant needs; pictures and proxy URLs just cost tokens. */
export function brief(i: any): unknown {
  if (i.type === 'channel') return { type: 'channel', id: i.id, name: i.name, handle: i.handle, subscribers: i.subscriberText };
  if (i.type === 'playlist') return { type: 'youtube_playlist', id: i.id, title: i.title, channel: i.channelName, videos: i.videoCountText };
  return {
    id: i.id,
    title: i.title,
    channel: i.channelName,
    channelId: i.channelId,
    kind: i.kind === 'video' ? undefined : i.kind,
    durationS: i.durationS || undefined,
    published: i.publishedAt ?? i.publishedText,
    startsAt: i.scheduledAt,
    views: i.views ?? i.viewsText,
    watchedS: Math.round(i.progress?.pos ?? 0) || undefined,
    lastWatched: i.watchedAt,
    madeWithAi: i.ai ? true : undefined,
  };
}

/** "watch_later" and "liked" are easier to remember than their numbers. */
async function playlistId(id: string, call: Call): Promise<string> {
  if (/^\d+$/.test(id)) return id;
  const p = (await call('GET', '/api/playlists')).find((x: any) => x.special === id);
  if (!p) throw new Error('Playlist not found');
  return p.id;
}

const channelId = async (c: string, call: Call) => (/^UC[\w-]{22}$/.test(c) ? { id: c, name: undefined } : await call('GET', `/api/channels/${encodeURIComponent(c)}`));

const MAX_TEXT = 60_000;

export const TOOLS: Tool[] = [
  tool({
    name: 'search_videos',
    title: 'Search YouTube',
    description: 'Searches YouTube for videos, shorts, channels or playlists. The search is anonymous.',
    input: z.object({
      query: z.string().min(1).max(200),
      type: z.enum(['all', 'video', 'shorts', 'channel', 'playlist']).default('video'),
      uploaded: z.enum(['today', 'week', 'month', 'year']).optional(),
      duration: z.enum(['under_three_mins', 'three_to_twenty_mins', 'over_twenty_mins']).optional(),
      sort: z.enum(['relevance', 'popularity']).optional(),
      limit: limit(10, 20),
    }),
    run: async (a, call) => (await call('GET', `/api/search?${qs({ q: a.query, type: a.type, date: a.uploaded, duration: a.duration, sort: a.sort })}`)).items.slice(0, a.limit).map(brief),
  }),
  tool({
    name: 'get_video',
    title: 'Video details',
    description: "Title, description, chapters, statistics, caption languages and the user's own progress for one video.",
    input: z.object({ video }),
    run: async (a, call) => {
      const d = await call('GET', `/api/videos/${a.video}`);
      return {
        id: d.id, title: d.title, channel: d.channelName, channelId: d.channelId, subscribed: d.subscribed,
        published: d.publishedText, durationS: d.durationS, views: d.views, likes: d.likes,
        live: d.isLive || undefined, startsAt: d.scheduledAt, description: d.description, chapters: d.chapters,
        captions: d.captions.map((c: any) => ({ language: c.lang, automatic: c.auto })),
        watchedS: d.progress ? Math.round(d.progress.pos) : undefined, liked: d.liked, watchLater: d.watchLater, madeWithAi: d.aiLabel ? true : undefined,
      };
    },
  }),
  tool({
    name: 'get_transcript',
    title: 'Video transcript',
    description: 'What is said in a video, from its captions, with time stamps. Use it to summarize videos or to find a passage. Long transcripts come in parts: continue with start_s.',
    input: z.object({
      video,
      language: z.string().max(20).optional().describe('e.g. "de" or "en"; default: the original language if known'),
      start_s: z.number().min(0).default(0),
      end_s: z.number().min(0).optional(),
    }),
    run: async (a, call) => {
      const d = await call('GET', `/api/videos/${a.video}`);
      const tracks: any[] = d.captions;
      if (!tracks.length) throw new Error('This video has no captions');
      // automatic captions exist only in the spoken language, so they tell which one that is
      const spoken = a.language ?? tracks.find((c) => c.auto)?.lang;
      const matching = spoken ? tracks.filter((c) => c.lang.split('-')[0] === spoken.split('-')[0]) : tracks;
      const track = matching.find((c) => !c.auto) ?? matching[0];
      if (!track) throw new Error(`No captions in "${a.language}". Available: ${[...new Set(tracks.map((c) => c.lang))].join(', ')}`);
      let text = transcriptText(await call('GET', track.url), a.start_s, a.end_s);
      if (text.length > MAX_TEXT) {
        const cut = text.lastIndexOf('\n', MAX_TEXT);
        const at = text.slice(cut + 1).match(/^\[([\d:]+)\]/)?.[1] ?? '';
        text = `${text.slice(0, cut)}\n\n(Shortened. Continue with start_s=${at.split(':').reduce((s, n) => s * 60 + Number(n), 0)})`;
      }
      return `${d.title} – ${d.channelName}\nCaptions: ${track.name}\n\n${text || 'No text in this range.'}`;
    },
  }),
  tool({
    name: 'get_comments',
    title: 'Video comments',
    description: 'Comments below a video, without the answers to them.',
    input: z.object({ video, sort: z.enum(['top', 'new']).default('top'), limit: limit(20, 100) }),
    run: async (a, call) => {
      const out: any[] = [];
      let next: string | undefined;
      do {
        const r = await call('GET', `/api/videos/${a.video}/comments?${qs({ sort: a.sort, c: next })}`);
        out.push(...r.items);
        next = r.items.length ? r.continuation : undefined;
      } while (next && out.length < a.limit);
      return out.slice(0, a.limit).map((c) => ({ author: c.author, text: c.text, published: c.published, likes: c.likes, answers: c.replyCount, byChannelOwner: c.isOwner || undefined }));
    },
  }),
  tool({
    name: 'get_channel',
    title: 'Channel',
    description: 'A channel and its newest videos, shorts, streams or playlists.',
    input: z.object({ channel, show: z.enum(['videos', 'shorts', 'streams', 'playlists']).default('videos'), limit: limit(15, 30) }),
    run: async (a, call) => {
      const c = await call('GET', `/api/channels/${encodeURIComponent(a.channel)}`);
      const r = await call('GET', `/api/channels/${c.id}/${a.show}`);
      return { id: c.id, name: c.name, handle: c.handle, subscribers: c.subscriberText, description: c.description, subscribed: c.subscribed, items: r.items.slice(0, a.limit).map(brief) };
    },
  }),
  tool({
    name: 'get_subscription_feed',
    title: 'Subscription feed',
    description: 'Newest videos of all channels the user has subscribed to, newest first.',
    input: z.object({ kind: z.enum(['all', 'video', 'short', 'live']).default('video'), before: z.iso.datetime().optional().describe('Only videos published before this time, for paging'), limit: limit(30, 100) }),
    run: async (a, call) => (await call('GET', `/api/feed?${qs(a)}`)).items.map(brief),
  }),
  tool({
    name: 'list_subscriptions',
    title: 'Subscriptions',
    description: 'The channels the user has subscribed to, one per line: name | handle (or ID) | date of the newest video.',
    input: z.object({ query: z.string().max(100).optional().describe('Only channels whose name or handle contains this') }),
    run: async (a, call) => {
      const q = a.query?.toLowerCase();
      const list = (await call('GET', '/api/subscriptions')).filter((c: any) => !q || `${c.name} ${c.handle ?? ''}`.toLowerCase().includes(q));
      // plain lines: JSON with all fields would cost an assistant three times as much
      return [`${list.length} channels`, ...list.map((c: any) => `${c.name} | ${c.handle ?? c.id} | ${c.latestAt ? String(c.latestAt).slice(0, 10) : '–'}`)].join('\n');
    },
  }),
  tool({
    name: 'get_watch_history',
    title: 'Watch history',
    description: 'Videos the user has watched, most recent first. Can be searched by title or channel.',
    input: z.object({ query: z.string().max(200).optional(), before: z.iso.datetime().optional().describe('Only videos watched before this time, for paging'), limit: limit(30, 200) }),
    run: async (a, call) => {
      const r = await call('GET', `/api/history?${qs({ q: a.query, before: a.before, limit: a.limit })}`);
      return (r.items ?? r).map(brief);
    },
  }),
  tool({
    name: 'get_watch_stats',
    title: 'Watch statistics',
    description: 'How much the user watches: time per day, most watched channels, formats.',
    input: z.object({}),
    run: async (_a, call) => {
      const s = await call('GET', '/api/stats');
      return { ...s, daily: s.daily.filter((d: any) => d.seconds > 0), topChannels: s.topChannels.map(({ avatar: _, ...c }: any) => c) };
    },
  }),
  tool({
    name: 'list_playlists',
    title: 'Playlists',
    description: "The user's playlists in Selftube, including the ones shared with them.",
    input: z.object({}),
    run: async (_a, call) => (await call('GET', '/api/playlists')).map((p: any) => ({ id: p.id, title: p.title, special: p.special ?? undefined, videos: p.count, role: p.role, owner: p.ownerName ?? undefined })),
  }),
  tool({
    name: 'get_playlist',
    title: 'Playlist contents',
    description: 'The videos in one of the playlists.',
    input: z.object({ playlist, limit: limit(100, 500) }),
    run: async (a, call) => {
      const p = await call('GET', `/api/playlists/${await playlistId(a.playlist, call)}`);
      return { id: p.id, title: p.title, description: p.description || undefined, total: p.items.length, items: p.items.slice(0, a.limit).map(brief) };
    },
  }),
  tool({
    name: 'create_playlist',
    title: 'Create a playlist',
    description: 'Creates an empty playlist in Selftube and returns its ID.',
    write: true,
    input: z.object({ title: z.string().trim().min(1).max(150) }),
    run: (a, call) => call('POST', '/api/playlists', a),
  }),
  tool({
    name: 'add_to_playlist',
    title: 'Add videos to a playlist',
    description: 'Adds videos to a playlist or to "watch_later".',
    write: true,
    input: z.object({ playlist, videos: z.array(video).min(1).max(50) }),
    run: async (a, call) => {
      const pid = await playlistId(a.playlist, call);
      const added: unknown[] = [];
      for (const id of a.videos) {
        const d = await call('GET', `/api/videos/${id}`); // also makes sure that the video exists
        await call('POST', `/api/playlists/${pid}/items`, { videoId: id, title: d.title, channelId: d.channelId, channelName: d.channelName, durationS: d.durationS });
        added.push({ id, title: d.title });
      }
      return { added };
    },
  }),
  tool({
    name: 'remove_from_playlist',
    title: 'Remove a video from a playlist',
    description: 'Removes one video from a playlist or from "watch_later".',
    write: true,
    destructive: true,
    input: z.object({ playlist, video }),
    run: async (a, call) => call('DELETE', `/api/playlists/${await playlistId(a.playlist, call)}/items/${a.video}`),
  }),
  tool({
    name: 'subscribe',
    title: 'Subscribe to a channel',
    description: 'Subscribes to a channel in Selftube. Nothing is sent to a Google account.',
    write: true,
    input: z.object({ channel }),
    run: async (a, call) => {
      const c = await channelId(a.channel, call);
      await call('POST', '/api/subscriptions', { channelId: c.id, name: c.name });
      return { subscribed: c.id, name: c.name };
    },
  }),
  tool({
    name: 'unsubscribe',
    title: 'Unsubscribe from a channel',
    description: 'Removes the subscription to a channel in Selftube.',
    write: true,
    destructive: true,
    input: z.object({ channel }),
    run: async (a, call) => {
      // known from the subscriptions, so this works without asking YouTube
      const want = a.channel.replace(/^@?/, '@').toLowerCase();
      const c = (await call('GET', '/api/subscriptions')).find((x: any) => x.id === a.channel || x.handle?.toLowerCase() === want) ?? (await channelId(a.channel, call));
      await call('DELETE', `/api/subscriptions/${c.id}`);
      return { unsubscribed: c.id };
    },
  }),
];
