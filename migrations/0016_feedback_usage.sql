CREATE TABLE feedback_usage (
  day TEXT NOT NULL,
  ip_hash TEXT NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (day, ip_hash)
);
