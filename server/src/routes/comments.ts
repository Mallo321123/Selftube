import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { requireUser } from '../auth.js';
import { checkReplies, markSeen, myThreads, unreadCount } from '../comments.js';

const PAGE = 30;

export async function commentRoutes(app: FastifyInstance) {
  app.get('/api/my-comments', async (req) => {
    const user = requireUser(req);
    const q = z.object({ offset: z.coerce.number().int().min(0).default(0), filter: z.enum(['all', 'answered']).default('all') }).parse(req.query);
    const items = await myThreads(user.id, { limit: PAGE, offset: q.offset, answered: q.filter === 'answered' });
    return { items, next: items.length === PAGE ? q.offset + PAGE : null };
  });

  app.get('/api/my-comments/unread', async (req) => ({ unread: await unreadCount(requireUser(req).id) }));

  app.post('/api/my-comments/seen', async (req) => {
    await markSeen(requireUser(req).id);
    return { ok: true };
  });

  app.post('/api/my-comments/check', async (req) => {
    const user = requireUser(req);
    await checkReplies(user.id, true);
    return { unread: await unreadCount(user.id) };
  });
}
