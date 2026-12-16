package org.learnablelabs.secondbrain;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import android.database.sqlite.SQLiteStatement;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashSet;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class LocalLibrary extends SQLiteOpenHelper {
    private static final String CREATE_LINKS = "CREATE TABLE links ("
            + "url TEXT NOT NULL, title TEXT NOT NULL, saved_at INTEGER NOT NULL, "
            + "saved_day TEXT NOT NULL, passage TEXT, passage_saved_at INTEGER, "
            + "capture_source TEXT NOT NULL DEFAULT 'manual', PRIMARY KEY (saved_day, url))";
    private static final String CREATE_REFLECTIONS = "CREATE TABLE reflections ("
            + "day TEXT PRIMARY KEY NOT NULL, prompt TEXT NOT NULL, content TEXT NOT NULL, revision TEXT NOT NULL)";
    private static final String CREATE_REMOVED_BACKUP_DAYS = "CREATE TABLE removed_backup_days (day TEXT PRIMARY KEY NOT NULL)";
    static final int PASSAGE_LIMIT = 1500;
    static final int REFLECTION_LIMIT = 4000;
    static final int LINK_BACKUP_LIMIT = 16 * 1024 * 1024;
    private static final long LAST_ARCHIVE_TIMESTAMP = 253402300799999L;
    private final Context context;

    static final class Reflection {
        final String prompt;
        final String text;
        final String revision;

        Reflection(String prompt, String text, String revision) {
            this.prompt = prompt;
            this.text = text;
            this.revision = revision;
        }
    }

    static final class BackupImport {
        final int links;
        final int reflections;

        BackupImport(int links, int reflections) {
            this.links = links;
            this.reflections = reflections;
        }
    }

    LocalLibrary(Context context) {
        super(context, new File(context.getNoBackupFilesDir(), "second-brain.db").getAbsolutePath(), null, 9);
        this.context = context.getApplicationContext();
    }

    @Override public void onConfigure(SQLiteDatabase database) {
        try (Cursor result = database.rawQuery("PRAGMA secure_delete = ON", null)) {
            if (!result.moveToFirst() || result.getInt(0) != 1) {
                throw new IllegalStateException("Could not enable secure deletion");
            }
        }
    }

    @Override public void onCreate(SQLiteDatabase database) {
        database.execSQL(CREATE_LINKS);
        database.execSQL("CREATE TABLE replays (id TEXT PRIMARY KEY NOT NULL, date TEXT NOT NULL, "
                + "content TEXT NOT NULL, import_order INTEGER NOT NULL, recall_draft TEXT NOT NULL DEFAULT '')");
        database.execSQL(CREATE_REFLECTIONS);
        database.execSQL(CREATE_REMOVED_BACKUP_DAYS);
    }

    @Override public void onUpgrade(SQLiteDatabase database, int oldVersion, int newVersion) {
        if (newVersion != 9 || oldVersion < 1 || oldVersion > 8) {
            throw new IllegalStateException("Missing database migration from " + oldVersion);
        }
        if (oldVersion == 1) {
            database.execSQL("ALTER TABLE links ADD COLUMN saved_day TEXT NOT NULL DEFAULT ''");
            database.execSQL("UPDATE links SET saved_day = strftime('%Y-%m-%d', saved_at / 1000, 'unixepoch', 'localtime')");
        }
        if (oldVersion < 3) {
            database.execSQL("ALTER TABLE links RENAME TO previous_links");
            database.execSQL(CREATE_LINKS);
            database.execSQL("INSERT INTO links (url, title, saved_at, saved_day) "
                    + "SELECT url, title, saved_at, saved_day FROM previous_links");
            database.execSQL("DROP TABLE previous_links");
        }
        if (oldVersion >= 3 && oldVersion < 5) {
            database.execSQL("ALTER TABLE links ADD COLUMN passage TEXT");
            database.execSQL("ALTER TABLE links ADD COLUMN passage_saved_at INTEGER");
        }
        if (oldVersion < 4) database.execSQL(CREATE_REFLECTIONS);
        if (oldVersion < 6) database.execSQL(CREATE_REMOVED_BACKUP_DAYS);
        if (oldVersion < 7) {
            database.execSQL("ALTER TABLE replays ADD COLUMN import_order INTEGER NOT NULL DEFAULT 0");
            database.execSQL("UPDATE replays SET import_order = rowid");
        }
        if (oldVersion >= 3 && oldVersion < 8) {
            database.execSQL("ALTER TABLE links ADD COLUMN capture_source TEXT NOT NULL DEFAULT 'manual'");
        }
        database.execSQL("ALTER TABLE replays ADD COLUMN recall_draft TEXT NOT NULL DEFAULT ''");
    }

    void saveLink(String url, String title) {
        saveLink(url, title, null);
    }

    static final class SharedPassageConflict extends IllegalStateException {}

    void saveLink(String url, String title, String draft) {
        String passage = draft == null ? "" : draft.trim();
        if (passage.length() > PASSAGE_LIMIT) {
            throw new IllegalArgumentException("Enter a passage up to 1,500 characters.");
        }
        Instant now = Instant.now();
        String day = now.atZone(ZoneId.systemDefault()).toLocalDate().toString();
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try {
            // Keep the first save time when a link is shared again on the same day.
            database.execSQL("INSERT OR IGNORE INTO links (url, title, saved_at, saved_day) VALUES (?, ?, ?, ?)",
                    new Object[]{url, title, now.toEpochMilli(), day});
            if (!passage.isEmpty()) {
                String stored = passageForLink(day, url);
                if (stored == null) writePassage(day, url, passage, null);
                else if (!stored.equals(passage)) throw new SharedPassageConflict();
            }
            database.execSQL("UPDATE links SET capture_source = 'manual', title = CASE WHEN ? THEN ? ELSE title END "
                            + "WHERE saved_day = ? AND url = ?",
                    new Object[]{title.trim().isEmpty() ? 0 : 1, title, day, url});
            database.setTransactionSuccessful();
        } finally {
            database.endTransaction();
        }
    }

    String saveReplay(ReplayFile replay) {
        String content = replay.json.toString();
        String id = digest(content);
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try {
            String existing = findStoredReplay(database, replay, id);
            if (existing == null) {
                database.execSQL("INSERT INTO replays (id, date, content, import_order) "
                        + "SELECT ?, ?, ?, COALESCE(MAX(import_order), 0) + 1 FROM replays",
                        new Object[]{id, replay.date, content});
            }
            database.setTransactionSuccessful();
            return existing == null ? id : existing;
        } finally {
            database.endTransaction();
        }
    }

    private String findStoredReplay(SQLiteDatabase database, ReplayFile incoming, String exactId) {
        try (Cursor exact = database.rawQuery("SELECT id FROM replays WHERE id = ?", new String[]{exactId})) {
            if (exact.moveToFirst()) return exactId;
        }
        // Other platforms can serialize the same lesson with a different object key order.
        String match = null;
        try (Cursor candidates = database.rawQuery(
                "SELECT id, content FROM replays WHERE date = ? ORDER BY id", new String[]{incoming.date})) {
            while (candidates.moveToNext()) {
                try {
                    if (!incoming.matches(new ReplayFile(new JSONObject(candidates.getString(1))))) continue;
                } catch (JSONException error) {
                    // Skip an unreadable older row so it cannot block a new import.
                    continue;
                }
                String id = candidates.getString(0);
                if (ReplayVideo.file(context, id).isFile()) return id;
                if (match == null) match = id;
            }
        }
        return match;
    }

    Cursor links() {
        return getReadableDatabase().rawQuery("SELECT url, title, saved_day FROM links ORDER BY saved_at DESC, url", null);
    }

    Cursor savedDays() {
        return getReadableDatabase().rawQuery(
                "SELECT saved_day, COUNT(*) FROM links GROUP BY saved_day ORDER BY saved_day DESC", null);
    }

    Cursor linksForDay(String day) {
        return getReadableDatabase().rawQuery(
                "SELECT url, title, passage FROM links WHERE saved_day = ? "
                        + "ORDER BY passage IS NULL, passage_saved_at DESC, "
                        + "CASE capture_source WHEN 'manual' THEN 0 WHEN 'live' THEN 1 ELSE 2 END, "
                        + "saved_at DESC, url",
                new String[]{day});
    }

    String passageForLink(String day, String url) {
        try (Cursor row = getReadableDatabase().rawQuery(
                "SELECT passage FROM links WHERE saved_day = ? AND url = ?", new String[]{day, url})) {
            return row.moveToFirst() ? row.getString(0) : null;
        }
    }

    void writeReplayPassage(String day, String address, String title, String draft, String expected) {
        String url = ReplayFile.webUrl(address);
        if (url == null || day.length() != 10 || !LocalDate.parse(day).toString().equals(day)) {
            throw new IllegalArgumentException("Choose a replay with a web source and valid date.");
        }
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try {
            if (draft != null && expected == null) {
                database.execSQL("INSERT OR IGNORE INTO links (url, title, saved_at, saved_day) VALUES (?, ?, ?, ?)",
                        new Object[]{url, title, System.currentTimeMillis(), day});
            }
            writePassage(day, url, draft, expected);
            database.setTransactionSuccessful();
        } finally {
            database.endTransaction();
        }
    }

    void writePassage(String day, String url, String draft, String expected) {
        String passage = draft == null ? null : draft.trim();
        if (passage != null && (passage.isEmpty() || passage.length() > PASSAGE_LIMIT)) {
            throw new IllegalArgumentException("Enter a passage up to 1,500 characters.");
        }
        ContentValues values = new ContentValues();
        values.put("passage", passage);
        if (passage != null) values.put("capture_source", "manual");
        if (passage == null) values.putNull("passage_saved_at");
        else values.put("passage_saved_at", System.currentTimeMillis());
        String match = "saved_day = ? AND url = ?";
        int changed = expected == null
                ? getWritableDatabase().update("links", values, match + " AND passage IS NULL", new String[]{day, url})
                : getWritableDatabase().update("links", values, match + " AND passage = ?", new String[]{day, url, expected});
        if (changed != 1) throw new IllegalStateException("The source or passage changed. Reopen the source.");
    }

    Cursor replays() {
        return getReadableDatabase().rawQuery("SELECT id, date, content FROM replays ORDER BY date DESC, import_order DESC", null);
    }

    Cursor replaysForDay(String day) {
        return getReadableDatabase().rawQuery("SELECT id, content FROM replays WHERE date = ? ORDER BY import_order DESC", new String[]{day});
    }

    Cursor reflectionsForSearch() {
        return getReadableDatabase().rawQuery("SELECT day, prompt, content FROM reflections ORDER BY day DESC", null);
    }

    Reflection reflection(String day) {
        return readReflection(getReadableDatabase(), day);
    }

    private Reflection readReflection(SQLiteDatabase database, String day) {
        try (Cursor result = database.rawQuery(
                "SELECT prompt, content, revision FROM reflections WHERE day = ?", new String[]{day})) {
            if (!result.moveToFirst()) return null;
            return new Reflection(result.getString(0), result.getString(1), result.getString(2));
        }
    }

    void writeReflection(String day, String prompt, String text, String expectedRevision) {
        if (day.length() != 10 || !LocalDate.parse(day).toString().equals(day)) {
            throw new IllegalArgumentException("Choose a valid review date.");
        }
        String content = text == null ? null : text.trim();
        if (content != null && (content.isEmpty() || content.length() > REFLECTION_LIMIT)) {
            throw new IllegalArgumentException("Enter a reflection up to 4,000 characters.");
        }
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try {
            Reflection current = readReflection(database, day);
            if (!Objects.equals(expectedRevision, current == null ? null : current.revision)) {
                throw new IllegalStateException("The reflection changed. Reopen the date to see the latest version.");
            }
            if (content == null) {
                database.delete("reflections", "day = ?", new String[]{day});
            } else {
                String question = current == null ? prompt : current.prompt;
                if (current == null && question.length() > REFLECTION_LIMIT) {
                    int end = REFLECTION_LIMIT;
                    if (Character.isHighSurrogate(question.charAt(end - 1))) end--;
                    question = question.substring(0, end);
                }
                ContentValues values = reflectionValues(day, question, content);
                if (database.insertWithOnConflict("reflections", null, values, SQLiteDatabase.CONFLICT_REPLACE) < 0) {
                    throw new IllegalStateException("Could not save the reflection.");
                }
            }
            database.setTransactionSuccessful();
        } finally {
            database.endTransaction();
        }
    }

    private static ContentValues reflectionValues(String day, String prompt, String content) {
        ContentValues values = new ContentValues();
        values.put("day", day);
        values.put("prompt", prompt);
        values.put("content", content);
        values.put("revision", UUID.randomUUID().toString());
        return values;
    }

    String exportLinks() throws JSONException {
        return captureArchive(getReadableDatabase(), false, null).toString(2);
    }

    static final class BackupRange {
        final LocalDate start;
        final LocalDate end;

        BackupRange(LocalDate start, LocalDate end) {
            if (start.isAfter(end) || start.getYear() < 1 || end.getYear() > 9999) {
                throw new IllegalArgumentException("Choose a start date on or before the end date.");
            }
            this.start = start;
            this.end = end;
        }

        String[] bounds() { return new String[]{start.toString(), end.toString()}; }
    }

    String exportLibraryBackup() throws JSONException {
        return exportLibraryBackup(null);
    }

    String exportLibraryBackup(BackupRange range) throws JSONException {
        SQLiteDatabase database = getReadableDatabase();
        database.beginTransactionNonExclusive();
        try {
            JSONObject archive = captureArchive(database, true, range);
            JSONObject reflections = new JSONObject();
            String notesFilter = range == null ? "" : " WHERE day BETWEEN ? AND ?";
            try (Cursor rows = database.rawQuery("SELECT day, prompt, content FROM reflections"
                    + notesFilter + " ORDER BY day", range == null ? null : range.bounds())) {
                while (rows.moveToNext()) {
                    reflections.put(rows.getString(0), new JSONObject().put("prompt", rows.getString(1))
                            .put("text", rows.getString(2)));
                }
            }
            Set<String> removed = removedBackupDays(database, true);
            if (range != null) {
                String[] bounds = range.bounds();
                removed.removeIf(day -> day.compareTo(bounds[0]) < 0 || day.compareTo(bounds[1]) > 0);
            }
            archive.put("format", "second-brain-library-backup").put("version", 1)
                    .put("reflections", reflections)
                    .put("removedDates", new JSONArray(removed));
            String backup = range == null ? archive.toString(2) : archive.toString();
            database.setTransactionSuccessful();
            return backup;
        } finally {
            database.endTransaction();
        }
    }

    private static Set<String> removedBackupDays(SQLiteDatabase database, boolean emptyOnly) {
        Set<String> dates = new LinkedHashSet<>();
        String empty = emptyOnly
                ? " WHERE NOT EXISTS (SELECT 1 FROM links WHERE saved_day = removed.day)"
                + " AND NOT EXISTS (SELECT 1 FROM reflections WHERE day = removed.day)"
                : "";
        try (Cursor rows = database.rawQuery("SELECT day FROM removed_backup_days AS removed" + empty + " ORDER BY day", null)) {
            while (rows.moveToNext()) dates.add(rows.getString(0));
        }
        return dates;
    }

    private JSONObject captureArchive(SQLiteDatabase database, boolean includePassages, BackupRange range) throws JSONException {
        JSONObject captures = new JSONObject();
        String filter = range == null ? "" : " WHERE saved_day BETWEEN ? AND ?";
        try (Cursor saved = database.rawQuery(
                "SELECT url, title, saved_at, saved_day, passage, passage_saved_at, capture_source FROM links"
                        + filter + " ORDER BY saved_at ASC", range == null ? null : range.bounds())) {
            while (saved.moveToNext()) {
                String url = saved.getString(0);
                String day = saved.getString(3);
                JSONArray daily = captures.optJSONArray(day);
                if (daily == null) {
                    daily = new JSONArray();
                    captures.put(day, daily);
                }
                URI address = URI.create(url);
                String domain = address.getHost() == null ? address.getScheme() : address.getHost();
                JSONObject capture = new JSONObject().put("url", url).put("title", saved.getString(1))
                        .put("timestamp", saved.getLong(2)).put("domain", domain)
                        .put("source", saved.getString(6));
                if (includePassages && !saved.isNull(4)) {
                    capture.put("passage", new JSONObject().put("text", saved.getString(4)).put("savedAt", saved.getLong(5)));
                }
                daily.put(capture);
            }
        }
        return new JSONObject().put("captures", captures).put("exportedAt", System.currentTimeMillis());
    }

    BackupImport importLibraryBackup(InputStream input) throws IOException, JSONException {
        JSONObject archive = ReplayFile.readJson(input, LINK_BACKUP_LIMIT);
        JSONObject captures = archive.getJSONObject("captures");
        JSONObject reflections = new JSONObject();
        Set<String> excluded = new HashSet<>();
        if (archive.has("format")) {
            String format = ReplayFile.text(archive, "format");
            Object version = archive.get("version");
            if ((!format.equals("second-brain-library-backup") && !format.equals("second-brain-browser-backup"))
                    || !(version instanceof Number) || ((Number) version).doubleValue() != 1) {
                throw new JSONException("Unsupported library backup");
            }
            reflections = archive.getJSONObject("reflections");
            JSONArray removedDates = archive.getJSONArray("removedDates");
            for (int index = 0; index < removedDates.length(); index++) {
                Object date = removedDates.get(index);
                if (!(date instanceof String)) throw new JSONException("Invalid removed date");
                requireBackupDay((String) date);
                excluded.add((String) date);
            }
        }
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try (SQLiteStatement insert = database.compileStatement(
                "INSERT OR IGNORE INTO links (url, title, saved_at, saved_day, passage, passage_saved_at, capture_source) "
                        + "VALUES (?, ?, ?, ?, ?, ?, ?)")) {
            // Remember removals from full backups without erasing content already on this phone.
            for (String day : excluded) {
                database.execSQL("INSERT OR IGNORE INTO removed_backup_days (day) SELECT ? "
                                + "WHERE NOT EXISTS (SELECT 1 FROM links WHERE saved_day = ?) "
                                + "AND NOT EXISTS (SELECT 1 FROM reflections WHERE day = ?)",
                        new String[]{day, day, day});
            }
            excluded.addAll(removedBackupDays(database, false));
            int links = 0;
            for (Iterator<String> dates = captures.keys(); dates.hasNext(); ) {
                String day = dates.next();
                requireBackupDay(day);
                if (excluded.contains(day)) continue;
                JSONArray daily = captures.getJSONArray(day);
                for (int index = 0; index < daily.length(); index++) {
                    JSONObject capture = daily.getJSONObject(index);
                    String url = ReplayFile.backupAddress(ReplayFile.text(capture, "url"));
                    Object timestamp = capture.get("timestamp");
                    if (url == null || !(timestamp instanceof Integer || timestamp instanceof Long)) {
                        throw new JSONException("Invalid saved-link record");
                    }
                    long savedAt = ((Number) timestamp).longValue();
                    if (savedAt < 0 || savedAt > LAST_ARCHIVE_TIMESTAMP) throw new JSONException("Invalid saved-link time");
                    insert.bindString(1, url);
                    insert.bindString(2, ReplayFile.text(capture, "title"));
                    insert.bindLong(3, savedAt);
                    insert.bindString(4, day);
                    insert.bindNull(5);
                    insert.bindNull(6);
                    String source = capture.optString("source");
                    if (capture.has("passage")) {
                        JSONObject excerpt = capture.getJSONObject("passage");
                        String passage = ReplayFile.text(excerpt, "text").trim();
                        Object time = excerpt.get("savedAt");
                        if (passage.isEmpty() || passage.length() > PASSAGE_LIMIT
                                || !(time instanceof Integer || time instanceof Long)) {
                            throw new JSONException("Invalid saved passage");
                        }
                        long passageSavedAt = ((Number) time).longValue();
                        if (passageSavedAt < 0 || passageSavedAt > LAST_ARCHIVE_TIMESTAMP) {
                            throw new JSONException("Invalid saved passage time");
                        }
                        insert.bindString(5, passage);
                        insert.bindLong(6, passageSavedAt);
                        source = "manual";
                    }
                    insert.bindString(7, ReplayFile.validCaptureSource(source) ? source : "manual");
                    if (insert.executeInsert() != -1) links++;
                }
            }
            int notes = 0;
            for (Iterator<String> dates = reflections.keys(); dates.hasNext(); ) {
                String day = dates.next();
                requireBackupDay(day);
                if (excluded.contains(day)) continue;
                JSONObject entry = reflections.getJSONObject(day);
                String prompt = ReplayFile.text(entry, "prompt");
                String text = ReplayFile.text(entry, "text").trim();
                if (prompt.length() > REFLECTION_LIMIT || text.isEmpty() || text.length() > REFLECTION_LIMIT) {
                    throw new JSONException("Invalid reflection in backup");
                }
                ContentValues values = reflectionValues(day, prompt, text);
                if (database.insertWithOnConflict("reflections", null, values, SQLiteDatabase.CONFLICT_IGNORE) >= 0) notes++;
            }
            database.setTransactionSuccessful();
            return new BackupImport(links, notes);
        } finally {
            database.endTransaction();
        }
    }

    private static void requireBackupDay(String day) throws JSONException {
        LocalDate date = LocalDate.parse(day);
        if (day.length() != 10 || date.getYear() < 1 || !date.toString().equals(day)) {
            throw new JSONException("Invalid library backup date");
        }
    }

    String exportReplay(String id) {
        try (Cursor result = getReadableDatabase().rawQuery("SELECT content FROM replays WHERE id = ?", new String[]{id})) {
            if (!result.moveToFirst()) throw new IllegalStateException("The replay was removed");
            return result.getString(0);
        }
    }

    String recallDraft(String id) {
        try (Cursor result = getReadableDatabase().rawQuery("SELECT recall_draft FROM replays WHERE id = ?", new String[]{id})) {
            return result.moveToFirst() ? result.getString(0) : "";
        }
    }

    void writeRecallDraft(String id, String draft) {
        if (draft.length() > REFLECTION_LIMIT) throw new IllegalArgumentException("Recall draft is too long");
        ContentValues values = new ContentValues();
        values.put("recall_draft", draft);
        getWritableDatabase().update("replays", values, "id = ?", new String[]{id});
    }

    void attachVideo(String id, File staging, ReplayFile embedded) throws IOException, JSONException {
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try (Cursor replay = database.rawQuery("SELECT content FROM replays WHERE id = ?", new String[]{id})) {
            if (!replay.moveToFirst()) throw new IOException("The replay was removed");
            if (embedded != null && !embedded.matches(new ReplayFile(new JSONObject(replay.getString(0))))) {
                throw new ReplayVideo.LessonMismatch();
            }
            File movie = ReplayVideo.file(context, id);
            if (!ReplayVideo.sameMovie(staging, movie)) {
                Files.move(staging.toPath(), movie.toPath(),
                        StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
                ReplayPlaybackBookmark.clear(movie);
            }
            database.setTransactionSuccessful();
        } finally {
            database.endTransaction();
        }
    }

    void removeLink(String url, String day) {
        getWritableDatabase().delete("links", "saved_day = ? AND url = ?", new String[]{day, url});
    }

    void removeReplay(String id) {
        SQLiteDatabase database = getWritableDatabase();
        database.beginTransaction();
        try {
            removeVideo(id);
            database.delete("replays", "id = ?", new String[]{id});
            database.setTransactionSuccessful();
        } finally {
            database.endTransaction();
        }
    }

    void removeVideo(String id) {
        File movie = ReplayVideo.file(context, id);
        try { Files.deleteIfExists(movie.toPath()); }
        catch (IOException error) { throw new IllegalStateException("Could not remove video", error); }
        ReplayPlaybackBookmark.clear(movie);
    }

    private static String digest(String data) {
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256").digest(data.getBytes(StandardCharsets.UTF_8));
            StringBuilder hex = new StringBuilder(64);
            for (byte value : bytes) {
                hex.append(Character.forDigit((value >>> 4) & 15, 16));
                hex.append(Character.forDigit(value & 15, 16));
            }
            return hex.toString();
        } catch (NoSuchAlgorithmException error) {
            throw new IllegalStateException("SHA-256 unavailable", error);
        }
    }
}
