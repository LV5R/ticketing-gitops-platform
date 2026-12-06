'use strict';

const client = require('prom-client');
const config = require('./config');

const register = new client.Registry();
// Every series carries the app version, so a Prometheus query can compare canary against stable.
register.setDefaultLabels({ app: 'ticketing-api', version: config.version });
client.collectDefaultMetrics({ register }); // CPU, memory, event-loop lag, GC

// RED metrics: Rate, Errors, Duration.
const httpRequests = new client.Counter({
  name: 'http_requests_total',
  help: 'HTTP requests by route template, method and status code',
  labelNames: ['method', 'route', 'status_code'],
  registers: [register],
});

const httpDuration = new client.Histogram({
  name: 'http_request_duration_seconds',
  help: 'HTTP request latency',
  labelNames: ['method', 'route', 'status_code'],
  // Buckets chosen around our p95 target; histogram_quantile() interpolates between them.
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.2, 0.3, 0.5, 1, 2.5],
  registers: [register],
});

const bookings = new client.Counter({
  name: 'bookings_total',
  help: 'Booking attempts by result (created | conflict | not_found | error)',
  labelNames: ['result'],
  registers: [register],
});

const redisFallback = new client.Counter({
  name: 'redis_fallback_total',
  help: 'Operations that skipped Redis because it was unavailable',
  labelNames: ['op'],
  registers: [register],
});

// Express middleware. IMPORTANT: label by route TEMPLATE (/api/events/:id/seats),
// never by raw URL (/api/events/17/seats). Raw URLs create one time series per ID,
// a "cardinality explosion" that can take down Prometheus.
function httpMetricsMiddleware(req, res, next) {
  const end = httpDuration.startTimer();
  res.on('finish', () => {
    const route = req.route ? `${req.baseUrl}${req.route.path}` : 'unmatched';
    const labels = { method: req.method, route, status_code: String(res.statusCode) };
    httpRequests.inc(labels);
    end(labels);
  });
  next();
}

module.exports = { register, httpMetricsMiddleware, bookings, redisFallback };
