CREATE TABLE events (
  id         SERIAL PRIMARY KEY,
  name       TEXT        NOT NULL,
  venue      TEXT        NOT NULL,
  starts_at  TIMESTAMPTZ NOT NULL
);

CREATE TABLE seats (
  id        SERIAL PRIMARY KEY,
  event_id  INT  NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  label     TEXT NOT NULL,
  UNIQUE (event_id, label)
);

CREATE TABLE bookings (
  id          BIGSERIAL PRIMARY KEY,
  event_id    INT         NOT NULL REFERENCES events(id),
  seat_id     INT         NOT NULL REFERENCES seats(id),
  user_id     TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  -- THE double-booking guarantee. Postgres enforces this atomically, even across
  -- 50 pods racing on the same seat. Everything in Redis is just an optimisation.
  CONSTRAINT one_booking_per_seat UNIQUE (seat_id)
);

CREATE INDEX bookings_event_id_idx ON bookings (event_id);
CREATE INDEX seats_event_id_idx ON seats (event_id);
