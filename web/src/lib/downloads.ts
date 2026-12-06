// Client downloads: the server prepares the file with yt-dlp, we poll until it
// is ready and then hand it to the browser's download manager. Kept outside
// React so it survives navigation between videos.
import { useSyncExternalStore } from 'react';
import { api, type ArchiveFile, type ArchiveQuality } from './api';

export interface PendingDownload {
  id: number;
  videoId: string;
  title: string;
  quality: ArchiveQuality;
  status: ArchiveFile['status'];
  progress: number;
  error?: string | null;
}

let items: PendingDownload[] = [];
const subs = new Set<() => void>();
const emit = () => {
  items = [...items];
  subs.forEach((f) => f());
};
const update = (id: number, patch: Partial<PendingDownload>) => {
  items = items.map((d) => (d.id === id ? { ...d, ...patch } : d));
  emit();
};

export const fileUrl = (id: number, download = false) => `/api/archive/files/${id}${download ? '?dl=1' : ''}`;

/** Hands a finished file to the browser (Content-Disposition: attachment). */
export function saveFile(id: number) {
  const a = document.createElement('a');
  a.href = fileUrl(id, true);
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function poll(id: number) {
  for (;;) {
    await new Promise((r) => setTimeout(r, 1500));
    if (!items.some((d) => d.id === id)) return; // dismissed
    try {
      const f = await api<ArchiveFile>(`/api/downloads/${id}`);
      update(id, { status: f.status, progress: f.progress, error: f.error });
      if (f.status === 'done') {
        saveFile(id);
        setTimeout(() => dismiss(id), 6000);
        return;
      }
      if (f.status === 'error') return;
    } catch {
      /* network hiccup – keep polling */
    }
  }
}

export async function startDownload(video: { id: string; title: string; channelId?: string; channelName?: string; durationS?: number }, quality: ArchiveQuality) {
  const f = await api<ArchiveFile>('/api/downloads', {
    method: 'POST',
    body: { videoId: video.id, quality, title: video.title, channelId: video.channelId, channelName: video.channelName, durationS: video.durationS || undefined },
  });
  if (f.status === 'done') {
    saveFile(f.id);
    return;
  }
  if (!items.some((d) => d.id === f.id)) {
    items.push({ id: f.id, videoId: video.id, title: video.title, quality, status: f.status, progress: f.progress });
    emit();
    void poll(f.id);
  }
}

export function dismiss(id: number) {
  items = items.filter((d) => d.id !== id);
  emit();
}

export function useDownloads(): PendingDownload[] {
  return useSyncExternalStore(
    (f) => (subs.add(f), () => subs.delete(f)),
    () => items,
  );
}
