-- Which predictor made each saved outlook (OUTLOOK_METHOD in src/shared/forecast.ts), so the daily
-- learning job only learns a gauge's corrections from outlooks made the way the site makes them now.
-- Rows saved before this have no method: they were all made by the first predictor (method 1).
-- Apply before deploying the code that writes it; the earlier code is unaffected by the new column.
ALTER TABLE outlook_snapshots ADD COLUMN method INTEGER;
