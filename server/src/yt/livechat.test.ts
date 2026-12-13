import { describe, expect, it, vi } from 'vitest';

const execute = vi.fn();
vi.mock('./client.js', () => ({ yt: async () => ({ actions: { execute }, getInfo: async () => ({ livechat: null }) }) }));
const { chatEvents, chatReplay, liveChat, rememberChat } = await import('./livechat.js');

const text = (id: string, t: string, extra: object = {}) => ({
  addChatItemAction: { item: { liveChatTextMessageRenderer: { id, authorName: { simpleText: '@a' }, timestampUsec: '1796946433548812', message: { runs: [{ text: t }] }, ...extra } } },
});
const reply = (actions: any[] | undefined, continuations: any[] = [], subMenuItems?: any[]) => ({
  data: { continuationContents: { liveChatContinuation: { actions, continuations, header: { liveChatHeaderRenderer: { viewSelector: { sortFilterSubMenuRenderer: { subMenuItems } } } } } } },
});

describe('chatEvents', () => {
  it('reads text, emoji, roles and replay offsets', () => {
    const a = text('1', 'Hi ', {
      authorBadges: [{ liveChatAuthorBadgeRenderer: { icon: { iconType: 'MODERATOR' } } }],
      message: {
        runs: [
          { text: 'Hi ' },
          { emoji: { emojiId: '😀', image: {} } },
          { emoji: { isCustomEmoji: true, shortcuts: [':x:'], image: { thumbnails: [{ url: 'https://yt3.ggpht.com/e' }] } } },
        ],
      },
    });
    const [e] = chatEvents([{ replayChatItemAction: { actions: [a], videoOffsetTimeMsec: '4500' } }]) as any[];
    expect(e.add).toMatchObject({ id: '1', author: '@a', at: 1796946433549, offset: 4.5, role: 'mod' });
    expect(e.add.runs).toEqual(['Hi ', '😀', { emoji: '/img/yt3.ggpht.com/e', alt: ':x:' }]);
  });

  it('reads Super Chats and removals, skips the rest', () => {
    const paid = { addChatItemAction: { item: { liveChatPaidMessageRenderer: { id: 'p', authorName: { simpleText: '@b' }, purchaseAmountText: { simpleText: '5 €' }, bodyBackgroundColor: 4278248959, bodyTextColor: 4278190080 } } } };
    const out = chatEvents([
      paid,
      { removeChatItemAction: { targetItemId: 'x' } },
      { removeChatItemByAuthorAction: { externalChannelId: 'UC1' } },
      { addChatItemAction: { item: { liveChatViewerEngagementMessageRenderer: { id: 'n' } } } },
      { somethingNew: {} },
    ]);
    expect(out[0]).toMatchObject({ add: { amount: '5 €', bg: '#00e5ff', fg: '#000000', runs: [] } });
    expect(out.slice(1)).toEqual([{ remove: 'x' }, { removeAuthor: 'UC1' }]);
  });
});

it('shares one room between viewers and sends only what is new', async () => {
  vi.useFakeTimers({ now: 1_000_000 });
  rememberChat('live', { livechat: { continuation: 'T', is_replay: false } });
  execute.mockResolvedValueOnce(reply([text('top', 't')], [{ invalidationContinuationData: { continuation: 'TOP' } }], [{}, { continuation: { reloadContinuationData: { continuation: 'ALL' } } }]));
  execute.mockResolvedValueOnce(reply([text('1', 'a')], [{ invalidationContinuationData: { continuation: 'C1' } }]));
  const [a, b] = await Promise.all([liveChat('live', 0), liveChat('live', 0)]);
  expect(a).toMatchObject({ reset: true, ended: false });
  expect(a.events.map((e: any) => e.add.id)).toEqual(['1']);
  expect(b.seq).toBe(a.seq);
  expect((await liveChat('live', a.seq)).events).toEqual([]); // too early for another request
  expect(execute).toHaveBeenCalledTimes(2);
  vi.advanceTimersByTime(3000);
  execute.mockResolvedValueOnce(reply([text('2', 'b')]));
  const c = await liveChat('live', a.seq);
  expect(execute.mock.calls[2][1].continuation).toBe('C1');
  expect(c).toMatchObject({ reset: false, ended: true });
  expect(c.events.map((e: any) => e.add.id)).toEqual(['2']);
  vi.useRealTimers();
});

it('seeks in a replay and continues from there', async () => {
  execute.mockReset();
  rememberChat('rec', { livechat: { continuation: 'T', is_replay: true } });
  const both = [{ liveChatReplayContinuationData: { continuation: 'N' } }, { playerSeekContinuationData: { continuation: 'S' } }];
  execute.mockResolvedValue(reply([], both));
  expect(await chatReplay('rec', 12.5)).toEqual({ events: [], next: 'N' });
  expect(execute.mock.calls.at(-1)![1]).toMatchObject({ continuation: 'S', currentPlayerState: { playerOffsetMs: '12500' } });
  await chatReplay('rec', 0, 'N');
  expect(execute.mock.calls.at(-1)![1].continuation).toBe('N');
  await expect(liveChat('none', 0)).rejects.toMatchObject({ statusCode: 404 });
});
