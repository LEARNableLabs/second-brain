-- Refresh existing replays that have successfully extracted local content.
UPDATE recap_revisions SET revision = revision + 1
WHERE completed = revision AND EXISTS (
  SELECT 1 FROM content WHERE content.date = recap_revisions.date AND content.error IS NULL AND content.body IS NOT NULL
);

CREATE TRIGGER recap_content_insert AFTER INSERT ON content
WHEN NEW.error IS NULL AND NEW.body IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM removed_days WHERE date = NEW.date)
BEGIN
  UPDATE recap_revisions SET revision = revision + 1 WHERE date = NEW.date;
END;

CREATE TRIGGER recap_content_update AFTER UPDATE OF body, content_type, word_count, error ON content
WHEN (OLD.body IS NOT NEW.body OR OLD.content_type IS NOT NEW.content_type
  OR OLD.word_count IS NOT NEW.word_count OR OLD.error IS NOT NEW.error)
  AND (OLD.body IS NOT NULL OR NEW.body IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM removed_days WHERE date = NEW.date)
BEGIN
  UPDATE recap_revisions SET revision = revision + 1 WHERE date = NEW.date;
END;

PRAGMA user_version = 8;
