import { proxImg } from './normalize.js';

/** Preview pictures for the seek bar: sheets with `cols` × `rows` frames each. */
export interface Storyboard {
  /** `$M` stands for the number of the sheet */
  url: string;
  w: number;
  h: number;
  count: number;
  cols: number;
  rows: number;
  /** seconds between two frames */
  interval: number;
}

/** Picks the size that fits the seek bar; running streams have no usable one. */
export function storyboardOf(info: any, durationS: number): Storyboard | undefined {
  const boards: any[] = (info.storyboards?.boards ?? []).filter((b: any) => b.interval > 0 && b.thumbnail_count > 0 && b.columns > 0 && b.rows > 0);
  const b = boards.find((x) => Math.max(x.thumbnail_width, x.thumbnail_height) >= 160) ?? boards.at(-1);
  const url = proxImg(b?.template_url);
  if (!url || !durationS) return undefined;
  return { url, w: b.thumbnail_width, h: b.thumbnail_height, count: b.thumbnail_count, cols: b.columns, rows: b.rows, interval: b.interval / 1000 };
}
