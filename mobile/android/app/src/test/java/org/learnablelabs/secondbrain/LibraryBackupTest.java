package org.learnablelabs.secondbrain;

import android.content.Context;
import android.content.ContextWrapper;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class LibraryBackupTest {
    private static final String REMOVED = "2026-12-12";
    private static final String KEPT = "2026-12-13";
    private static final String PAGE = "https://example.org/shade";
    private static final String PASSAGE = "Compare air readings at the same height.";
    private static final String QUESTION = "How would you compare the air?";

    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test public void browserBackupKeepsConversationReferencesAlongsideWebPassagesAndReflections() throws Exception {
        String address = "claude-code://conversation/compare%20measurements";
        JSONObject browser = archive().put("format", "second-brain-browser-backup");
        JSONArray originals = browser.getJSONObject("captures").getJSONArray(KEPT);
        originals.getJSONObject(0).put("source", "live");
        originals.put(new JSONObject()
                .put("url", address).put("title", "Compare measurements").put("timestamp", 2)
                .put("source", "manual").put("domain", "claude-code"))
                .put(new JSONObject().put("url", "https://example.org/archived")
                        .put("title", "Earlier visit").put("timestamp", 3).put("source", "backfill"))
                .put(new JSONObject().put("url", "https://example.org/automatic")
                        .put("title", "Automatic visit").put("timestamp", 4).put("source", "live"));
        JSONObject transfer;
        try (LocalLibrary library = new LocalLibrary(phone())) {
            LocalLibrary.BackupImport restored = library.importLibraryBackup(input(browser));
            assertEquals(5, restored.links);
            assertEquals(2, restored.reflections);
            transfer = new JSONObject(library.exportLibraryBackup());
            JSONArray captures = transfer.getJSONObject("captures").getJSONArray(KEPT);
            assertEquals(PASSAGE, captures.getJSONObject(0).getJSONObject("passage").getString("text"));
            JSONObject conversation = captures.getJSONObject(1);
            assertEquals(address, conversation.getString("url"));
            assertEquals("conversation", conversation.getString("domain"));
            assertNull(ReplayFile.webUrl(address));
            assertNull(ReplayFile.backupAddress("file:///private/example"));
            assertNull(ReplayFile.backupAddress("https://person:secret@example.org"));
        }
        try (LocalLibrary recipient = new LocalLibrary(phone())) {
            assertEquals(5, recipient.importLibraryBackup(input(transfer)).links);
            assertEquals(QUESTION, recipient.reflection(KEPT).prompt);
            assertEquals(0, recipient.importLibraryBackup(input(transfer)).links);
            JSONArray captures = new JSONObject(recipient.exportLibraryBackup()).getJSONObject("captures").getJSONArray(KEPT);
            assertEquals("manual", captures.getJSONObject(0).getString("source"));
            assertEquals("manual", captures.getJSONObject(1).getString("source"));
            assertEquals("backfill", captures.getJSONObject(2).getString("source"));
            assertEquals("live", captures.getJSONObject(3).getString("source"));
            recipient.writePassage(KEPT, "https://example.org/automatic", PASSAGE, null);
            JSONArray edited = new JSONObject(recipient.exportLibraryBackup()).getJSONObject("captures").getJSONArray(KEPT);
            assertEquals("manual", edited.getJSONObject(3).getString("source"));
            assertEquals(PASSAGE, edited.getJSONObject(3).getJSONObject("passage").getString("text"));
        }
    }

    @Test
    @Config(sdk = {26, 35})
    public void rangeBackupKeepsBoundaryDaysAndCanBeRestored() throws Exception {
        String outside = "2026-12-14";
        JSONObject original = archive().put("removedDates", new JSONArray().put(REMOVED));
        JSONObject captures = original.getJSONObject("captures");
        captures.put(outside, captures.getJSONArray(KEPT));
        JSONObject notes = original.getJSONObject("reflections");
        notes.put(outside, notes.getJSONObject(KEPT));
        JSONObject transfer;
        try (LocalLibrary library = new LocalLibrary(phone())) {
            library.importLibraryBackup(input(original));
            LocalLibrary.BackupRange range = new LocalLibrary.BackupRange(LocalDate.parse(REMOVED), LocalDate.parse(KEPT));
            transfer = new JSONObject(library.exportLibraryBackup(range));
            assertEquals(1, transfer.getJSONObject("captures").length());
            assertEquals(1, transfer.getJSONObject("reflections").length());
            assertEquals(REMOVED, transfer.getJSONArray("removedDates").getString(0));
            assertTrue(new JSONObject(library.exportLibraryBackup()).getJSONObject("captures").has(outside));
        }
        try (LocalLibrary recipient = new LocalLibrary(phone())) {
            assertEquals(1, recipient.importLibraryBackup(input(transfer)).links);
            assertEquals(QUESTION, recipient.reflection(KEPT).prompt);
            assertEquals(PASSAGE, recipient.passageForLink(KEPT, PAGE));
            assertEquals(0, recipient.importLibraryBackup(input(archive())).links);
            assertNull(recipient.reflection(outside));
        }
    }

    @Test public void removalSurvivesReopenAndCanBeForwardedToAnotherLibrary() throws Exception {
        Context first = phone();
        JSONObject old = archive();
        JSONObject newer = archive().put("format", "second-brain-browser-backup").put("removedDates", new JSONArray().put(REMOVED));
        try (LocalLibrary library = new LocalLibrary(first)) {
            LocalLibrary.BackupImport restored = library.importLibraryBackup(input(newer));
            assertEquals(1, restored.links);
            assertEquals(1, restored.reflections);
        }

        JSONObject transfer;
        try (LocalLibrary library = new LocalLibrary(first)) {
            LocalLibrary.BackupImport restored = library.importLibraryBackup(input(old));
            assertEquals(0, restored.links);
            assertEquals(0, restored.reflections);
            assertNull(library.reflection(REMOVED));
            assertEquals(QUESTION, library.reflection(KEPT).prompt);
            transfer = new JSONObject(library.exportLibraryBackup());
            assertEquals(REMOVED, transfer.getJSONArray("removedDates").getString(0));
            assertEquals(1, transfer.getJSONArray("removedDates").length());
            assertEquals(PASSAGE, transfer.getJSONObject("captures").getJSONArray(KEPT)
                    .getJSONObject(0).getJSONObject("passage").getString("text"));
        }

        try (LocalLibrary recipient = new LocalLibrary(phone())) {
            recipient.importLibraryBackup(input(transfer));
            JSONObject legacy = new JSONObject().put("captures", old.getJSONObject("captures")).put("exportedAt", 3);
            assertEquals(0, recipient.importLibraryBackup(input(legacy)).links);
            assertEquals(0, recipient.importLibraryBackup(input(old)).reflections);
            assertNull(recipient.reflection(REMOVED));
        }
    }

    @Test public void removedDatesInAnArchivePreserveExistingLocalContent() throws Exception {
        try (LocalLibrary library = new LocalLibrary(phone())) {
            library.importLibraryBackup(input(archive()));
            LocalLibrary.Reflection current = library.reflection(REMOVED);
            library.writeReflection(REMOVED, QUESTION, "A local edit.", current.revision);
            library.importLibraryBackup(input(archive().put("removedDates", new JSONArray().put(REMOVED))));
            assertEquals("A local edit.", library.reflection(REMOVED).text);
            JSONObject exported = new JSONObject(library.exportLibraryBackup());
            assertTrue(exported.getJSONObject("captures").has(REMOVED));
            assertEquals(0, exported.getJSONArray("removedDates").length());
        }
    }

    @Test public void reflectionCanBeTransferredWhenThePromptLimitFallsInsideAnEmoji() throws Exception {
        String prefix = "a".repeat(LocalLibrary.REFLECTION_LIMIT - 1);
        String emoji = "\uD83C\uDF33";
        String backup;
        try (LocalLibrary library = new LocalLibrary(phone())) {
            library.writeReflection(KEPT, prefix + emoji, PASSAGE, null);
            library.writeReflection(REMOVED, prefix.substring(1) + emoji, PASSAGE, null);
            backup = library.exportLibraryBackup();
        }
        try (LocalLibrary restored = new LocalLibrary(phone())) {
            assertEquals(2, restored.importLibraryBackup(new ByteArrayInputStream(backup.getBytes(StandardCharsets.UTF_8))).reflections);
            assertEquals(prefix, restored.reflection(KEPT).prompt);
            assertEquals(prefix.substring(1) + emoji, restored.reflection(REMOVED).prompt);
        }
    }

    @Test public void versionFiveLibraryKeepsItsSavedLinkAndCanRememberRemovedDates() throws Exception {
        Context phone = phone();
        File database = new File(phone.getNoBackupFilesDir(), "second-brain.db");
        try (SQLiteDatabase previous = SQLiteDatabase.openOrCreateDatabase(database, null)) {
            createLegacyTables(previous);
            previous.execSQL("INSERT INTO links VALUES (?, ?, ?, ?, ?, ?)",
                    new Object[]{PAGE, "Saved shade notes", 1, KEPT, PASSAGE, 2});
            previous.setVersion(5);
        }

        try (LocalLibrary library = new LocalLibrary(phone)) {
            library.importLibraryBackup(input(archive().put("removedDates", new JSONArray().put(REMOVED))));
            JSONObject exported = new JSONObject(library.exportLibraryBackup());
            assertEquals("Saved shade notes", exported.getJSONObject("captures").getJSONArray(KEPT)
                    .getJSONObject(0).getString("title"));
            assertEquals(REMOVED, exported.getJSONArray("removedDates").getString(0));
        }
    }

    @Test public void versionSixUpgradeKeepsPassagesReflectionsReplayOrderAndRemovedDays() throws Exception {
        Context phone = phone();
        ReplayFile original;
        try (InputStream fixture = phone.getAssets().open("sample-replay.json")) {
            original = ReplayFile.read(fixture);
        }
        JSONObject edited = new JSONObject(original.json.toString());
        edited.getJSONObject("lesson").put("answer", "Check whether the sensor measures air or surface temperature.");
        String firstId = "a".repeat(64);
        String latestId = "b".repeat(64);
        File database = new File(phone.getNoBackupFilesDir(), "second-brain.db");
        try (SQLiteDatabase previous = SQLiteDatabase.openOrCreateDatabase(database, null)) {
            createLegacyTables(previous);
            previous.execSQL("CREATE TABLE removed_backup_days (day TEXT PRIMARY KEY NOT NULL)");
            previous.execSQL("INSERT INTO links VALUES (?, ?, ?, ?, ?, ?)", new Object[]{PAGE, "Shade notes", 1, KEPT, PASSAGE, 2});
            previous.execSQL("INSERT INTO reflections VALUES (?, ?, ?, ?)",
                    new Object[]{KEPT, QUESTION, "Observe both locations before comparing them.", "earlier-revision"});
            previous.execSQL("INSERT INTO removed_backup_days VALUES (?)", new Object[]{REMOVED});
            previous.execSQL("INSERT INTO replays VALUES (?, ?, ?)", new Object[]{firstId, original.date, original.json.toString()});
            previous.execSQL("INSERT INTO replays VALUES (?, ?, ?)", new Object[]{latestId, original.date, edited.toString()});
            previous.setVersion(6);
        }

        try (LocalLibrary library = new LocalLibrary(phone)) {
            assertEquals(PASSAGE, library.passageForLink(KEPT, PAGE));
            LocalLibrary.Reflection reflection = library.reflection(KEPT);
            assertEquals(QUESTION, reflection.prompt);
            assertEquals("Observe both locations before comparing them.", reflection.text);
            assertEquals("earlier-revision", reflection.revision);
            try (Cursor replays = library.replaysForDay(original.date)) {
                assertTrue(replays.moveToNext());
                assertEquals(latestId, replays.getString(0));
                assertTrue(replays.moveToNext());
                assertEquals(firstId, replays.getString(0));
            }
            assertEquals(edited.toString(), library.exportReplay(latestId));
            LocalLibrary.BackupImport older = library.importLibraryBackup(input(archive()));
            assertEquals(0, older.links);
            assertEquals(0, older.reflections);
            assertNull(library.reflection(REMOVED));
            assertEquals(REMOVED, new JSONObject(library.exportLibraryBackup()).getJSONArray("removedDates").getString(0));
        }
    }

    @Test public void versionSevenUpgradeUsesManualForEarlierLinksAndKeepsReplayOrder() throws Exception {
        Context phone = phone();
        File database = new File(phone.getNoBackupFilesDir(), "second-brain.db");
        try (SQLiteDatabase previous = SQLiteDatabase.openOrCreateDatabase(database, null)) {
            createLegacyTables(previous);
            previous.execSQL("CREATE TABLE removed_backup_days (day TEXT PRIMARY KEY NOT NULL)");
            previous.execSQL("ALTER TABLE replays ADD COLUMN import_order INTEGER NOT NULL DEFAULT 0");
            previous.execSQL("INSERT INTO replays VALUES (?, ?, ?, ?)", new Object[]{"earlier", KEPT, "{}", 29});
            previous.execSQL("INSERT INTO links VALUES (?, ?, ?, ?, ?, ?)",
                    new Object[]{PAGE, "Saved shade notes", 1, KEPT, PASSAGE, 2});
            previous.setVersion(7);
        }
        try (LocalLibrary library = new LocalLibrary(phone)) {
            JSONObject link = new JSONObject(library.exportLibraryBackup()).getJSONObject("captures")
                    .getJSONArray(KEPT).getJSONObject(0);
            assertEquals("manual", link.getString("source"));
            assertEquals(PASSAGE, link.getJSONObject("passage").getString("text"));
            try (Cursor records = library.getReadableDatabase().rawQuery("SELECT import_order FROM replays", null)) {
                assertTrue(records.moveToFirst());
                assertEquals(29, records.getInt(0));
            }
        }
    }

    private static void createLegacyTables(SQLiteDatabase database) {
        database.execSQL("CREATE TABLE links (url TEXT NOT NULL, title TEXT NOT NULL, saved_at INTEGER NOT NULL, "
                + "saved_day TEXT NOT NULL, passage TEXT, passage_saved_at INTEGER, PRIMARY KEY (saved_day, url))");
        database.execSQL("CREATE TABLE reflections (day TEXT PRIMARY KEY NOT NULL, prompt TEXT NOT NULL, "
                + "content TEXT NOT NULL, revision TEXT NOT NULL)");
        database.execSQL("CREATE TABLE replays (id TEXT PRIMARY KEY NOT NULL, date TEXT NOT NULL, content TEXT NOT NULL)");
    }

    @Test public void invalidRestoreRollsBackItsNewRemovalRecord() throws Exception {
        JSONObject invalid = archive().put("removedDates", new JSONArray().put(REMOVED));
        invalid.getJSONObject("captures").put(KEPT, "Invalid day payload");
        try (LocalLibrary library = new LocalLibrary(phone())) {
            assertThrows(org.json.JSONException.class, () -> library.importLibraryBackup(input(invalid)));
            assertEquals(0, new JSONObject(library.exportLibraryBackup()).getJSONArray("removedDates").length());
            assertEquals(2, library.importLibraryBackup(input(archive())).links);
        }
    }

    private Context phone() throws IOException {
        File files = temporary.newFolder();
        return new ContextWrapper(RuntimeEnvironment.getApplication()) {
            @Override public File getNoBackupFilesDir() { return files; }
        };
    }

    private static JSONObject archive() throws Exception {
        JSONObject link = new JSONObject().put("url", PAGE).put("title", "Shade notes")
                .put("source", "manual").put("domain", "example.org").put("timestamp", 1)
                .put("passage", new JSONObject().put("text", PASSAGE).put("savedAt", 2));
        JSONObject reflection = new JSONObject().put("prompt", QUESTION).put("text", "Use the same height.");
        return new JSONObject().put("format", "second-brain-library-backup").put("version", 1).put("exportedAt", 3)
                .put("captures", new JSONObject().put(REMOVED, new JSONArray().put(link)).put(KEPT, new JSONArray().put(link)))
                .put("reflections", new JSONObject().put(REMOVED, reflection).put(KEPT, reflection))
                .put("removedDates", new JSONArray());
    }

    private static ByteArrayInputStream input(JSONObject archive) {
        return new ByteArrayInputStream(archive.toString().getBytes(StandardCharsets.UTF_8));
    }
}
