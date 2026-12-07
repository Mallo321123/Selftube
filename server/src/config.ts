import { randomBytes } from 'node:crypto';

const env = process.env;

function int(v: string | undefined, d: number): number {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : d;
}

const publicUrl = (env.PUBLIC_URL ?? 'http://localhost:3000').replace(/\/$/, '');

if (env.NODE_ENV === 'production' && (!env.APP_SECRET || env.APP_SECRET.length < 16 || /change-me/.test(env.APP_SECRET))) {
  console.error('[config] APP_SECRET must be set to a random value of at least 16 characters (openssl rand -hex 32).');
  process.exit(1);
}

/**
 * Which proxies may set X-Forwarded-For. Default: private networks only, so a
 * client talking to the port directly can't fake its IP to dodge rate limits.
 * Accepts "true"/"false" or a comma list of IPs/CIDRs/keywords (loopback, linklocal, uniquelocal).
 */
function trustProxy(v: string | undefined): boolean | string {
  if (!v) return 'loopback,linklocal,uniquelocal';
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

export const config = {
  port: int(env.PORT, 3000),
  host: env.HOST ?? '0.0.0.0',
  trustProxy: trustProxy(env.TRUST_PROXY),
  /** Requests per minute and user for endpoints that query YouTube. */
  apiRateLimit: int(env.API_RATE_LIMIT, 120),
  databaseUrl: env.DATABASE_URL ?? 'postgres://selftube:selftube@localhost:5432/selftube',
  appSecret: env.APP_SECRET ?? randomBytes(32).toString('hex'),
  publicUrl,
  cookieSecure: env.COOKIE_SECURE ? env.COOKIE_SECURE === 'true' : publicUrl.startsWith('https://'),
  /** 'open' = anyone can register, 'closed' = only admins create users. First user may always register. */
  registration: (env.REGISTRATION ?? 'closed') as 'open' | 'closed',
  sessionDays: int(env.SESSION_DAYS, 90),

  feedRefreshMinutes: int(env.FEED_REFRESH_MINUTES, 30),
  feedConcurrency: int(env.FEED_CONCURRENCY, 4),

  /** InnerTube clients tried (in order) to resolve stream URLs. */
  ytClients: (env.YT_CLIENTS ?? 'VISIONOS,IOS,ANDROID_VR,TV_SIMPLY').split(',').map((s) => s.trim()).filter(Boolean),
  ytLang: env.YT_LANG ?? 'de',
  ytRegion: env.YT_REGION ?? 'DE',
  /** Optional HTTP(S) proxy for all requests to YouTube (incl. video streams). */
  ytProxy: env.YT_PROXY || undefined,
  ytdlpPath: env.YTDLP_PATH ?? 'yt-dlp',
  ytdlpEnabled: env.YTDLP_ENABLED !== 'false',
  /** Extra yt-dlp arguments, e.g. "--js-runtimes node". */
  ytdlpExtraArgs: (env.YTDLP_EXTRA_ARGS ?? '').split(/\s+/).filter(Boolean),
  /** Command run daily to keep yt-dlp current (set in the Docker image). */
  ytdlpUpdateCmd: env.YTDLP_UPDATE_CMD || undefined,

  sponsorblockApi: (env.SPONSORBLOCK_API ?? 'https://sponsor.ajay.app').replace(/\/$/, ''),
  dearrowThumbApi: (env.DEARROW_THUMB_API ?? 'https://dearrow-thumb.ajay.app').replace(/\/$/, ''),
  /** e.g. http://pot-provider:4416 – empty disables PO tokens */
  potProviderUrl: (env.POT_PROVIDER_URL ?? '').replace(/\/$/, ''),
  rydApi: (env.RYD_API ?? 'https://returnyoutubedislikeapi.com').replace(/\/$/, ''),

  /** Optional gluetun control server for automatic VPN server rotation. */
  vpn: {
    controlUrl: (env.VPN_CONTROL_URL || '').replace(/\/$/, '') || undefined,
    apiKey: env.VPN_CONTROL_API_KEY || undefined,
    autoRotate: env.VPN_AUTO_ROTATE !== 'false',
    /** Minimum minutes between automatic rotations. */
    cooldownMin: int(env.VPN_ROTATE_COOLDOWN_MINUTES, 10),
    /** Consecutive bot checks (even if yt-dlp still worked) before rotating. */
    botThreshold: int(env.VPN_BOT_THRESHOLD, 3),
    /** Server switches per rotation until one passes the test request. */
    maxAttempts: Math.max(1, int(env.VPN_MAX_ATTEMPTS, 5)),
    /** Minutes between background checks of the current exit IP (0 = off). */
    canaryMinutes: int(env.VPN_CHECK_MINUTES, 15),
    /** Public, long-lived video used for the test request. */
    canaryVideo: /^[\w-]{11}$/.test(env.VPN_CHECK_VIDEO ?? '') ? env.VPN_CHECK_VIDEO! : 'jNQXAC9IVRw',
    pollMs: int(env.VPN_POLL_MS, 1000),
  },

  /** Server archive / downloads (yt-dlp + ffmpeg). */
  archive: {
    dir: env.ARCHIVE_DIR ?? './data/archive',
    /** parallel yt-dlp downloads – keep low, every download is YouTube traffic */
    concurrency: Math.max(1, int(env.ARCHIVE_CONCURRENCY, 1)),
    /** quota for users without an individual one (admin can change it in the UI) */
    defaultQuotaMb: int(env.ARCHIVE_DEFAULT_QUOTA_GB, 10) * 1024,
    /** hours a client download stays on the server */
    downloadKeepHours: int(env.DOWNLOAD_KEEP_HOURS, 6),
    /** temporary downloads of one user that may lie on the server at once */
    downloadLimitMb: int(env.DOWNLOAD_LIMIT_GB, 20) * 1024,
    /** always keep this much disk space free */
    minFreeMb: int(env.ARCHIVE_MIN_FREE_GB, 5) * 1024,
    ffmpegPath: env.FFMPEG_PATH ?? 'ffmpeg',
  },

  google: {
    clientId: env.GOOGLE_CLIENT_ID || undefined,
    clientSecret: env.GOOGLE_CLIENT_SECRET || undefined,
  },

  staticDir: env.STATIC_DIR,
  logLevel: env.LOG_LEVEL ?? 'info',
};

export type Config = typeof config;
