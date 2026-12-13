export type ChatRun = string | { emoji: string; alt: string };
export interface ChatMessage {
  id: string;
  author: string;
  authorId?: string;
  avatar?: string;
  at: number;
  offset?: number;
  role?: 'owner' | 'mod' | 'member';
  verified?: boolean;
  runs: ChatRun[];
  note?: string;
  amount?: string;
  bg?: string;
  fg?: string;
}
export type ChatEvent = { add: ChatMessage } | { remove: string } | { removeAuthor: string };

/** Applies new events; a message that is already there gets replaced, not doubled. */
export function applyChat(list: ChatMessage[], events: ChatEvent[]): ChatMessage[] {
  if (!events.length) return list;
  const map = new Map(list.map((m) => [m.id, m]));
  for (const e of events) {
    if ('add' in e) map.set(e.add.id, e.add);
    else if ('remove' in e) map.delete(e.remove);
    else for (const m of [...map.values()]) if (m.authorId === e.removeAuthor) map.delete(m.id);
  }
  return [...map.values()];
}
