import { expect, it } from 'vitest';
import { applyChat, type ChatMessage } from './chat';
import { frameAt } from './storyboard';

const m = (id: string, authorId = 'a', text = id): ChatMessage => ({ id, author: '@x', authorId, at: 0, runs: [text] });

it('adds, replaces and removes chat messages', () => {
  const list = applyChat([], [{ add: m('1') }, { add: m('2', 'b') }, { add: m('3') }]);
  expect(applyChat(list, [{ add: m('2', 'b', 'neu') }]).map((x) => x.runs[0])).toEqual(['1', 'neu', '3']);
  expect(applyChat(list, [{ remove: '1' }]).map((x) => x.id)).toEqual(['2', '3']);
  expect(applyChat(list, [{ removeAuthor: 'a' }]).map((x) => x.id)).toEqual(['2']);
  expect(applyChat(list, [])).toBe(list);
});

it('finds the preview picture for a position', () => {
  const sb = { url: '/img/x/M$M.jpg?a=$b', w: 160, h: 90, count: 108, cols: 5, rows: 5, interval: 2 };
  expect(frameAt(sb, 0)).toEqual({ url: '/img/x/M0.jpg?a=$b', x: 0, y: 0 });
  expect(frameAt(sb, 65)).toEqual({ url: '/img/x/M1.jpg?a=$b', x: 320, y: 90 });
  expect(frameAt(sb, 9999).url).toContain('M4.jpg'); // past the last picture
});
