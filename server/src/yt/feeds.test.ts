import { describe, expect, it } from 'vitest';
import { scheduledKind } from './feeds.js';
import { normalizeNode } from './normalize.js';

describe('scheduledKind', () => {
  it('tells premieres from scheduled streams', () => {
    expect(scheduledKind({ is_upcoming: true, is_live_content: false }, 'video')).toBe('premiere');
    expect(scheduledKind({ is_upcoming: true, is_live_content: true }, 'video')).toBe('upcoming');
    expect(scheduledKind({ is_live: true, is_live_content: false }, 'premiere')).toBe('premiere'); // running
    expect(scheduledKind({ is_live: true, is_live_content: true }, 'upcoming')).toBe('live');
  });

  it('turns finished ones back into normal videos and past streams', () => {
    expect(scheduledKind({}, 'premiere')).toBe('video');
    expect(scheduledKind({}, 'upcoming')).toBe('live');
    expect(scheduledKind({}, 'video')).toBe('video');
    expect(scheduledKind({}, 'live')).toBe('live');
  });
});

describe('normalizeNode', () => {
  const start = new Date(Date.now() + 3600_000);
  it('marks a premiere in search results', () => {
    const v = normalizeNode({ type: 'Video', video_id: 'Kyhr9mNSQUk', title: 'x', upcoming: start, is_upcoming: true, length_text: { text: '15:59' } }) as any;
    expect(v.kind).toBe('premiere');
    expect(v.scheduledAt).toBe(start.toISOString());
  });
  it('marks a scheduled stream', () => {
    expect((normalizeNode({ type: 'Video', video_id: 'Kyhr9mNSQUk', title: 'x', upcoming: start, is_upcoming: true }) as any).kind).toBe('upcoming');
  });
  it('marks a premiere on channel pages', () => {
    const node = {
      type: 'LockupView',
      content_id: 'Kyhr9mNSQUk',
      content_type: 'VIDEO',
      content_image: { overlays: [{ badges: [{ text: 'Anstehend', badge_style: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT' }] }] },
      metadata: { title: { text: 'x' }, metadata: { metadata_rows: [{ metadata_parts: [{ text: { text: '382 warten' } }, { text: { text: 'Premiere am 12.12.26, 13:00' } }] }] } },
    };
    expect((normalizeNode(node) as any).kind).toBe('premiere');
    node.metadata.metadata.metadata_rows[0].metadata_parts[1].text.text = 'Geplant für 12.12.26, 13:00';
    expect((normalizeNode(node) as any).kind).toBe('upcoming');
  });
  it('reads views and date on channel pages, which have no channel row', () => {
    const lock = (rows: string[][]) => ({
      type: 'LockupView',
      content_id: 'yZOVNRJeOmY',
      content_type: 'VIDEO',
      metadata: { title: { text: 'x' }, metadata: { metadata_rows: rows.map((r) => ({ metadata_parts: r.map((text) => ({ text: { text } })) })) } },
    });
    expect(normalizeNode(lock([['2858', 'vor 33 Min.']]))).toMatchObject({ viewsText: '2858', publishedText: 'vor 33 Min.', channelName: undefined });
    expect(normalizeNode(lock([['Hand Tool Rescue'], ['2858', 'vor 33 Min.']]))).toMatchObject({ viewsText: '2858', publishedText: 'vor 33 Min.', channelName: 'Hand Tool Rescue' });
    expect(normalizeNode(lock([['Hand Tool Rescue']]))).toMatchObject({ viewsText: undefined, channelName: 'Hand Tool Rescue' });
  });
});
