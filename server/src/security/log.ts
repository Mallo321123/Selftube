import type { FastifyRequest } from 'fastify';

const WARN = /failed|blocked|throttled|limited|denied/;

/**
 * Structured security events (one JSON line each, via pino) – easy to pick up
 * with Wazuh/Loki/fail2ban: filter on `"security":true` and `event`.
 */
export function securityEvent(req: FastifyRequest, event: string, data: Record<string, unknown>): void {
  const entry = {
    security: true,
    event,
    ip: req.ip,
    ua: String(req.headers['user-agent'] ?? '').slice(0, 200),
    ...data,
  };
  if (WARN.test(event)) req.log.warn(entry, `security: ${event}`);
  else req.log.info(entry, `security: ${event}`);
}
