// Which audio track of a dubbed video is played.
//
// YouTube's own "default" is no help: it means "default for the language of the
// request", so a German server gets the German dub of an English video.

export type AudioKind = 'original' | 'dub' | 'auto-dub' | 'other';

export interface AudioTrack {
  lang?: string;
  kind?: AudioKind;
}

export interface AudioPreference {
  /** languages the user understands */
  languages: string[];
  /** dub to play for all other languages, "original" = none */
  dubLang: string;
}

const ALIAS: Record<string, string> = { iw: 'he', in: 'id', nb: 'no', tl: 'fil' };

/** "en-US" and "en" are the same language here. */
export function baseLang(lang: string): string {
  const b = lang.toLowerCase().split(/[-_]/)[0];
  return ALIAS[b] ?? b;
}

/** The track to play; undefined only for an empty list. */
export function chooseAudio<T extends AudioTrack>(tracks: T[], pref: AudioPreference): T | undefined {
  const only = new Set(tracks.map((t) => t.lang)).size === 1;
  const original = tracks.find((t) => t.kind === 'original') ?? (only ? tracks[0] : undefined);
  const known = (t: T) => !!t.lang && pref.languages.some((l) => baseLang(l) === baseLang(t.lang!));
  if (original && (known(original) || !original.lang)) return original;
  if (pref.dubLang !== 'original') {
    const dubs = tracks.filter((t) => t.kind !== 'other' && t.lang && baseLang(t.lang) === baseLang(pref.dubLang));
    // spoken by people before made by a machine, then the exact variant ("pt-BR")
    const rank = (t: T) => (t.kind === 'auto-dub' ? 2 : 0) + (t.lang!.toLowerCase() === pref.dubLang.toLowerCase() ? 0 : 1);
    const dub = dubs.sort((a, b) => rank(a) - rank(b))[0];
    if (dub) return dub;
  }
  return original ?? tracks.find((t) => t.kind !== 'other' && known(t)) ?? tracks[0];
}

/** Kind from YouTube's "xtags" (base64 protobuf with entries like acont=dubbed-auto). */
export function kindFromXtags(xtags: string | undefined): AudioKind | undefined {
  if (!xtags) return undefined;
  const raw = Buffer.from(decodeURIComponent(xtags), 'base64').toString('latin1');
  const m = raw.match(/acont\x12[\s\S](original|dubbed-auto|dubbed|descriptive|secondary)/);
  if (!m) return undefined;
  return m[1] === 'original' ? 'original' : m[1] === 'dubbed' ? 'dub' : m[1] === 'dubbed-auto' ? 'auto-dub' : 'other';
}

/** Marks exactly one audio track of an HLS master playlist as default (YouTube marks none). */
export function chooseHlsAudio(body: string, pref: AudioPreference): string {
  const lines = body.split('\n');
  const attr = (line: string, name: string) => line.match(new RegExp(`[:,]${name}="([^"]*)"`))?.[1];
  const groups = new Map<string, { lang?: string; kind?: AudioKind; line: number }[]>();
  lines.forEach((l, line) => {
    if (!l.startsWith('#EXT-X-MEDIA:') || !/[:,]TYPE=AUDIO\b/.test(l)) return;
    const g = attr(l, 'GROUP-ID') ?? '';
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g)!.push({ lang: attr(l, 'LANGUAGE'), kind: kindFromXtags(attr(l, 'YT-EXT-XTAGS')), line });
  });
  for (const tracks of groups.values()) {
    const chosen = chooseAudio(tracks, pref);
    for (const t of tracks) {
      // AUTOSELECT=NO: otherwise Safari's own player picks the language of the device
      const on = t === chosen ? 'YES' : 'NO';
      lines[t.line] = `${lines[t.line].trimEnd().replace(/,(DEFAULT|AUTOSELECT)=(YES|NO)/g, '')},DEFAULT=${on},AUTOSELECT=${on}`;
    }
  }
  return lines.join('\n');
}
