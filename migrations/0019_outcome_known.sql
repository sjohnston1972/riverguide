-- The UK date each checked peak was filled in (worker/learning.ts checkSnapshots), so the learner replays
-- each day with only the peaks SEPA had published by then. Rows checked before this have none; the
-- learner then assumes the usual two days after the day the peak belongs to.
-- Safe to apply before the code that writes it: the earlier code ignores the columns.
ALTER TABLE outlook_snapshots ADD COLUMN actual_t1_known TEXT;
ALTER TABLE outlook_snapshots ADD COLUMN actual_t2_known TEXT;
