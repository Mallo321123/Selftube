import { describe, expect, it } from 'vitest';
import { dropBlocked, type Blocked } from './library.js';
import type { FeedItem } from './yt/normalize.js';

describe('channel blacklist', () => {
  const b: Blocked = { ids: new Set(['UCblockedblockedblocked1']), names: new Set(['spam tv']) };
  const items: FeedItem[] = [
    { type: 'video', id: 'aaaaaaaaaaa', title: 'ok', kind: 'video', channelId: 'UCfinefinefinefinefinef1', channelName: 'Spam TV' },
    { type: 'video', id: 'bbbbbbbbbbb', title: 'blocked by id', kind: 'video', channelId: 'UCblockedblockedblocked1' },
    { type: 'video', id: 'ccccccccccc', title: 'blocked by name', kind: 'short', channelName: ' Spam TV ' },
    { type: 'channel', id: 'UCblockedblockedblocked1', name: 'x' } as FeedItem,
  ];

  it('drops videos and channel results of blocked channels', () => {
    // an ID always wins over the name (another channel may share the name)
    expect(dropBlocked(b, items).map((i) => i.id)).toEqual(['aaaaaaaaaaa']);
  });

  it('is a no-op without blocked channels', () => {
    expect(dropBlocked({ ids: new Set(), names: new Set() }, items)).toHaveLength(4);
  });
});
