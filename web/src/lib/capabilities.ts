type DecodingInfo = (c: MediaDecodingConfiguration) => Promise<MediaCapabilitiesDecodingInfo>;

/**
 * Makes "can this be decoded?" queries cheap. Shaka asks for every combination
 * of video and audio track; with 20 dubbed languages that is almost 2000
 * queries, and Firefox takes about 35 ms for each, one after the other (a
 * minute until playback). The answer depends on codec, size and frame rate of
 * the video and on the audio codec – not on the exact bitrate or on which
 * video is combined with which audio. So both are asked separately and once.
 */
export function cachedDecodingInfo(query: DecodingInfo): DecodingInfo {
  const cache = new Map<string, Promise<MediaCapabilitiesDecodingInfo>>();
  const ask = (c: MediaDecodingConfiguration) => {
    const { bitrate: _v, framerate, ...video } = c.video ?? ({} as VideoConfiguration);
    const { bitrate: _a, ...audio } = c.audio ?? ({} as AudioConfiguration);
    const key = JSON.stringify([c.type, video, framerate && Math.round(framerate), audio]);
    let r = cache.get(key);
    if (!r) {
      r = query(c);
      r.catch(() => cache.delete(key));
      cache.set(key, r);
    }
    return r;
  };
  return async (c) => {
    if ('keySystemConfiguration' in c && c.keySystemConfiguration) return query(c); // DRM: never used here
    if (!c.video || !c.audio) return ask(c);
    const [v, a] = await Promise.all([ask({ type: c.type, video: c.video }), ask({ type: c.type, audio: c.audio })]);
    return { ...plain(v), supported: v.supported && a.supported, smooth: v.smooth && a.smooth, powerEfficient: v.powerEfficient && a.powerEfficient };
  };
}

// the properties of a native result are getters, which a spread would drop
const plain = (i: MediaCapabilitiesDecodingInfo) => ({ supported: i.supported, smooth: i.smooth, powerEfficient: i.powerEfficient, keySystemAccess: null }) as MediaCapabilitiesDecodingInfo;

export function installCachedDecodingInfo(): void {
  const mc = navigator.mediaCapabilities;
  if (mc?.decodingInfo) mc.decodingInfo = cachedDecodingInfo(mc.decodingInfo.bind(mc)) as typeof mc.decodingInfo;
}
