-- Demo data: 3 events x 1000 seats (rows A-T, 50 seats each).
-- Event 1's seats get ids 1-1000, which the race test relies on.
INSERT INTO events (name, venue, starts_at) VALUES
  ('Arijit Singh Live', 'Bangalore Palace Grounds', now() + interval '30 days'),
  ('IPL Final Screening', 'Chinnaswamy Fan Zone',   now() + interval '45 days'),
  ('Tech Talk: Kubernetes', 'VIT Anna Auditorium',   now() + interval '60 days');

INSERT INTO seats (event_id, label)
SELECT e.id, chr(65 + (g - 1) / 50) || ((g - 1) % 50 + 1)::text
  FROM events e CROSS JOIN generate_series(1, 1000) AS g
 ORDER BY e.id, g;
