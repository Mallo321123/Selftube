import { expect, it } from 'vitest';
import { getReplies, replyDto } from './info.js';

const comment = (id: string) => ({ comment_id: id, author: { name: id }, content: { text: `text ${id}` } });
const thread = (id: string, extra: object = {}) => ({ type: 'CommentThread', comment: comment(id), has_replies: false, ...extra });

it('reads nested replies and continues each level on its own', async () => {
  const nested = thread('a', {
    has_replies: true,
    is_prepopulated: true,
    replies: [thread('a1'), thread('a2', { has_replies: true, replies: [thread('a2x')], has_continuation: false })],
    has_continuation: true,
    getContinuation: async () => ({ replies: [thread('a3')], has_continuation: false }),
  });
  const dto = replyDto(nested)!;
  expect(dto.replies!.map((r) => r.id)).toEqual(['a1', 'a2']);
  expect(dto.replies![1].replies!.map((r) => r.text)).toEqual(['text a2x']);
  expect(dto.replies![1].repliesToken).toBeUndefined();
  const more = await getReplies(dto.repliesToken!);
  expect(more.items.map((r) => r.id)).toEqual(['a3']);
  expect(more.continuation).toBeUndefined();
});

it('loads replies that were not sent along', async () => {
  const t: any = thread('b', { has_replies: true, is_prepopulated: false, get has_continuation() { return false; } });
  t.getReplies = async () => (t.replies = [thread('b1')]);
  const dto = replyDto(t)!;
  expect(dto.replies).toBeUndefined();
  expect((await getReplies(dto.repliesToken!)).items.map((r) => r.id)).toEqual(['b1']);
});
