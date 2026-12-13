import type { Storyboard } from './api';

/** Where to find the preview picture for a position: sheet and offset inside it. */
export function frameAt(sb: Storyboard, t: number) {
  const n = Math.max(0, Math.min(sb.count - 1, Math.floor(t / sb.interval)));
  const perSheet = sb.cols * sb.rows;
  const i = n % perSheet;
  return { url: sb.url.replace('$M', String(Math.floor(n / perSheet))), x: (i % sb.cols) * sb.w, y: Math.floor(i / sb.cols) * sb.h };
}
