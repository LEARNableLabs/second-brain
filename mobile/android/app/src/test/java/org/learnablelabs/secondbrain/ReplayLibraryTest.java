package org.learnablelabs.secondbrain;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.SQLiteMode;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
@SQLiteMode(SQLiteMode.Mode.NATIVE)
public class ReplayLibraryTest {
    @Test public void upgradingAReplayLibraryKeepsTheNewestDistinctImportFirst() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile original = sample(context);
        JSONObject revised = new JSONObject(original.json.toString());
        revised.remove("lesson");
        ReplayFile sourceReview = read(revised);
        String older = "a".repeat(64);
        String newer = "f".repeat(64);
        File file = new File(context.getNoBackupFilesDir(), "second-brain.db");
        try (SQLiteDatabase previous = SQLiteDatabase.openOrCreateDatabase(file, null)) {
            previous.execSQL("CREATE TABLE links (url TEXT NOT NULL, title TEXT NOT NULL, saved_at INTEGER NOT NULL, "
                    + "saved_day TEXT NOT NULL, passage TEXT, passage_saved_at INTEGER, PRIMARY KEY (saved_day, url))");
            previous.execSQL("CREATE TABLE replays (id TEXT PRIMARY KEY NOT NULL, date TEXT NOT NULL, content TEXT NOT NULL)");
            previous.execSQL("INSERT INTO replays VALUES (?, ?, ?)", new Object[]{older, original.date, original.json.toString()});
            previous.execSQL("INSERT INTO replays VALUES (?, ?, ?)", new Object[]{newer, original.date, sourceReview.json.toString()});
            previous.setVersion(6);
        }
        try (LocalLibrary library = new LocalLibrary(context)) {
            assertEquals(older, library.saveReplay(new ReplayFile((JSONObject) sortedKeys(original.json))));
            try (Cursor entries = library.replaysForDay(original.date)) {
                assertTrue(entries.moveToFirst());
                assertEquals(newer, entries.getString(0));
                assertTrue(entries.moveToNext());
                assertEquals(older, entries.getString(0));
                assertEquals(2, entries.getCount());
            }
            revised.put("focusUrl", original.captures.getJSONObject(1).getString("url"));
            String latest = library.saveReplay(read(revised));
            try (Cursor entries = library.replays()) {
                assertTrue(entries.moveToFirst());
                assertEquals(latest, entries.getString(0));
                assertEquals(3, entries.getCount());
            }
        }
    }

    @Test public void upgradingVersionEightPreservesSavedReplaysAndAddsAnEmptyRecallDraft() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile replay = sample(context);
        String id = "a".repeat(64);
        File file = new File(context.getNoBackupFilesDir(), "second-brain.db");
        try (SQLiteDatabase previous = SQLiteDatabase.openOrCreateDatabase(file, null)) {
            previous.execSQL("CREATE TABLE replays (id TEXT PRIMARY KEY NOT NULL, date TEXT NOT NULL, "
                    + "content TEXT NOT NULL, import_order INTEGER NOT NULL)");
            previous.execSQL("INSERT INTO replays VALUES (?, ?, ?, 1)", new Object[]{id, replay.date, replay.json.toString()});
            previous.setVersion(8);
        }
        try (LocalLibrary library = new LocalLibrary(context)) {
            assertEquals(replay.json.toString(), library.exportReplay(id));
            assertEquals("", library.recallDraft(id));
            library.writeRecallDraft(id, "My draft");
            assertEquals("My draft", library.recallDraft(id));
            assertEquals(replay.json.toString(), library.exportReplay(id));
        }
    }

    @Test public void reimportWithSortedKeysKeepsTheReplayAndItsVideo() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile original = sample(context);
        // The iOS encoder sorts object keys and preserves capture order.
        ReplayFile reordered = new ReplayFile((JSONObject) sortedKeys(original.json));
        assertNotEquals(original.json.toString(), reordered.json.toString());
        try (LocalLibrary library = new LocalLibrary(context)) {
            String id = library.saveReplay(original);
            File video = ReplayVideo.file(context, id);
            Files.createDirectories(video.getParentFile().toPath());
            byte[] recordedVideo = {1, 2, 3};
            Files.write(video.toPath(), recordedVideo);

            assertEquals(id, library.saveReplay(reordered));
            assertEquals(original.json.toString(), library.exportReplay(id));
            assertArrayEquals(recordedVideo, Files.readAllBytes(video.toPath()));
            try (Cursor entries = library.replays()) {
                assertEquals(1, entries.getCount());
            }
        }
    }

    @Test public void importsOfDifferentLessonsOrCaptureOrderStaySeparate() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile original = sample(context);
        JSONObject revised = new JSONObject(original.json.toString());
        revised.getJSONObject("lesson").put("answer", "A new answer.");
        JSONObject reordered = new JSONObject(original.json.toString());
        JSONArray captures = reordered.getJSONArray("captures");
        JSONArray reversed = new JSONArray();
        for (int index = captures.length() - 1; index >= 0; index--) reversed.put(captures.getJSONObject(index));
        reordered.put("captures", reversed);
        try (LocalLibrary library = new LocalLibrary(context)) {
            String id = library.saveReplay(original);
            assertNotEquals(id, library.saveReplay(new ReplayFile(revised)));
            assertNotEquals(id, library.saveReplay(new ReplayFile(reordered)));
            try (Cursor entries = library.replays()) {
                assertEquals(3, entries.getCount());
            }
        }
    }

    @Test public void nullOptionalFieldsImportAndExportAsAbsent() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        JSONObject metadata = new JSONObject(sample(context).json.toString());
        metadata.getJSONObject("lesson").put("example", JSONObject.NULL);
        metadata.put("focusUrl", JSONObject.NULL);
        ReplayFile replay = read(metadata);
        assertNull(replay.lesson.opt("example"));
        assertNull(replay.json.opt("focusUrl"));
        try (LocalLibrary library = new LocalLibrary(context)) {
            metadata.getJSONObject("lesson").remove("example");
            metadata.remove("focusUrl");
            String id = library.saveReplay(read(metadata));
            assertEquals(id, library.saveReplay(replay));
            assertNull(new JSONObject(library.exportReplay(id)).getJSONObject("lesson").opt("example"));
        }

        metadata.put("lesson", JSONObject.NULL);
        String source = metadata.getJSONArray("captures").getJSONObject(0).getString("url");
        metadata.put("focusUrl", source);
        ReplayFile review = read(metadata);
        assertNull(review.lesson);
        assertNull(review.json.opt("lesson"));
        assertEquals(source, review.reviewSource.getString("url"));
    }

    @Test public void importsUsePortableGregorianDatesAndAbsoluteSourceUrls() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        JSONObject payload = new JSONObject(sample(context).json.toString());
        String legacyDate = "+10000-01-01";
        payload.put("date", legacyDate);
        assertEquals(legacyDate, new ReplayFile(payload).date);
        assertThrows(JSONException.class, () -> read(payload));

        for (String date : new String[]{"0000-02-29", "1500-02-29", "1900-02-29"}) {
            payload.put("date", date);
            assertThrows(date, JSONException.class, () -> read(payload));
        }
        for (String date : new String[]{"1582-10-10", "2000-02-29"}) {
            payload.put("date", date);
            assertEquals(date, read(payload).date);
        }

        JSONObject capture = payload.getJSONArray("captures").getJSONObject(0);
        capture.put("url", "notes/today");
        assertThrows(JSONException.class, () -> read(payload));
        capture.put("url", "claude-code://conversation/measurements");
        assertEquals("claude-code://conversation/measurements", read(payload).captures.getJSONObject(0).getString("url"));
    }

    @Test public void concurrentImportsShareOneReplayId() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile original = sample(context);
        ReplayFile reordered = new ReplayFile((JSONObject) sortedKeys(original.json));
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.getWritableDatabase();
            CountDownLatch start = new CountDownLatch(1);
            ExecutorService imports = Executors.newFixedThreadPool(2);
            try {
                Future<String> first = imports.submit(() -> saveAfter(start, context, original));
                Future<String> second = imports.submit(() -> saveAfter(start, context, reordered));
                start.countDown();
                assertEquals(first.get(5, TimeUnit.SECONDS), second.get(5, TimeUnit.SECONDS));
                try (Cursor entries = library.replays()) {
                    assertEquals(1, entries.getCount());
                }
            } finally {
                imports.shutdownNow();
            }
        }
    }

    private static String saveAfter(CountDownLatch start, Context context, ReplayFile replay) throws Exception {
        assertTrue(start.await(5, TimeUnit.SECONDS));
        try (LocalLibrary library = new LocalLibrary(context)) {
            return library.saveReplay(replay);
        }
    }

    private static ReplayFile sample(Context context) throws Exception {
        try (InputStream input = context.getAssets().open("sample-replay.json")) {
            return ReplayFile.read(input);
        }
    }

    private static ReplayFile read(JSONObject metadata) throws Exception {
        try (InputStream input = new ByteArrayInputStream(metadata.toString().getBytes(StandardCharsets.UTF_8))) {
            return ReplayFile.read(input);
        }
    }

    private static Object sortedKeys(Object value) throws JSONException {
        if (value instanceof JSONObject) {
            JSONObject object = (JSONObject) value;
            List<String> keys = new ArrayList<>();
            for (Iterator<String> iterator = object.keys(); iterator.hasNext(); ) keys.add(iterator.next());
            Collections.sort(keys);
            JSONObject sorted = new JSONObject();
            for (String key : keys) sorted.put(key, sortedKeys(object.get(key)));
            return sorted;
        }
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray) value;
            JSONArray sorted = new JSONArray();
            for (int index = 0; index < array.length(); index++) sorted.put(sortedKeys(array.get(index)));
            return sorted;
        }
        return value;
    }
}
