import { useQueryClient, type InfiniteData, type QueryClient } from '@tanstack/react-query';
import { api, type VideoItem } from './api';

export interface BlockedChannel {
  id: string;
  name: string;
  avatar?: string;
  createdAt: string;
}

// Everything that shows suggestions has to be refetched after a change.
const AFFECTED = ['home', 'feed', 'feed-shorts', 'search', 'video', 'channel', 'blocked-channels'];

/** The endless part of the home page isn't refetched, so unwanted videos are taken out of it. */
function dropExplored(qc: QueryClient, unwanted: (v: VideoItem) => boolean) {
  qc.setQueryData<InfiniteData<{ items: VideoItem[]; next: string | null }>>(
    ['home-more'],
    (d) => d && { ...d, pages: d.pages.map((p) => ({ ...p, items: p.items.filter((v) => !unwanted(v)) })) },
  );
}

/** "Nicht interessiert": hides a single video from suggestions. */
export function useHideVideo() {
  const qc = useQueryClient();
  const refresh = () => ['home', 'feed', 'feed-shorts', 'video', 'hidden-videos'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  return {
    hide: async (videoId: string, channelId?: string) => {
      await api('/api/hidden-videos', { method: 'POST', body: { videoId, channelId } });
      dropExplored(qc, (v) => v.id === videoId);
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
      dropExplored(qc, (v) => v.channelId === channelId);
      refresh();
    },
    unblock: async (channelId: string) => {
      await api(`/api/blocked-channels/${channelId}`, { method: 'DELETE' });
      refresh();
    },
  };
}
