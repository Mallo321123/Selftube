import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// Fake gluetun control server: every start picks the next exit IP.
let status = 'running';
let ipIndex = 0;
let calls: string[] = [];
let sameIpOnce = false;
let hideIp = false; // gluetun hasn't found out its public IP (yet)
let failStarts = 0;
const IPS = ['198.51.100.1', '198.51.100.2', '198.51.100.3', '198.51.100.4'];
const KEY = 'test-key';

const server = http.createServer((req, res) => {
  if (req.headers['x-api-key'] !== KEY) {
    res.writeHead(401).end();
    return;
  }
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    calls.push(`${req.method} ${req.url}${body ? ` ${body}` : ''}`);
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/vpn/status' && req.method === 'GET') return res.end(JSON.stringify({ status }));
    if (req.url === '/v1/vpn/status' && req.method === 'PUT') {
      const next = JSON.parse(body).status;
      if (next === 'running' && failStarts-- > 0) return res.writeHead(500).end();
      if (next === 'running' && status !== 'running') {
        if (sameIpOnce) sameIpOnce = false;
        else ipIndex = (ipIndex + 1) % IPS.length;
      }
      status = next;
      return res.end(JSON.stringify({ outcome: 'ok' }));
    }
    if (req.url === '/v1/publicip/ip') return res.end(JSON.stringify({ public_ip: status === 'running' && !hideIp ? IPS[ipIndex] : '' }));
    res.writeHead(404).end();
  });
});

let vpn: typeof import('./vpn.js');

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  process.env.VPN_CONTROL_URL = `http://127.0.0.1:${port}`;
  process.env.VPN_CONTROL_API_KEY = KEY;
  process.env.VPN_POLL_MS = '5';
  process.env.VPN_BOT_THRESHOLD = '3';
  vpn = await import('./vpn.js');
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  vpn._resetVpnState();
  status = 'running';
  ipIndex = 0;
  calls = [];
  sameIpOnce = false;
  hideIp = false;
  failStarts = 0;
});

describe('vpn rotation', () => {
  it('stops and restarts the VPN and picks up the new exit IP', async () => {
    let notified = 0;
    vpn.onVpnRotated(() => notified++);
    expect(await vpn.rotateVpn('test', true)).toBe(true);
    expect(calls).toContain('PUT /v1/vpn/status {"status":"stopped"}');
    expect(calls).toContain('PUT /v1/vpn/status {"status":"running"}');
    const s = await vpn.vpnState();
    expect(s.ip).toBe(IPS[1]);
    expect(s.rotations).toBe(1);
    expect(s.lastError).toBeUndefined();
    expect(notified).toBe(1);
  });

  it('retries once when the same exit IP comes back', async () => {
    sameIpOnce = true;
    await vpn.rotateVpn('test', true);
    expect(calls.filter((c) => c.endsWith('{"status":"running"}'))).toHaveLength(2);
    expect((await vpn.vpnState()).ip).toBe(IPS[1]);
  });

  it('keeps switching until the canary passes and remembers blocked IPs', async () => {
    const verdicts: Record<string, 'ok' | 'blocked'> = { [IPS[1]]: 'blocked', [IPS[2]]: 'blocked', [IPS[3]]: 'ok' };
    vpn.setCanary(async () => verdicts[IPS[ipIndex]] ?? 'ok');
    expect(await vpn.rotateVpn('test', true)).toBe(true);
    let s = await vpn.vpnState();
    expect(s.ip).toBe(IPS[3]);
    expect(s.rotations).toBe(3);
    expect(s.history.find((h) => h.ip === IPS[1])?.status).toBe('blocked');
    expect(s.history.find((h) => h.ip === IPS[3])?.status).toBe('ok');

    // next rotation: IP 0 is new, 1 and 2 are skipped without testing
    verdicts[IPS[0]] = 'blocked';
    let canaryCalls = 0;
    vpn.setCanary(async () => (canaryCalls++, verdicts[IPS[ipIndex]] ?? 'ok'));
    await vpn.rotateVpn('again', true);
    s = await vpn.vpnState();
    expect(canaryCalls).toBe(1); // only IP 0 was tested, 1+2 skipped, 3 = the one we left
    expect(s.lastError).toMatch(/alle von YouTube blockiert/);
    vpn.setCanary(async () => 'ok');
  });

  it('gives up after VPN_MAX_ATTEMPTS', async () => {
    vpn.setCanary(async () => 'blocked');
    expect(await vpn.rotateVpn('test', true)).toBe(false);
    const puts = calls.filter((c) => c.endsWith('{"status":"running"}'));
    expect(puts).toHaveLength(5);
    vpn.setCanary(async () => 'ok');
  });

  it('respects the cooldown for automatic rotations', async () => {
    expect(await vpn.rotateVpn('auto')).toBe(true);
    expect(await vpn.rotateVpn('auto again')).toBe(false);
    expect(await vpn.rotateVpn('manual', true)).toBe(true);
  });

  it('rotates after repeated bot checks only', async () => {
    vpn.reportBotSignal(true);
    vpn.reportBotSignal(true);
    vpn.reportBotSignal(false); // a success resets the streak
    vpn.reportBotSignal(true);
    vpn.reportBotSignal(true);
    expect(calls.some((c) => c.startsWith('PUT'))).toBe(false);
    vpn.reportBotSignal(true);
    await new Promise((r) => setTimeout(r, 200));
    expect(calls.some((c) => c.startsWith('PUT'))).toBe(true);
  });

  it('the periodic check rotates away from a blocked IP', async () => {
    vpn.setCanary(async () => (ipIndex === 0 ? 'blocked' : 'ok'));
    await vpn.vpnHealthTick();
    const s = await vpn.vpnState();
    expect(s.ip).toBe(IPS[1]);
    expect(s.history.find((h) => h.ip === IPS[0])?.status).toBe('blocked');
    vpn.setCanary(async () => 'ok');
  });

  it('summary: unknown until tested, then the verdict of the current node', async () => {
    expect(vpn.vpnSummary()).toEqual({ enabled: true, status: 'unknown' }); // nothing tested yet
    let release!: (v: 'ok' | 'blocked' | 'unknown') => void;
    vpn.setCanary(() => new Promise((r) => (release = r)));
    const tick = vpn.vpnHealthTick();
    await new Promise((r) => setTimeout(r, 50));
    expect(vpn.vpnSummary().status).toBe('unknown'); // IP known, canary still running
    release('ok');
    await tick;
    expect(vpn.vpnSummary()).toMatchObject({ status: 'ok', checkedAt: expect.any(String) });

    // while switching: "switching"; the new node is unknown until its canary answered
    let release2: ((v: 'ok' | 'blocked' | 'unknown') => void) | undefined;
    vpn.setCanary(() => new Promise((r) => (release2 = r)));
    const rot = vpn.rotateVpn('test', true);
    expect(vpn.vpnSummary().status).toBe('switching');
    while (!release2) await new Promise((r) => setTimeout(r, 5));
    vpn.setCanary(async () => 'unknown');
    release2('unknown'); // test failed without a verdict, and so do the repetitions
    await rot;
    expect(vpn.vpnSummary()).toEqual({ enabled: true, status: 'unknown', checkedAt: undefined });

    // all tested nodes blocked: the current one shows as blocked
    vpn.setCanary(async () => 'blocked');
    expect(await vpn.rotateVpn('test', true)).toBe(false);
    expect(vpn.vpnSummary().status).toBe('blocked');
    vpn.setCanary(async () => 'ok');
  });

  it('tests a server even if its IP stays unknown for a while', async () => {
    hideIp = true;
    let canaryCalls = 0;
    vpn.setCanary(async () => (canaryCalls++, ipIndex === 1 ? 'blocked' : 'ok'));
    expect(await vpn.rotateVpn('test', true)).toBe(true);
    expect(canaryCalls).toBe(2); // the first new server was blocked, so it went on
    expect(vpn.vpnSummary().status).toBe('ok');
    // once gluetun knows the IP, it gets the verdict of the test
    hideIp = false;
    const s = await vpn.vpnState();
    expect(s.lastError).toBeUndefined();
    expect(s.history.find((h) => h.ip === IPS[2])).toMatchObject({ status: 'ok', checkedAt: expect.any(String) });
  });

  it('repeats a test without a result', async () => {
    let n = 0;
    vpn.setCanary(async () => {
      if (++n === 1) throw new Error('tunnel not ready');
      return n === 2 ? 'unknown' : 'ok';
    });
    await vpn.rotateVpn('test', true);
    expect(n).toBe(3);
    expect(vpn.vpnSummary().status).toBe('ok');
    vpn.setCanary(async () => 'ok');
  });

  it('checks untested servers soon, tested ones at the regular interval', async () => {
    expect(vpn.checkDue()).toBe(true);
    vpn.setCanary(async () => 'unknown');
    await vpn.vpnHealthTick();
    const now = Date.now();
    expect(vpn.checkDue(now)).toBe(false);
    expect(vpn.checkDue(now + 61_000)).toBe(true);
    vpn.setCanary(async () => 'ok');
    await vpn.vpnHealthTick();
    expect(vpn.checkDue(now + 5 * 60_000)).toBe(false);
    expect(vpn.checkDue(now + 16 * 60_000)).toBe(true);
    // gluetun reconnected on its own, noticed by the settings page: test right away
    ipIndex = 2;
    await vpn.vpnState();
    expect(vpn.vpnSummary().status).toBe('unknown');
    expect(vpn.checkDue()).toBe(true);
  });

  it('tries the next server if one does not come up', async () => {
    failStarts = 1;
    vpn.setCanary(async () => 'ok');
    expect(await vpn.rotateVpn('test', true)).toBe(true);
    expect((await vpn.vpnState()).lastError).toBeUndefined();
    expect(vpn.vpnSummary().status).toBe('ok');
  });

  it('detects bot-check messages', () => {
    expect(vpn.isBotCheck(['VISIONOS: LOGIN_REQUIRED: Melde dich an, damit wir sehen, dass du kein Bot bist'])).toBe(true);
    expect(vpn.isBotCheck(["yt-dlp: ERROR: Sign in to confirm you're not a bot"])).toBe(true);
    expect(vpn.isBotCheck(["yt-dlp: ERROR: [youtube] x: Sign in to confirm you're human."])).toBe(true);
    expect(vpn.isBotCheck(['IOS: stream URL rejected (403 / PO token required)'])).toBe(false);
  });

  it('canary bot wall ignores age-restricted and private videos', () => {
    expect(vpn.isBotWall("LOGIN_REQUIRED: Sign in to confirm you're not a bot")).toBe(true);
    expect(vpn.isBotWall('LOGIN_REQUIRED: Melde dich an, damit wir sehen, dass du kein Bot bist')).toBe(true);
    expect(vpn.isBotWall('LOGIN_REQUIRED: Sign in to confirm your age')).toBe(false);
    expect(vpn.isBotWall('LOGIN_REQUIRED: This video is private')).toBe(false);
    expect(vpn.isBotWall('ERROR: Video unavailable')).toBe(false);
  });
});
