CREATE TABLE saved_passages (
  date TEXT NOT NULL,
  url TEXT NOT NULL,
  text TEXT NOT NULL,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (date, url),
  FOREIGN KEY (url, date) REFERENCES captures(url, date) ON DELETE CASCADE
);

PRAGMA user_version = 5;
