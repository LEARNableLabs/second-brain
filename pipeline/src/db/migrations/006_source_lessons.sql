CREATE TABLE source_lessons (
  date TEXT NOT NULL,
  url TEXT NOT NULL,
  lesson TEXT NOT NULL,
  PRIMARY KEY (date, url),
  FOREIGN KEY (date, url) REFERENCES saved_passages(date, url) ON DELETE CASCADE
);

CREATE TRIGGER invalidate_source_lesson AFTER UPDATE OF text ON saved_passages
WHEN OLD.text <> NEW.text
BEGIN
  DELETE FROM source_lessons WHERE date = OLD.date AND url = OLD.url;
END;

PRAGMA user_version = 6;
