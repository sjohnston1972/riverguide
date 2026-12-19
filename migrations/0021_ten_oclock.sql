-- The Accuracy page (worker/accuracy.ts): what each forecast is checked against, and what was shown.
-- The level at 10:00 UK time on the day after each snapshot and the day after that, from SEPA's
-- 15-minute readings, alongside the daily peaks (actual_t1, actual_t2) the forecast is really of.
ALTER TABLE outlook_snapshots ADD COLUMN actual10_t1 REAL;
ALTER TABLE outlook_snapshots ADD COLUMN actual10_t2 REAL;
-- The day after as the site showed it, like shown_t1 (0020); null when that figure was left out.
ALTER TABLE outlook_snapshots ADD COLUMN shown_t2 REAL;
ALTER TABLE outlook_snapshots ADD COLUMN shown_t2_lo REAL;
ALTER TABLE outlook_snapshots ADD COLUMN shown_t2_hi REAL;
-- No learned correction or day-after demotion had ever been switched on when this was written
-- (19 Dec 2026), so for every row before it the model's own figures are the ones shown.
UPDATE outlook_snapshots SET shown_t2 = t2, shown_t2_lo = t2_lo, shown_t2_hi = t2_hi WHERE shown_basis = 'model';
