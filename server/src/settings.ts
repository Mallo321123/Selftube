import { z } from 'zod';

const LANG = /^[a-zA-Z]{2,8}(-[a-zA-Z0-9]{2,8})*$/;
const sbAction = z.enum(['auto', 'manual', 'show', 'off']);

export const settingsSchema = z.object({
  player: z
    .object({
      autoplay: z.boolean().default(true),
      autoplayNext: z.boolean().default(true),
      hoverPreview: z.boolean().default(true),
      quality: z.enum(['auto', '2160', '1440', '1080', '720', '480', '360', '240', '144']).default('auto'),
      codec: z.enum(['auto', 'av1', 'vp9', 'h264']).default('auto'),
      /** seconds loaded ahead */
      buffer: z.enum(['30', '60', '120', '300']).default('30'),
      speed: z.number().min(0.25).max(4).default(1),
      volume: z.number().min(0).max(1).default(1),
      muted: z.boolean().default(false),
      resume: z.boolean().default(true),
      captions: z.boolean().default(false),
      captionLang: z.string().max(16).default('de'),
      theater: z.boolean().default(false),
      /** languages the user understands: their original audio is kept */
      languages: z.array(z.string().regex(LANG)).max(50).default(['de', 'en']),
      /** dub for videos in any other language, "original" = never */
      dubLang: z.string().regex(LANG).default('original'),
    })
    .prefault({}),
  content: z
    .object({
      showVideos: z.boolean().default(true),
      showShorts: z.boolean().default(true),
      showLive: z.boolean().default(true),
      showPremieres: z.boolean().default(true),
      hideWatched: z.boolean().default(false),
      hideAi: z.boolean().default(false),
      relatedFromHistory: z.boolean().default(true),
    })
    .prefault({}),
  sponsorblock: z
    .object({
      enabled: z.boolean().default(true),
      showInBar: z.boolean().default(true),
      categories: z
        .object({
          sponsor: sbAction.default('auto'),
          selfpromo: sbAction.default('manual'),
          interaction: sbAction.default('manual'),
          intro: sbAction.default('show'),
          outro: sbAction.default('show'),
          preview: sbAction.default('show'),
          music_offtopic: sbAction.default('manual'),
          filler: sbAction.default('off'),
          poi_highlight: sbAction.default('show'),
        })
        .prefault({}),
    })
    .prefault({}),
  extras: z
    .object({
      dearrowTitles: z.boolean().default(false),
      dearrowThumbs: z.boolean().default(false),
      ryd: z.boolean().default(false),
    })
    .prefault({}),
  ui: z
    .object({
      theme: z.enum(['system', 'dark', 'light']).default('system'),
      history: z.boolean().default(true),
    })
    .prefault({}),
});

export type Settings = z.infer<typeof settingsSchema>;

/** Merges stored (possibly outdated/partial) settings with defaults. */
export function normalizeSettings(raw: unknown): Settings {
  const old = (raw as any)?.player;
  // until v0.14 there was a single "audioLang", played whenever it existed
  if (old?.audioLang && old.audioLang !== 'original' && !old.dubLang) {
    raw = { ...(raw as object), player: { ...old, languages: [old.audioLang], dubLang: old.audioLang } };
  }
  const r = settingsSchema.safeParse(raw ?? {});
  return r.success ? r.data : settingsSchema.parse({});
}
