'use strict';

const express = require('express');
const config = require('./config');
const { pool } = require('./db');
const { redis } = require('./redis');
const metrics = require('./metrics');
const { faultMiddleware } = require('./faults');
const { router } = require('./routes');
const log = require('./log');

const state = { shuttingDown: false };

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '10kb' }));
app.use(metrics.httpMetricsMiddleware);

// LIVENESS: "is this process broken beyond repair?" Checks NOTHING external.
// If it checked Postgres, a DB blip would make kubelet restart EVERY pod at once.
app.get('/healthz', (req, res) => res.json({ status: 'ok' }));

// READINESS: "should this pod receive traffic right now?"
// It fails while shutting down and while Postgres is unreachable.
// Redis is reported but does not gate readiness, because the app works (more slowly) without it.
app.get('/readyz', async (req, res) => {
  if (state.shuttingDown) return res.status(503).json({ status: 'shutting_down' });
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ready', redis: redis.status });
  } catch (err) {
    res.status(503).json({ status: 'db_unavailable', error: err.message });
  }
});

app.get('/version', (req, res) => res.json({ version: config.version }));

app.get('/metrics', async (req, res) => {
  res.set('Content-Type', metrics.register.contentType);
  res.send(await metrics.register.metrics());
});

app.use('/api', faultMiddleware, router);

// Express 5 forwards rejected promises from async handlers here.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  log.error('unhandled error', { err: err.message, path: req.path });
  res.status(500).json({ error: 'internal error' });
});

module.exports = { app, state };
