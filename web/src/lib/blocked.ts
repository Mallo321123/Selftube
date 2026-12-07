import { useQueryClient } from '@tanstack/react-query';
import { api } from './api';

export interface BlockedChannel {
  id: string;
  name: string;
  avatar?: string;
  createdAt: string;
}

// Everything that shows suggestions has to be refetched after a change.
const AFFECTED = ['home', 'feed', 'feed-shorts', 'search', 'video', 'channel', 'blocked-channels'];

/** "Nicht interessiert": hides a single video from suggestions. */
export function useHideVideo() {
  const qc = useQueryClient();
  const refresh = () => ['home', 'feed', 'feed-shorts', 'video', 'hidden-videos'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  return {
    hide: async (videoId: string, channelId?: string) => {
      await api('/api/hidden-videos', { method: 'POST', body: { videoId, channelId } });
      refresh();
    },
    unhide: async (videoId: string) => {
      await api(`/api/hidden-videos/${videoId}`, { method: 'DELETE' });
      refresh();
    },
    reset: async () => {
      await api('/api/hidden-videos', { method: 'DELETE' });
      refresh();
    },
  };
}

/** Block/unblock a channel ("Kanal nicht empfehlen"). */
export function useChannelBlock() {
  const qc = useQueryClient();
  const refresh = () => AFFECTED.forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  return {
    block: async (channelId: string, name?: string) => {
      await api('/api/blocked-channels', { method: 'POST', body: { channelId, name } });
      refresh();
    },
    unblock: async (channelId: string) => {
      await api(`/api/blocked-channels/${channelId}`, { method: 'DELETE' });
      refresh();
    },
  };
}
