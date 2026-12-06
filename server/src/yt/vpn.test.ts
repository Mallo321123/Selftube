import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

// Fake gluetun control server: every start picks the next exit IP.
let status = 'running';
let ipIndex = 0;
let calls: string[] = [];
let sameIpOnce = false;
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
      if (next === 'running' && status !== 'running') {
        if (sameIpOnce) sameIpOnce = false;
        else ipIndex = (ipIndex + 1) % IPS.length;
      }
      status = next;
      return res.end(JSON.stringify({ outcome: 'ok' }));
    }
    if (req.url === '/v1/publicip/ip') return res.end(JSON.stringify({ public_ip: status === 'running' ? IPS[ipIndex] : '' }));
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

  it('detects bot-check messages', () => {
    expect(vpn.isBotCheck(['VISIONOS: LOGIN_REQUIRED: Melde dich an, damit wir sehen, dass du kein Bot bist'])).toBe(true);
    expect(vpn.isBotCheck(["yt-dlp: ERROR: Sign in to confirm you're not a bot"])).toBe(true);
    expect(vpn.isBotCheck(['IOS: stream URL rejected (403 / PO token required)'])).toBe(false);
  });
});
