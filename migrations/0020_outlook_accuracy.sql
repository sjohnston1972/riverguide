-- Tomorrow's outlook as the site showed it when each snapshot was taken (with any learned correction
-- and the rain-day estimate), so published accuracy describes what people saw, not the raw model.
-- Rows saved before this have none; until corrections switch on the two are the same.
ALTER TABLE outlook_snapshots ADD COLUMN shown_t1 REAL;
ALTER TABLE outlook_snapshots ADD COLUMN shown_t1_lo REAL;
ALTER TABLE outlook_snapshots ADD COLUMN shown_t1_hi REAL;

-- Small figures worked out by the daily jobs for pages to read (key -> JSON).
CREATE TABLE IF NOT EXISTS site_stats (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  at    TEXT NOT NULL
);
