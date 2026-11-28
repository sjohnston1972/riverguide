-- Keep the quota after deleting the report, without keeping its id, note or device.
CREATE TABLE deleted_report_usage (
  day TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, ip_hash)
);

CREATE TRIGGER count_deleted_report BEFORE DELETE ON reports
WHEN substr(OLD.created_at, 1, 10) = date('now')
BEGIN
  INSERT INTO deleted_report_usage (day, ip_hash, count)
  VALUES (substr(OLD.created_at, 1, 10), OLD.ip_hash, 1)
  ON CONFLICT (day, ip_hash) DO UPDATE SET count = count + 1;
END;

-- Reports hidden before this migration (deleted by their author through the old endpoint, or hidden
-- by a moderator) are left in place: the two can't be told apart, so clearing them is a manual choice.

CREATE INDEX reports_missing_level ON reports(station_no, paddled_at)
WHERE level IS NULL AND hidden = 0;
