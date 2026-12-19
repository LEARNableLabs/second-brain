CREATE TABLE recap_revisions (
  date TEXT PRIMARY KEY NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  completed INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER NOT NULL DEFAULT 0
);

INSERT INTO recap_revisions (date)
SELECT DISTINCT date FROM captures WHERE date NOT IN (SELECT date FROM removed_days);

CREATE TRIGGER recap_capture_insert AFTER INSERT ON captures
BEGIN
  INSERT INTO recap_revisions (date) VALUES (NEW.date)
  ON CONFLICT(date) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER recap_capture_update AFTER UPDATE OF source, title, domain ON captures
WHEN OLD.source IS NOT NEW.source OR OLD.title IS NOT NEW.title OR OLD.domain IS NOT NEW.domain
BEGIN
  INSERT INTO recap_revisions (date) VALUES (NEW.date)
  ON CONFLICT(date) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER recap_passage_insert AFTER INSERT ON saved_passages
BEGIN
  INSERT INTO recap_revisions (date) VALUES (NEW.date)
  ON CONFLICT(date) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER recap_passage_update AFTER UPDATE OF text ON saved_passages WHEN OLD.text IS NOT NEW.text
BEGIN
  INSERT INTO recap_revisions (date) VALUES (NEW.date)
  ON CONFLICT(date) DO UPDATE SET revision = revision + 1;
END;

CREATE TRIGGER recap_passage_delete AFTER DELETE ON saved_passages
WHEN NOT EXISTS (SELECT 1 FROM removed_days WHERE date = OLD.date)
BEGIN
  UPDATE recap_revisions SET revision = revision + 1 WHERE date = OLD.date;
END;

CREATE TRIGGER recap_remove_day AFTER INSERT ON removed_days
BEGIN
  DELETE FROM recap_revisions WHERE date = NEW.date;
END;

PRAGMA user_version = 7;
