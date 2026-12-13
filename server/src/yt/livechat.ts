import { TtlCache } from '../util/cache.js';
import { yt } from './client.js';
import { proxImg, txt } from './normalize.js';

export type ChatRun = string | { emoji: string; alt: string };
export interface ChatMessage {
  id: string;
  author: string;
  authorId?: string;
  avatar?: string;
  /** unix time in ms */
  at: number;
  /** replay: position in the video, seconds */
  offset?: number;
  role?: 'owner' | 'mod' | 'member';
  verified?: boolean;
  runs: ChatRun[];
  /** line above the message: new member, gift, … */
  note?: string;
  /** Super Chat */
  amount?: string;
  bg?: string;
  fg?: string;
}
export type ChatEvent = { add: ChatMessage } | { remove: string } | { removeAuthor: string };

const runsOf = (m: any): ChatRun[] =>
  m?.simpleText
    ? [m.simpleText]
    : (m?.runs ?? []).flatMap((r: any): ChatRun[] => {
        if (!r.emoji) return r.text ? [r.text] : [];
        const alt = r.emoji.shortcuts?.[0] ?? r.emoji.emojiId ?? '';
        // standard emoji are plain characters, channel emoji are pictures
        if (!r.emoji.isCustomEmoji) return [r.emoji.emojiId ?? alt];
        const url = proxImg(r.emoji.image?.thumbnails?.at(-1)?.url);
        return [url ? { emoji: url, alt } : alt];
      });
const plain = (m: any) =>
  runsOf(m)
    .map((r) => (typeof r === 'string' ? r : r.alt))
    .join('') || undefined;
/** YouTube sends colors as ARGB integers. */
const color = (n: unknown) => (typeof n === 'number' ? `#${(n & 0xffffff).toString(16).padStart(6, '0')}` : undefined);

function message(item: any): ChatMessage | null {
  const kind = Object.keys(item ?? {})[0];
  const r = item?.[kind];
  if (!r?.id) return null;
  // gifted memberships keep the author one level deeper
  const a = r.header?.liveChatSponsorshipsHeaderRenderer ?? r;
  const badges: any[] = (a.authorBadges ?? []).map((b: any) => b.liveChatAuthorBadgeRenderer ?? {});
  const has = (t: string) => badges.some((b) => b.icon?.iconType === t);
  const m: ChatMessage = {
    id: r.id,
    author: (plain(a.authorName) ?? txt(a.authorName?.content) ?? '').trim(),
    authorId: r.authorExternalChannelId,
    avatar: proxImg(a.authorPhoto?.thumbnails?.at(-1)?.url ?? r.authorAvatar?.avatarViewModel?.image?.sources?.at(-1)?.url),
    at: Math.round(Number(r.timestampUsec ?? 0) / 1000),
    role: has('OWNER') ? 'owner' : has('MODERATOR') ? 'mod' : badges.some((b) => b.customThumbnail) ? 'member' : undefined,
    verified: has('VERIFIED') || undefined,
    runs: runsOf(r.message),
  };
  switch (kind) {
    case 'liveChatTextMessageRenderer':
    case 'liveChatSponsorshipsGiftRedemptionAnnouncementRenderer':
      return m;
    case 'liveChatPaidMessageRenderer':
      return { ...m, amount: plain(r.purchaseAmountText), bg: color(r.bodyBackgroundColor), fg: color(r.bodyTextColor) };
    case 'liveChatPaidStickerRenderer':
      return { ...m, amount: plain(r.purchaseAmountText), bg: color(r.backgroundColor), fg: color(r.moneyChipTextColor), note: r.sticker?.accessibility?.accessibilityData?.label };
    case 'liveChatMembershipItemRenderer':
      return { ...m, note: plain(r.headerPrimaryText) ?? plain(r.headerSubtext) ?? 'Neues Mitglied' };
    case 'liveChatSponsorshipsGiftPurchaseAnnouncementRenderer':
      return { ...m, note: plain(a.primaryText) };
    case 'giftMessageViewModel':
      return { ...m, note: r.text?.content };
    default:
      return null; // notices by YouTube, placeholders
  }
}

/** Translates YouTube's chat actions; unknown ones are ignored. */
export function chatEvents(actions: any[] | undefined): ChatEvent[] {
  return (actions ?? []).flatMap((outer): ChatEvent[] => {
    const replay = outer.replayChatItemAction;
    const offset = replay ? Number(replay.videoOffsetTimeMsec ?? 0) / 1000 : undefined;
    return (replay?.actions ?? [outer]).flatMap((a: any): ChatEvent[] => {
      const del = a.removeChatItemAction?.targetItemId ?? a.markChatItemAsDeletedAction?.targetItemId;
      if (del) return [{ remove: del }];
      const author = a.removeChatItemByAuthorAction?.externalChannelId ?? a.markChatItemsByAuthorAsDeletedAction?.externalChannelId;
      if (author) return [{ removeAuthor: author }];
      const m = message(a.addChatItemAction?.item ?? a.replaceChatItemAction?.replacementItem);
      return m ? [{ add: offset == null ? m : { ...m, offset } }] : [];
    });
  });
}

// ---------- tokens ----------
interface ChatRef { token: string; replay: boolean }
const refs = new TtlCache<ChatRef | null>(500, 30 * 60_000);

/** Called with every loaded video, so opening the chat needs no second lookup. */
export function rememberChat(id: string, info: any): 'live' | 'replay' | undefined {
  const c = info.livechat;
  const ref = c?.continuation ? { token: c.continuation as string, replay: !!c.is_replay } : null;
  refs.set(id, ref);
  return ref ? (ref.replay ? 'replay' : 'live') : undefined;
}

async function chatRef(id: string): Promise<ChatRef> {
  if (refs.get(id) === undefined) rememberChat(id, await (await yt()).getInfo(id));
  const ref = refs.get(id);
  if (!ref) throw Object.assign(new Error('Dieses Video hat keinen Chat'), { statusCode: 404 });
  return ref;
}

async function fetchChat(replay: boolean, continuation: string, offsetS?: number): Promise<any | undefined> {
  const res: any = await (await yt()).actions.execute(replay ? 'live_chat/get_live_chat_replay' : 'live_chat/get_live_chat', {
    continuation,
    ...(offsetS != null ? { currentPlayerState: { playerOffsetMs: String(Math.round(offsetS * 1000)) } } : {}),
    parse: false,
  });
  return res.data?.continuationContents?.liveChatContinuation;
}

/** Opens the chat with all messages; by default YouTube only shows a selection ("Top Chat"). */
async function openChat(ref: ChatRef): Promise<any | undefined> {
  const first = await fetchChat(ref.replay, ref.token);
  const menu: any[] = first?.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems ?? [];
  const all = menu[1]?.continuation?.reloadContinuationData?.continuation;
  return (all && (await fetchChat(ref.replay, all).catch(() => undefined))) || first;
}

const contOf = (chat: any, key?: string): string | undefined => {
  for (const c of chat?.continuations ?? []) {
    if (key ? c[key] : !c.playerSeekContinuationData) return (Object.values(key ? { x: c[key] } : c)[0] as any)?.continuation;
  }
  return undefined;
};

// ---------- running streams ----------
const KEEP = 300;
const FAST = 2500;
const SLOW = 8000;

/** One room per stream, shared by all viewers. It is only refreshed while somebody asks. */
interface Room { token?: string; events: ChatEvent[]; seq: number; delay: number; nextAt: number; ended: boolean; run?: Promise<void> }
const rooms = new TtlCache<Room>(100, 2 * 60_000);

async function refresh(id: string, room: Room) {
  try {
    const chat = room.token ? await fetchChat(false, room.token) : await openChat(await chatRef(id));
    const events = chatEvents(chat?.actions);
    room.events = [...room.events, ...events].slice(-KEEP);
    room.seq += events.length;
    room.token = contOf(chat);
    room.ended = !room.token;
    room.delay = events.length ? FAST : Math.min(SLOW, room.delay * 1.5);
  } catch (e: any) {
    // start over next time, the token may have expired
    room.token = undefined;
    room.delay = 10_000;
    if (e.statusCode === 404) refs.delete(id);
    if (!room.events.length) {
      rooms.delete(id);
      throw e.statusCode ? e : Object.assign(new Error('Chat ist gerade nicht erreichbar'), { statusCode: 502 });
    }
  } finally {
    room.nextAt = Date.now() + room.delay;
    room.run = undefined;
  }
}

/** Events after `after`; `reset` means the caller's list is outdated and gets replaced. */
export async function liveChat(id: string, after: number) {
  // seq starts at the clock, so numbers from an earlier room never look current
  const room: Room = rooms.get(id) ?? { events: [], seq: Date.now(), delay: FAST, nextAt: 0, ended: false };
  rooms.set(id, room);
  if (!room.ended && Date.now() >= room.nextAt) await (room.run ??= refresh(id, room));
  const reset = after > room.seq || after < room.seq - room.events.length;
  return { events: reset ? room.events : room.events.slice(room.events.length - (room.seq - after)), reset, seq: room.seq, ended: room.ended };
}

/** A viewer wrote something: let the next request look right away. */
export function expectMessage(id: string) {
  const room = rooms.get(id);
  if (room) room.nextAt = 0;
}

// ---------- recorded streams ----------
const seekTokens = new TtlCache<string>(500, 30 * 60_000);

/** Messages around a position, or (with `token`) the ones following a previous answer. */
export async function chatReplay(id: string, at: number, token?: string) {
  let chat: any;
  if (token) chat = await fetchChat(true, token);
  else {
    const seek = await seekTokens.wrap(id, async () => {
      const ref = await chatRef(id);
      const t = ref.replay ? contOf(await openChat(ref), 'playerSeekContinuationData') : undefined;
      if (!t) throw Object.assign(new Error('Keine Chat-Wiedergabe vorhanden'), { statusCode: 404 });
      return t;
    });
    chat = await fetchChat(true, seek, at);
  }
  return { events: chatEvents(chat?.actions), next: contOf(chat, 'liveChatReplayContinuationData') };
}
