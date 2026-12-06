'use strict';

const config = require('./config');

// Fault injection for the canary demo. A "bad release" is the same image deployed
// with FAULT_ERROR_RATE=0.3 (or FAULT_LATENCY_MS=800). Argo Rollouts should see the
// error rate / p95 rise in Prometheus and roll back automatically.
// Applied only to /api routes, so health checks keep passing (like a real subtle bug).
async function faultMiddleware(req, res, next) {
  if (config.faultLatencyMs > 0) {
    await new Promise((r) => setTimeout(r, config.faultLatencyMs));
  }
  if (config.faultErrorRate > 0 && Math.random() < config.faultErrorRate) {
    return res.status(500).json({ error: 'injected fault' });
  }
  next();
}

module.exports = { faultMiddleware };
