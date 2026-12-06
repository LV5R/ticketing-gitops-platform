'use strict';

// All configuration comes from environment variables (12-factor app).
// In Kubernetes these are set by the Deployment / Helm values, never baked into the image.
const num = (name, fallback) => {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : Number(v);
};

module.exports = {
  port: num('PORT', 3000),
  databaseUrl: process.env.DATABASE_URL || 'postgres://ticketing:ticketing@localhost:5432/ticketing',
  redisUrl: process.env.REDIS_URL || 'redis://localhost:6379',
  version: process.env.APP_VERSION || 'dev',
  pgPoolMax: num('PG_POOL_MAX', 10),
  holdTtlMs: num('HOLD_TTL_MS', 120000),
  // Delay between "I got SIGTERM" and "I stop accepting connections".
  // Gives kube-proxy / the gateway time to remove this pod from endpoints.
  drainDelayMs: num('DRAIN_DELAY_MS', 5000),
  shutdownTimeoutMs: num('SHUTDOWN_TIMEOUT_MS', 20000),
  // Fault injection: used to ship a deliberately broken release for the canary demo.
  faultErrorRate: num('FAULT_ERROR_RATE', 0), // 0.0 - 1.0
  faultLatencyMs: num('FAULT_LATENCY_MS', 0),
};
