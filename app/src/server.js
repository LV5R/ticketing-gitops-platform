'use strict';

const config = require('./config');
const { app, state } = require('./app');
const { pool } = require('./db');
const { redis } = require('./redis');
const log = require('./log');

const server = app.listen(config.port, () => {
  log.info('listening', { port: config.port, version: config.version });
});
// Keep-alive must outlive the load balancer's idle timeout, or the LB reuses a socket we closed (random 502s).
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

// Graceful shutdown. On a rollout or scale-down, Kubernetes sends SIGTERM and removes the pod
// from Service endpoints IN PARALLEL. Endpoint removal takes a few seconds to propagate, so:
//   1. fail readiness immediately
//   2. keep serving for DRAIN_DELAY_MS (traffic that is already routed here still succeeds)
//   3. stop accepting connections, finish in-flight requests, close pools, exit 0
// terminationGracePeriodSeconds (default 30s) must be larger than all of this.
function shutdown(signal) {
  if (state.shuttingDown) return;
  state.shuttingDown = true;
  log.info('shutdown started', { signal, drainDelayMs: config.drainDelayMs });

  setTimeout(() => {
    log.error('shutdown timed out, forcing exit');
    process.exit(1);
  }, config.shutdownTimeoutMs).unref();

  setTimeout(() => {
    server.close(async () => {
      await pool.end().catch(() => {});
      redis.disconnect();
      log.info('shutdown complete');
      process.exit(0);
    });
  }, config.drainDelayMs);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
