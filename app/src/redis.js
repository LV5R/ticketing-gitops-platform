'use strict';

const Redis = require('ioredis');
const config = require('./config');
const log = require('./log');

// Redis is an optimisation (seat holds + cache), NOT the source of truth.
// So we configure it to fail fast instead of queueing commands while disconnected:
// if Redis is down, the request skips Redis and Postgres still guarantees correctness.
const redis = new Redis(config.redisUrl, {
  enableOfflineQueue: false, // reject immediately when not connected
  maxRetriesPerRequest: 1,
  commandTimeout: 250, // ms; a hung Redis must not hang the request
  connectTimeout: 1000,
  retryStrategy: (times) => Math.min(times * 200, 2000), // keep reconnecting in the background
});

let lastErrorLog = 0;
redis.on('error', (err) => {
  // Throttle: during a Redis outage this would otherwise log thousands of lines.
  const now = Date.now();
  if (now - lastErrorLog > 5000) {
    lastErrorLog = now;
    log.warn('redis unavailable', { err: err.message });
  }
});

// Release a hold only if it is still ours. GET + DEL as two commands would be a race:
// our hold could expire and be taken by another user between the two calls.
// A Lua script runs atomically inside Redis.
redis.defineCommand('releaseIfOwner', {
  numberOfKeys: 1,
  lua: `
    if redis.call("GET", KEYS[1]) == ARGV[1] then
      return redis.call("DEL", KEYS[1])
    end
    return 0
  `,
});

module.exports = { redis };
