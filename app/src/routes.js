'use strict';

const express = require('express');
const config = require('./config');
const { pool } = require('./db');
const { redis } = require('./redis');
const metrics = require('./metrics');

const router = express.Router();
const EVENTS_CACHE_KEY = 'cache:events';

const toPositiveInt = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};

// GET /api/events: cache-aside with a short TTL. A cache miss or a Redis outage reads from Postgres.
router.get('/events', async (req, res) => {
  try {
    const cached = await redis.get(EVENTS_CACHE_KEY);
    if (cached) return res.json(JSON.parse(cached));
  } catch {
    metrics.redisFallback.inc({ op: 'cache_read' });
  }

  const { rows } = await pool.query(
    `SELECT e.id, e.name, e.venue, e.starts_at,
            COUNT(s.id)::int AS total_seats
       FROM events e LEFT JOIN seats s ON s.event_id = e.id
      GROUP BY e.id ORDER BY e.starts_at`
  );

  redis.set(EVENTS_CACHE_KEY, JSON.stringify(rows), 'EX', 30).catch(() => {
    metrics.redisFallback.inc({ op: 'cache_write' });
  });
  res.json(rows);
});

// GET /api/events/:id/seats: the seat map with booked flags. Always read from the source of truth.
router.get('/events/:id/seats', async (req, res) => {
  const eventId = toPositiveInt(req.params.id);
  if (!eventId) return res.status(400).json({ error: 'invalid event id' });

  const { rows } = await pool.query(
    `SELECT s.id, s.label, (b.id IS NOT NULL) AS booked
       FROM seats s LEFT JOIN bookings b ON b.seat_id = s.id
      WHERE s.event_id = $1 ORDER BY s.id`,
    [eventId]
  );
  if (rows.length === 0) return res.status(404).json({ error: 'event not found' });
  res.json(rows);
});

// Layer 1: try to hold the seat in Redis (SET NX PX). Returns 'held', 'taken' or 'skipped'.
async function tryHold(key, owner) {
  try {
    const ok = await redis.set(key, owner, 'PX', config.holdTtlMs, 'NX');
    return ok === 'OK' ? 'held' : 'taken';
  } catch {
    metrics.redisFallback.inc({ op: 'seat_hold' });
    return 'skipped'; // Redis down: rely on Postgres alone
  }
}

// POST /api/bookings  { eventId, seatId, userId }
router.post('/bookings', async (req, res) => {
  const eventId = toPositiveInt(req.body?.eventId);
  const seatId = toPositiveInt(req.body?.seatId);
  const userId = typeof req.body?.userId === 'string' ? req.body.userId.slice(0, 64) : '';
  if (!eventId || !seatId || !userId) {
    return res.status(400).json({ error: 'eventId, seatId (positive ints) and userId (string) are required' });
  }

  const holdKey = `hold:${eventId}:${seatId}`;
  const hold = await tryHold(holdKey, userId);
  if (hold === 'taken') {
    // Fast rejection: another user holds or has booked this seat. No DB round trip.
    metrics.bookings.inc({ result: 'conflict' });
    return res.status(409).json({ error: 'seat already taken' });
  }

  try {
    // Layer 2, the real guarantee: a UNIQUE constraint on bookings.seat_id.
    // The INSERT ... SELECT also checks that the seat belongs to the event, in one statement.
    const { rows } = await pool.query(
      `INSERT INTO bookings (event_id, seat_id, user_id)
       SELECT $1, s.id, $3 FROM seats s WHERE s.id = $2 AND s.event_id = $1
       RETURNING id, event_id, seat_id, user_id, created_at`,
      [eventId, seatId, userId]
    );

    if (rows.length === 0) {
      metrics.bookings.inc({ result: 'not_found' });
      if (hold === 'held') await redis.releaseIfOwner(holdKey, userId).catch(() => {});
      return res.status(404).json({ error: 'seat not found for this event' });
    }

    metrics.bookings.inc({ result: 'created' });
    // Keep the Redis key: the seat is now permanently taken, and the key will just expire.
    return res.status(201).json(rows[0]);
  } catch (err) {
    if (err.code === '23505') {
      // unique_violation: someone else's INSERT committed first.
      metrics.bookings.inc({ result: 'conflict' });
      return res.status(409).json({ error: 'seat already taken' });
    }
    metrics.bookings.inc({ result: 'error' });
    if (hold === 'held') await redis.releaseIfOwner(holdKey, userId).catch(() => {});
    throw err; // goes to the error handler -> 500
  }
});

module.exports = { router };
