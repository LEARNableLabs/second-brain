package org.learnablelabs.secondbrain;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.content.ClipData;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.database.Cursor;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Rect;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Looper;
import android.view.DisplayCutout;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.EditText;
import android.widget.ListAdapter;
import android.widget.TextView;
import java.io.ByteArrayInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardOpenOption;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.BooleanSupplier;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.shadows.ShadowActivity.IntentForResult;
import org.robolectric.shadows.ShadowToast;
import org.robolectric.shadows.ShadowAlertDialog;
import org.robolectric.util.ReflectionHelpers;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNotSame;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ReplayScreenTest {
    @Test
    @Config(sdk = {26, 35})
    public void aSharedWebUriWinsOverAnUnrelatedLinkInTheShareText() {
        Context context = RuntimeEnvironment.getApplication();
        String address = "https://example.org/shade";
        Intent shared = new Intent(Intent.ACTION_SEND).setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, "Compare notes with https://example.net/other")
                .putExtra(Intent.EXTRA_SUBJECT, "Shade field guide");
        shared.setClipData(ClipData.newRawUri("Shared page", Uri.parse(address)));
        try (ActivityController<ShareActivity> screen = Robolectric.buildActivity(ShareActivity.class, shared).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            assertNotNull(find(dialog.getWindow().getDecorView(), address));
            try (Cursor before = library.links()) {
                assertEquals(0, before.getCount());
            }
            assertTrue(dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick());
            try (Cursor saved = library.links()) {
                assertTrue(saved.moveToFirst());
                assertEquals(1, saved.getCount());
                assertEquals(address, saved.getString(0));
                assertEquals("Shade field guide", saved.getString(1));
                assertNull(library.passageForLink(saved.getString(2), address));
            }
        }
    }

    @Test
    @Config(sdk = {26, 35, 36})
    public void addingAPassageWhileSharingSurvivesRotationAndDoesNotReplaceAnExistingPassage() {
        Context context = RuntimeEnvironment.getApplication();
        String address = "https://example.org/shade";
        String note = "Compare both measurements at the same height.";
        Intent shared = new Intent(Intent.ACTION_SEND).setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, address).putExtra(Intent.EXTRA_SUBJECT, "Field notes");
        try (ActivityController<ShareActivity> screen = Robolectric.buildActivity(ShareActivity.class, shared).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            EditText edit = dialog.findViewById(android.R.id.edit);
            edit.setText(new String(new char[LocalLibrary.PASSAGE_LIMIT + 1]).replace('\0', 'x'));
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            assertNotNull(edit.getError());
            try (Cursor before = library.links()) {
                assertEquals(0, before.getCount());
            }

            edit.setText(note);
            screen.recreate();
            dialog = ShadowAlertDialog.getLatestAlertDialog();
            edit = dialog.findViewById(android.R.id.edit);
            assertEquals(note, edit.getText().toString());
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            try (Cursor saved = library.links()) {
                assertTrue(saved.moveToFirst());
                assertEquals(address, saved.getString(0));
                assertEquals(note, library.passageForLink(saved.getString(2), address));
            }
        }

        shared.putExtra(Intent.EXTRA_SUBJECT, "New title");
        try (ActivityController<ShareActivity> screen = Robolectric.buildActivity(ShareActivity.class, shared).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            EditText edit = dialog.findViewById(android.R.id.edit);
            edit.setText("A different note");
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            assertNotNull(edit.getError());
            try (Cursor saved = library.links()) {
                assertTrue(saved.moveToFirst());
                assertEquals("Field notes", saved.getString(1));
                assertEquals(note, library.passageForLink(saved.getString(2), address));
            }
            edit.setText("");
            dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            try (Cursor saved = library.links()) {
                assertTrue(saved.moveToFirst());
                assertEquals(1, saved.getCount());
                assertEquals("New title", saved.getString(1));
                assertEquals(note, library.passageForLink(saved.getString(2), address));
            }
        }
    }

    @Test public void aWrappedShareLinkKeepsParenthesesThatBelongToThePageAddress() {
        Context context = RuntimeEnvironment.getApplication();
        String address = "https://example.org/wiki/Shade_(temperature)";
        Intent shared = new Intent(Intent.ACTION_SEND).setType("text/plain")
                .putExtra(Intent.EXTRA_TEXT, "Field note\u00a0(" + address + ")");
        shared.setClipData(ClipData.newRawUri("Other attachment", Uri.parse("file:///private/example")));
        try (ActivityController<ShareActivity> screen = Robolectric.buildActivity(ShareActivity.class, shared).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            assertNotNull(find(dialog.getWindow().getDecorView(), address));
            assertTrue(dialog.getButton(DialogInterface.BUTTON_POSITIVE).performClick());
            try (Cursor saved = library.links()) {
                assertTrue(saved.moveToFirst());
                assertEquals(address, saved.getString(0));
            }
        }
    }

    @Test public void restoredConversationOpensAnOfflineReviewFromTheLibrary() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String day = "2026-12-13";
        String title = "Compare measurements";
        JSONObject entry = new JSONObject().put("url", "claude-code://conversation/measurements")
                .put("title", title).put("timestamp", 1);
        JSONObject archive = new JSONObject().put("captures",
                new JSONObject().put(day, new JSONArray().put(entry)));
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.importLibraryBackup(new ByteArrayInputStream(archive.toString().getBytes(StandardCharsets.UTF_8)));
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            label(screen, title + " · " + day).performClick();
            label(screen, "Revisit one thing");
            label(screen, "Recall one detail you want to remember. Where could you use it this week?");
            label(screen, "Add saved passage");
            label(screen, "Your reflection");
            assertNull(find(screen.get().findViewById(android.R.id.content), "Open source"));
        }
    }

    @Test public void aSharedReplayAsksBeforeReadingAndSurvivesActivityRecreation() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile replay = sample();
        byte[] payload = replay.json.toString().getBytes(java.nio.charset.StandardCharsets.UTF_8);
        Uri file = Uri.parse("content://second-brain-test/shared.json");
        AtomicInteger reads = new AtomicInteger();
        Shadows.shadowOf(context.getContentResolver()).registerInputStreamSupplier(file, () -> {
            reads.incrementAndGet();
            return new ByteArrayInputStream(payload);
        });
        Intent shared = new Intent(Intent.ACTION_SEND).setType("application/json")
                .putExtra(Intent.EXTRA_STREAM, file).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class, shared).setup()) {
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            assertTrue(dialog.isShowing());
            assertEquals(0, reads.get());
            dialog.getButton(DialogInterface.BUTTON_NEGATIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertEquals(0, reads.get());

            Intent clipped = new Intent(Intent.ACTION_SEND).setType("application/json").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            clipped.setClipData(ClipData.newRawUri("Daily Replay", file));
            screen.get().onNewIntent(clipped);
            screen.recreate();
            AlertDialog restored = ShadowAlertDialog.getLatestAlertDialog();
            assertNotSame(dialog, restored);
            assertTrue(restored.isShowing());
            assertEquals(0, reads.get());
            restored.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            String entry = replay.date + " · " + replay.lesson.getString("topic");
            awaitUi(() -> find(screen.get().findViewById(android.R.id.content), entry) != null);
            assertEquals(1, reads.get());
            screen.recreate();
            label(screen, entry);
            assertEquals(1, reads.get());
            assertFalse(ShadowAlertDialog.getLatestAlertDialog().isShowing());
        }
    }

    @Test public void reviewYesterdayOpensTheNewestDistinctImport() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String yesterday = LocalDate.now().minusDays(1).toString();
        JSONObject earlier = new JSONObject(sample().json.toString()).put("date", yesterday);
        ReplayFile original = new ReplayFile(earlier);
        JSONObject updated = new JSONObject(earlier.toString());
        updated.remove("lesson");
        ReplayFile newest = new ReplayFile(updated);
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.saveReplay(original);
            library.saveReplay(newest);
            library.saveReplay(original);
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            String oldEntry = yesterday + " · " + original.lesson.getString("topic");
            label(screen, oldEntry);
            click(screen, "Review yesterday");
            label(screen, "Source review");
            assertNull(find(screen.get().findViewById(android.R.id.content), "Reveal answer"));
            click(screen, "Back to library");
            click(screen, oldEntry);
            click(screen, "Start recall");
            label(screen, "Reveal answer");
        }
    }

    @Test public void libraryOffersBothRecentDaysAndKeepsAReflectionOnlyDayReachable() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        LocalDate today = LocalDate.now();
        ReplayFile yesterday = new ReplayFile(new JSONObject(sample().json.toString()).put("date", today.minusDays(1).toString()));
        String address = "https://example.org/today";
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.saveReplay(yesterday);
            library.saveLink(address, "Today’s source");
            library.writeReflection(today.toString(), "What should I try next?", "Check another source.", null);
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, "Review yesterday");
            label(screen, yesterday.lesson.getString("topic"));
            click(screen, "Back to library");
            click(screen, "Review today");
            label(screen, "Today’s source");
            click(screen, "Back to library");
            try (LocalLibrary library = new LocalLibrary(context)) {
                library.removeLink(address, today.toString());
            }
            screen.recreate();
            label(screen, "Review yesterday");
            label(screen, "Saved reflection");
            click(screen, "Review today");
            label(screen, "What should I try next?");
            label(screen, "Check another source.");
        }
    }

    @Test public void aGuidedImportCanKeepItsOwnOfflinePassageWithoutChangingTheReplay() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String day = LocalDate.now().minusDays(2).toString();
        JSONObject content = new JSONObject(sample().json.toString()).put("date", day);
        content.remove("lesson");
        content.put("focusUrl", "https://www.epa.gov/heatislands/what-are-heat-islands");
        ReplayFile replay = new ReplayFile(content);
        String url = replay.reviewSource.getString("url");
        String id;
        try (LocalLibrary library = new LocalLibrary(context)) {
            id = library.saveReplay(replay);
        }
        String passage = "A surface reading and an air reading answer different questions.";
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, day + " · Source review");
            click(screen, "Add saved passage");
            ShadowAlertDialog.getLatestAlertDialog().getButton(DialogInterface.BUTTON_NEGATIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            try (LocalLibrary library = new LocalLibrary(context); Cursor links = library.linksForDay(day)) {
                assertEquals(0, links.getCount());
            }

            click(screen, "Add saved passage");
            AlertDialog editor = ShadowAlertDialog.getLatestAlertDialog();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            ViewGroup custom = editor.findViewById(android.R.id.custom);
            ((EditText) custom.getChildAt(0)).setText(passage);
            editor.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            label(screen, "Export replay");
            label(screen, "Show saved passage");
            screen.recreate();
            click(screen, "Show saved passage");
            assertEquals(View.VISIBLE, label(screen, passage).getVisibility());
            try (LocalLibrary library = new LocalLibrary(context)) {
                assertEquals(passage, library.passageForLink(day, url));
                assertNull(library.passageForLink(LocalDate.now().toString(), url));
                assertEquals(replay.json.toString(), library.exportReplay(id));
            }
        }
    }

    @Test
    @Config(sdk = {26, 35, 36})
    public void reviewingAnotherVisitKeepsTheImportedLessonAndVideo() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile replay = sample();
        String id;
        try (LocalLibrary library = new LocalLibrary(context)) {
            id = library.saveReplay(replay);
            library.writeReflection(replay.date, "", "An earlier observation.", null);
        }
        File video = ReplayVideo.file(context, id);
        byte[] videoBytes = {1, 2, 3};
        Files.createDirectories(video.getParentFile().toPath());
        Files.write(video.toPath(), videoBytes);
        String passage = "Europa Clipper will study whether Europa has conditions that could support life.";
        String takeaway = "A moon can have an ocean beneath its ice.";
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, replay.date + " · " + replay.lesson.getString("topic"));
            chooseVisit(screen, replay, "Europa Clipper");
            label(screen, "Source review");
            label(screen, "Open source");
            assertNull(find(screen.get().findViewById(android.R.id.content), "Watch replay video"));
            EditText response = ReflectionHelpers.getField(screen.get(), "visitResponse");
            response.setText(takeaway);
            screen.recreate();
            label(screen, "Europa Clipper");
            label(screen, "Back to replay");

            click(screen, "Add saved passage");
            AlertDialog editor = ShadowAlertDialog.getLatestAlertDialog();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            ViewGroup custom = editor.findViewById(android.R.id.custom);
            ((EditText) custom.getChildAt(0)).setText(passage);
            editor.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            click(screen, "Show saved passage");
            assertEquals(View.VISIBLE, label(screen, passage).getVisibility());
            assertEquals(takeaway, label(screen, takeaway).getText().toString());
            click(screen, "Save takeaway to reflection");
            label(screen, "Answer saved to your reflection.");
            click(screen, "Save takeaway to reflection");
            label(screen, "This answer is already in your reflection.");
            screen.get().onBackPressed();
            label(screen, replay.lesson.getString("topic"));
            label(screen, "Watch replay video");
            try (LocalLibrary library = new LocalLibrary(context)) {
                assertEquals(passage, library.passageForLink(replay.date, "https://science.nasa.gov/mission/europa-clipper/"));
                assertEquals(replay.json.toString(), library.exportReplay(id));
                assertArrayEquals(videoBytes, Files.readAllBytes(video.toPath()));
                LocalLibrary.Reflection reflection = library.reflection(replay.date);
                assertEquals("", reflection.prompt);
                assertEquals("An earlier observation.\n\nWhat did you learn from “Europa Clipper”?\n\n" + takeaway, reflection.text);
            }
        }
    }

    @Test
    @Config(sdk = {26, 35, 36})
    public void returningToTheFirstVisitKeepsItsQuestionWithTheNewTakeaway() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile replay = sample();
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.saveReplay(replay);
        }
        String title = replay.date + " · " + replay.lesson.getString("topic");
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, title);
            chooseVisit(screen, replay, "Europa Clipper");
            ((EditText) ReflectionHelpers.getField(screen.get(), "visitResponse")).setText("Look for evidence of an ocean.");
            click(screen, "Save takeaway to reflection");
            click(screen, "Back to replay");
            chooseVisit(screen, replay, "Streams API concepts");
            ((EditText) ReflectionHelpers.getField(screen.get(), "visitResponse")).setText("A stream can transform data in chunks.");
            click(screen, "Save takeaway to reflection");
            click(screen, "Back to replay");
        }
        try (ActivityController<MainActivity> reopened = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(reopened, title);
            chooseVisit(reopened, replay, "Europa Clipper");
            ((EditText) ReflectionHelpers.getField(reopened.get(), "visitResponse")).setText("Check how the instruments infer what is beneath the ice.");
            click(reopened, "Save takeaway to reflection");
            label(reopened, "Answer saved to your reflection.");
            click(reopened, "Save takeaway to reflection");
            label(reopened, "This answer is already in your reflection.");
            click(reopened, "Back to replay");
            chooseVisit(reopened, replay, "Streams API concepts");
            ((EditText) ReflectionHelpers.getField(reopened.get(), "visitResponse")).setText("A stream can transform data in chunks.");
            click(reopened, "Save takeaway to reflection");
            label(reopened, "This answer is already in your reflection.");
        }
        try (LocalLibrary library = new LocalLibrary(context)) {
            LocalLibrary.Reflection saved = library.reflection(replay.date);
            assertEquals("What did you learn from “Europa Clipper”?", saved.prompt);
            assertEquals("Look for evidence of an ocean.\n\n"
                    + "What did you learn from “Streams API concepts”?\n\nA stream can transform data in chunks.\n\n"
                    + "What did you learn from “Europa Clipper”?\n\nCheck how the instruments infer what is beneath the ice.", saved.text);
        }
    }

    @Test public void removingOnlyTheVideoKeepsTheOpenLessonAndRemovingTheReplayRevealsThePreviousImport() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String yesterday = LocalDate.now().minusDays(1).toString();
        JSONObject previous = new JSONObject(sample().json.toString()).put("date", yesterday);
        ReplayFile original = new ReplayFile(previous);
        JSONObject changed = new JSONObject(previous.toString());
        changed.getJSONObject("lesson").put("topic", "An updated lesson").put("answer", "An updated answer.");
        File originalVideo;
        File updatedVideo;
        try (LocalLibrary library = new LocalLibrary(context)) {
            originalVideo = ReplayVideo.file(context, library.saveReplay(original));
            updatedVideo = ReplayVideo.file(context, library.saveReplay(new ReplayFile(changed)));
        }
        Files.createDirectories(updatedVideo.getParentFile().toPath());
        Files.write(originalVideo.toPath(), new byte[]{1});
        Files.write(updatedVideo.toPath(), new byte[]{2});

        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, "Review yesterday");
            label(screen, "An updated lesson");
            click(screen, "Start recall");
            click(screen, "Reveal answer");
            click(screen, "Remove video");
            ShadowAlertDialog.getLatestAlertDialog().getButton(DialogInterface.BUTTON_NEGATIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertTrue(updatedVideo.isFile());
            click(screen, "Remove video");
            ShadowAlertDialog.getLatestAlertDialog().getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            label(screen, "Attach replay video");
            assertEquals(View.VISIBLE, label(screen, "An updated answer.").getVisibility());
            assertFalse(updatedVideo.exists());
            assertTrue(originalVideo.isFile());

            Files.write(updatedVideo.toPath(), new byte[]{3});
            click(screen, "Remove replay");
            ShadowAlertDialog.getLatestAlertDialog().getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertFalse(updatedVideo.exists());
            assertTrue(originalVideo.isFile());
            click(screen, "Review yesterday");
            label(screen, original.lesson.getString("topic"));
            label(screen, "Watch replay video");
        }
    }

    @Test
    @Config(sdk = {26, 35})
    public void sampleAndHiddenAnswerSurviveActivityRecreation() throws Exception {
        ReplayFile replay = sample();
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            if (Build.VERSION.SDK_INT >= 28) assertEquals("Second Brain library", pane(screen).getAccessibilityPaneTitle());
            click(screen, "Try the five-minute sample");
            if (Build.VERSION.SDK_INT >= 28) assertEquals("Sample Daily Replay", pane(screen).getAccessibilityPaneTitle());
            label(screen, "Understand it");
            click(screen, "Read the video transcript");
            AlertDialog transcript = ShadowAlertDialog.getLatestAlertDialog();
            View transcriptContent = transcript.getWindow().getDecorView();
            TextView section = (TextView) find(transcriptContent, "Nine captures. One question.");
            assertNotNull(section);
            if (Build.VERSION.SDK_INT >= 28) assertTrue(section.isAccessibilityHeading());
            assertNotNull(find(transcriptContent, "Can you explain the gap?"));
            transcript.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            click(screen, "Start recall");
            TextView prompt = label(screen, "Check your understanding");
            if (Build.VERSION.SDK_INT >= 28) assertTrue(prompt.isAccessibilityHeading());
            EditText response = ReflectionHelpers.getField(screen.get(), "recallResponse");
            response.setText("The map measures the surface.");
            screen.recreate();
            if (Build.VERSION.SDK_INT >= 28) assertEquals("Replay recall", pane(screen).getAccessibilityPaneTitle());
            label(screen, "Watch the five-minute sample");
            View content = screen.get().findViewById(android.R.id.content);
            assertNull(find(content, "Understand it"));
            assertNull(find(content, "Worked example"));
            assertNull(find(content, "Browse " + replay.captures.length() + " captured items"));
            assertNull(find(content, "Read the video transcript"));
            label(screen, "The map measures the surface.");
            TextView answer = label(screen, replay.lesson.getString("answer"));
            assertEquals(View.GONE, answer.getVisibility());
            assertEquals(View.ACCESSIBILITY_LIVE_REGION_POLITE, answer.getAccessibilityLiveRegion());
            click(screen, "Reveal answer");
            assertEquals(View.VISIBLE, answer.getVisibility());
            click(screen, "Back to lesson");
            label(screen, "Understand it");
            click(screen, "Start recall");
            assertEquals(View.GONE, label(screen, replay.lesson.getString("answer")).getVisibility());
            screen.get().onBackPressed();
            label(screen, "Understand it");
        }
    }

    @Test
    @Config(sdk = {26, 35, 36})
    public void replayVideoReturnsToHiddenRecallAndRetainsTheDraftAfterRecreation() throws Exception {
        String answer = sample().lesson.getString("answer");
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, "Try the five-minute sample");
            click(screen, "Start recall");
            EditText response = ReflectionHelpers.getField(screen.get(), "recallResponse");
            response.setText("It measured the surface temperature.");
            click(screen, "Reveal answer");
            click(screen, "Back to lesson");

            click(screen, "Watch the five-minute sample");
            IntentForResult canceled = Shadows.shadowOf(screen.get()).getNextStartedActivityForResult();
            screen.get().onActivityResult(canceled.requestCode, Activity.RESULT_CANCELED, null);
            label(screen, "Understand it");

            click(screen, "Watch the five-minute sample");
            IntentForResult launch = Shadows.shadowOf(screen.get()).getNextStartedActivityForResult();
            screen.recreate();
            try (ActivityController<ReplayPlayerActivity> playback =
                         Robolectric.buildActivity(ReplayPlayerActivity.class, launch.intent).setup()) {
                View content = playback.get().findViewById(android.R.id.content);
                View recall = find(content, "Start recall");
                assertNotNull(recall);
                recall.performClick();
                assertTrue(playback.get().isFinishing());
                screen.get().onActivityResult(launch.requestCode, Shadows.shadowOf(playback.get()).getResultCode(), null);
            }
            label(screen, "Check your understanding");
            label(screen, "It measured the surface temperature.");
            assertEquals(View.GONE, label(screen, answer).getVisibility());
        }
    }

    @Test
    @Config(sdk = {26, 35, 36})
    public void guidedVideoReturnsToSourceRecallAndSavesItsQuestion() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile example = sample();
        JSONObject guided = new JSONObject(example.json.toString());
        String source = "https://science.nasa.gov/mission/europa-clipper/";
        String excerpt = "Europa can have an ocean below its ice.";
        guided.put("focusUrl", source);
        guided.remove("lesson");
        ReplayFile replay = new ReplayFile(guided);
        String id;
        try (LocalLibrary library = new LocalLibrary(context)) {
            id = library.saveReplay(replay);
            library.writeReplayPassage(replay.date, source, "Europa Clipper", excerpt, null);
        }
        File movie = ReplayVideo.file(context, id);
        Files.createDirectories(movie.getParentFile().toPath());
        try (InputStream sampleVideo = context.getResources().openRawResource(R.raw.sample_replay_video)) {
            Files.copy(sampleVideo, movie.toPath());
        }
        String prompt = "What did you learn from “Europa Clipper”?";
        String response = "An ocean can be hidden beneath the ice.";
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, replay.date + " · Source review");
            click(screen, "Watch replay video");
            IntentForResult launch = Shadows.shadowOf(screen.get()).getNextStartedActivityForResult();
            try (ActivityController<ReplayPlayerActivity> playback =
                         Robolectric.buildActivity(ReplayPlayerActivity.class, launch.intent).setup()) {
                View recall = find(playback.get().findViewById(android.R.id.content), "Start recall");
                assertNotNull(recall);
                assertTrue(recall.performClick());
                screen.get().onActivityResult(launch.requestCode, Shadows.shadowOf(playback.get()).getResultCode(), null);
            }
            label(screen, prompt);
            assertNull(find(screen.get().findViewById(android.R.id.content), "Reveal answer"));
            TextView savedPassage = label(screen, excerpt);
            assertEquals(View.GONE, savedPassage.getVisibility());
            ((EditText) ReflectionHelpers.getField(screen.get(), "recallResponse")).setText(response);
            click(screen, "Show saved passage");
            assertEquals(View.VISIBLE, savedPassage.getVisibility());
            label(screen, response);
            click(screen, "Hide saved passage");
            assertEquals(View.GONE, savedPassage.getVisibility());
            screen.recreate();
            label(screen, response);
            click(screen, "Save answer to reflection");
            label(screen, "Answer saved to your reflection.");
            click(screen, "Back to replay");
            label(screen, "Watch replay video");
        }
        try (LocalLibrary library = new LocalLibrary(context)) {
            LocalLibrary.Reflection saved = library.reflection(replay.date);
            assertEquals(prompt, saved.prompt);
            assertEquals(response, saved.text);
            assertEquals(response, library.recallDraft(id));
            assertEquals(replay.json.toString(), library.exportReplay(id));
        }
    }

    @Test
    @Config(sdk = {26, 36})
    public void importedReplaysWithTheSameTitleOpenTheirOwnRecallQuestions() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile original = sample();
        String originalQuestion = original.lesson.getString("question");
        String revisedQuestion = "How would you compare temperatures on two streets?";
        JSONObject edited = new JSONObject(original.json.toString());
        edited.getJSONObject("lesson").put("question", revisedQuestion);
        String id;
        try (LocalLibrary library = new LocalLibrary(context)) {
            id = library.saveReplay(original);
            library.saveReplay(new ReplayFile(edited));
        }
        String title = original.date + " · " + original.lesson.getString("topic");
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, title + "\nCopy 2 of 2 · " + revisedQuestion);
            click(screen, "Start recall");
            label(screen, revisedQuestion);
            click(screen, "Back to library");
            click(screen, title + "\nCopy 1 of 2 · " + originalQuestion);
            click(screen, "Start recall");
            label(screen, originalQuestion);
            try (LocalLibrary library = new LocalLibrary(context)) {
                library.removeReplay(id);
            }
            click(screen, "Back to library");
            click(screen, title);
            click(screen, "Start recall");
            label(screen, revisedQuestion);
        }
    }

    @Test
    @Config(sdk = {26, 36})
    public void importedRecallDraftSurvivesANewActivityAndStaysWithItsLesson() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile original = sample();
        JSONObject change = new JSONObject(original.json.toString());
        change.getJSONObject("lesson").put("topic", "Another lesson for the same day");
        String id;
        try (LocalLibrary library = new LocalLibrary(context)) {
            id = library.saveReplay(original);
            library.saveReplay(new ReplayFile(change));
        }
        String label = original.date + " · " + original.lesson.getString("topic");
        String other = original.date + " · Another lesson for the same day";
        String draft = "Compare air temperatures at the same height.";
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, label);
            click(screen, "Start recall");
            EditText response = ReflectionHelpers.getField(screen.get(), "recallResponse");
            response.setText(draft);
            click(screen, "Reveal answer");
            screen.pause().stop();
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            click(screen, other);
            click(screen, "Start recall");
            EditText empty = ReflectionHelpers.getField(screen.get(), "recallResponse");
            assertEquals("", empty.getText().toString());
            click(screen, "Back to library");
            click(screen, label);
            click(screen, "Start recall");
            EditText reopened = ReflectionHelpers.getField(screen.get(), "recallResponse");
            assertEquals(draft, reopened.getText().toString());
            assertEquals(View.GONE, label(screen, original.lesson.getString("answer")).getVisibility());
            assertNull(library.reflection(original.date));
            library.removeReplay(id);
            assertEquals(id, library.saveReplay(original));
            assertEquals("", library.recallDraft(id));
        }
    }

    @Test
    @Config(sdk = 36)
    public void recallCanResizeForTheKeyboardAndReturnsToTheNavigationBarInset() throws Exception {
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, "Try the five-minute sample");
            click(screen, "Start recall");
            EditText answer = ReflectionHelpers.getField(screen.get(), "recallResponse");
            answer.setText("A satellite measures surface temperature.");
            ViewGroup content = screen.get().findViewById(android.R.id.content);
            ViewGroup root = (ViewGroup) content.getChildAt(0);
            View scroll = root.getChildAt(0);

            assertEquals(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE,
                    screen.get().getWindow().getAttributes().softInputMode
                            & WindowManager.LayoutParams.SOFT_INPUT_MASK_ADJUST);
            WindowInsets.Builder bars = new WindowInsets.Builder()
                    .setInsets(WindowInsets.Type.statusBars(), Insets.of(0, 24, 0, 0))
                    .setInsets(WindowInsets.Type.navigationBars(), Insets.of(0, 0, 0, 28));
            root.dispatchApplyWindowInsets(bars.build());
            assertEquals(Color.BLACK, ((ColorDrawable) root.getBackground()).getColor());
            assertEquals(24, scroll.getPaddingTop());
            assertEquals(28, root.getPaddingBottom());
            assertEquals(0, scroll.getPaddingBottom());
            root.dispatchApplyWindowInsets(bars.setInsets(WindowInsets.Type.ime(), Insets.of(0, 0, 0, 290))
                    .setVisible(WindowInsets.Type.ime(), true).build());
            assertEquals(28, root.getPaddingBottom());
            assertEquals(262, scroll.getPaddingBottom());
            root.dispatchApplyWindowInsets(bars.setInsets(WindowInsets.Type.ime(), Insets.NONE)
                    .setVisible(WindowInsets.Type.ime(), false).build());
            assertEquals(28, root.getPaddingBottom());
            assertEquals(0, scroll.getPaddingBottom());
            assertEquals("A satellite measures surface temperature.", answer.getText().toString());
        }
    }

    @Test
    @Config(sdk = 36, qualifiers = "land")
    public void playerRecallButtonClearsTheDisplayCutoutAndNavigationBar() {
        Intent intent = new Intent(RuntimeEnvironment.getApplication(), ReplayPlayerActivity.class)
                .putExtra(ReplayPlayerActivity.PLAY_SAMPLE, true);
        try (ActivityController<ReplayPlayerActivity> screen = Robolectric.buildActivity(ReplayPlayerActivity.class, intent).setup()) {
            ViewGroup content = screen.get().findViewById(android.R.id.content);
            ViewGroup root = (ViewGroup) content.getChildAt(0);
            View recall = find(root, "Start recall");
            assertNotNull(recall);

            root.dispatchApplyWindowInsets(new WindowInsets.Builder()
                    .setInsets(WindowInsets.Type.statusBars(), Insets.of(0, 24, 0, 0))
                    .setInsets(WindowInsets.Type.navigationBars(), Insets.of(0, 0, 0, 28))
                    .setDisplayCutout(new DisplayCutout(Insets.of(44, 0, 0, 0),
                            new Rect(0, 160, 44, 250), null, null, null))
                    .build());
            root.measure(View.MeasureSpec.makeMeasureSpec(800, View.MeasureSpec.EXACTLY),
                    View.MeasureSpec.makeMeasureSpec(400, View.MeasureSpec.EXACTLY));
            root.layout(0, 0, 800, 400);

            Rect bounds = new Rect(0, 0, recall.getWidth(), recall.getHeight());
            root.offsetDescendantRectToMyCoords(recall, bounds);
            assertTrue(bounds.width() > 0 && bounds.height() > 0);
            assertTrue(bounds.left >= 44);
            assertTrue(bounds.bottom <= 400 - 28);
            assertTrue(recall.performClick());
            assertEquals(Activity.RESULT_OK, Shadows.shadowOf(screen.get()).getResultCode());
        }
    }

    @Test public void reflectionEditKeepsTheDraftAndChecksItsOriginalRevisionAfterRotation() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String day = "2026-10-14";
        String question = "What can the map tell you?";
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.writeReflection(day, question, "Original observation", null);
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            click(screen, day);
            label(screen, question);
            ((EditText) label(screen, "Original observation")).setText("My unsaved edit");
            String revision = library.reflection(day).revision;
            library.writeReflection(day, question, "A newer reflection", revision);

            screen.recreate();
            label(screen, question);
            label(screen, "My unsaved edit");
            click(screen, "Save reflection");
            label(screen, "The reflection changed. Reopen the date to see the latest version.");
            assertEquals("A newer reflection", library.reflection(day).text);

            click(screen, "Back to library");
            click(screen, day);
            ((EditText) label(screen, "A newer reflection")).setText("My updated explanation");
            screen.recreate();
            click(screen, "Save reflection");
            label(screen, question);
            assertEquals("My updated explanation", library.reflection(day).text);
            assertEquals(question, library.reflection(day).prompt);
        }
    }

    @Test public void findsAnOlderReflectionByQuestionAndAnswerWithoutSavedLinks() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String foundDay = "2026-10-14";
        String otherDay = "2026-10-15";
        String question = "Where was the café terrace?";
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.writeReflection(foundDay, question, "Compare the evening shade.", null);
            library.writeReflection(otherDay, "When does the gallery close?", "Check its weekend hours.", null);
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            View content = screen.get().findViewById(android.R.id.content);
            ArrayList<View> inputs = new ArrayList<>();
            content.findViewsWithText(inputs, "Search saved reflections", View.FIND_VIEWS_WITH_CONTENT_DESCRIPTION);
            assertEquals(1, inputs.size());
            ((EditText) inputs.get(0)).setText("CAFE shade");
            label(screen, "1 reflection found.");
            label(screen, question);
            assertNull(find(content, otherDay));
            screen.recreate();
            label(screen, "CAFE shade");
            click(screen, foundDay);
            label(screen, question);
            label(screen, "Compare the evening shade.");
            click(screen, "Back to library");
            label(screen, "CAFE shade");
            assertNull(find(screen.get().findViewById(android.R.id.content), otherDay));
        }
    }

    @Test public void recallAnswerAppendsOnceToTheExistingLocalReflection() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile replay = sample();
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.saveReplay(replay);
            library.writeReflection(replay.date, "Earlier question", "Earlier observation", null);
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, replay.date + " · " + replay.lesson.getString("topic"));
            click(screen, "Start recall");
            EditText response = ReflectionHelpers.getField(screen.get(), "recallResponse");
            response.setText("Measure the air separately.");
            click(screen, "Reveal answer");
            label(screen, "Measure the air separately.");
            click(screen, "Save answer to reflection");
            label(screen, "Answer saved to your reflection.");
            click(screen, "Save answer to reflection");
            label(screen, "This answer is already in your reflection.");
        }
        try (LocalLibrary library = new LocalLibrary(context)) {
            LocalLibrary.Reflection saved = library.reflection(replay.date);
            assertEquals("Earlier question", saved.prompt);
            assertEquals("Earlier observation\n\n" + replay.lesson.getString("question") + "\n\nMeasure the air separately.", saved.text);
        }
    }

    @Test public void savedLinkOffersANamedRemovalActionThatStillAsksForConfirmation() {
        Context context = RuntimeEnvironment.getApplication();
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.saveLink("https://example.org/shade", "Shade notes");
        }
        String text = "Shade notes · " + LocalDate.now();
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            TextView entry = label(screen, text);
            int longClick = AccessibilityNodeInfo.AccessibilityAction.ACTION_LONG_CLICK.getId();
            AccessibilityNodeInfo node = entry.createAccessibilityNodeInfo();
            try {
                assertTrue(node.getActionList().stream().anyMatch(action ->
                        action.getId() == longClick && "Remove saved link".equals(String.valueOf(action.getLabel()))));
            } finally {
                node.recycle();
            }
            assertTrue(entry.performAccessibilityAction(longClick, null));
            AlertDialog confirmation = ShadowAlertDialog.getLatestAlertDialog();
            assertTrue(confirmation.isShowing());
            label(screen, text);
            confirmation.getButton(DialogInterface.BUTTON_NEGATIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertFalse(confirmation.isShowing());
            label(screen, text);
            assertTrue(entry.performAccessibilityAction(longClick, null));
            ShadowAlertDialog.getLatestAlertDialog().getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertNull(find(screen.get().findViewById(android.R.id.content), text));
        }
    }

    @Test public void dayReviewShowsTheSourceCountAndRestoresTheSourceChosenFromThePicker() {
        Context context = RuntimeEnvironment.getApplication();
        String day = LocalDate.now().toString();
        String shade = "https://example.org/shade";
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.saveLink(shade, "Shade notes");
            library.saveLink("https://example.org/lighting", "Lighting notes");
            library.writePassage(day, shade, "Measure under matching conditions.", null);
        }

        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, "Review today");
            label(screen, "2 saved links");
            label(screen, "Shade notes");
            click(screen, "Choose a source");
            AlertDialog picker = ShadowAlertDialog.getLatestAlertDialog();
            assertEquals(0, picker.getListView().getCheckedItemPosition());
            picker.getListView().performItemClick(null, 1, picker.getListView().getAdapter().getItemId(1));
            label(screen, "Lighting notes");
            label(screen, "Add saved passage");
            screen.recreate();
            label(screen, "Lighting notes");
            click(screen, "Choose a source");
            picker = ShadowAlertDialog.getLatestAlertDialog();
            assertEquals(1, picker.getListView().getCheckedItemPosition());
            picker.getListView().performItemClick(null, 0, picker.getListView().getAdapter().getItemId(0));
            click(screen, "Show saved passage");
            assertEquals(View.VISIBLE, label(screen, "Measure under matching conditions.").getVisibility());
        }
    }

    @Test
    @Config(sdk = {26, 36})
    public void dayReviewSuggestsSavedPassagesAndManualSavesBeforeAutomaticVisits() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String day = LocalDate.now().toString();
        String backup = "{\"captures\":{\"" + day + "\":["
                + "{\"url\":\"https://example.org/history\",\"title\":\"History visit\",\"timestamp\":900,\"source\":\"backfill\"},"
                + "{\"url\":\"https://example.org/visit\",\"title\":\"Recent visit\",\"timestamp\":800,\"source\":\"live\"},"
                + "{\"url\":\"https://example.org/saved\",\"title\":\"Manual save\",\"timestamp\":300,\"source\":\"manual\"},"
                + "{\"url\":\"https://example.org/notes\",\"title\":\"Saved notes\",\"timestamp\":100,"
                + "\"passage\":{\"text\":\"Compare measurements\",\"savedAt\":400}},"
                + "{\"url\":\"https://example.org/old\",\"title\":\"Legacy save\",\"timestamp\":50}"
                + "]}}";
        try (LocalLibrary library = new LocalLibrary(context)) {
            library.importLibraryBackup(new ByteArrayInputStream(backup.getBytes(StandardCharsets.UTF_8)));
            try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
                click(screen, "Review today");
                label(screen, "Saved notes");
            }
            library.writePassage(day, "https://example.org/notes", null, "Compare measurements");
        }
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, "Review today");
            label(screen, "Manual save");
            click(screen, "Choose a source");
            ListAdapter choices = ShadowAlertDialog.getLatestAlertDialog().getListView().getAdapter();
            assertEquals(5, choices.getCount());
            assertEquals("Manual save", choices.getItem(0));
            assertEquals("Saved notes", choices.getItem(1));
            assertEquals("Legacy save", choices.getItem(2));
            assertEquals("Recent visit", choices.getItem(3));
            assertEquals("History visit", choices.getItem(4));
        }
    }

    private static View pane(ActivityController<MainActivity> screen) {
        return ReflectionHelpers.getField(screen.get(), "body");
    }

    @Test public void importedReplayAndRevealedAnswerSurviveActivityRecreation() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile replay = sample();
        String answer = replay.lesson.getString("answer");
        replay.lesson.put("idea", answer);
        // Seed the private library as it looks after import. Device tests exercise media extraction.
        String id;
        try (LocalLibrary library = new LocalLibrary(context)) {
            id = library.saveReplay(replay);
        }
        File privateMovie = ReplayVideo.file(context, id);
        Files.createDirectories(privateMovie.getParentFile().toPath());
        try (InputStream movie = context.getResources().openRawResource(R.raw.sample_replay_video)) {
            Files.copy(movie, privateMovie.toPath());
        }
        assertNull(ReplayVideo.readTranscript(privateMovie));
        byte[] narration = "[{\"title\":\"Offline lesson\",\"speech\":[\"Measure the air directly.\"]}]"
                .getBytes(StandardCharsets.UTF_8);
        try (DataOutputStream out = new DataOutputStream(Files.newOutputStream(privateMovie.toPath(), StandardOpenOption.APPEND))) {
            out.writeInt(narration.length + 36);
            out.writeBytes("uuid");
            out.writeLong(0xc6a205a9b63e4aacL);
            out.writeLong(0xbedab68d08b4acbbL);
            out.write(narration);
            out.writeInt(narration.length);
            out.writeBytes("SBTXTV01");
        }

        String entry = replay.date + " · " + replay.lesson.getString("topic");
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, entry);
            label(screen, "Watch replay video");
            click(screen, "Read the video transcript");
            AlertDialog transcript = ShadowAlertDialog.getLatestAlertDialog();
            assertNotNull(find(transcript.getWindow().getDecorView(), "Measure the air directly."));
            transcript.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            assertEquals(View.VISIBLE, label(screen, answer).getVisibility());
            click(screen, "Start recall");
            assertNull(find(screen.get().findViewById(android.R.id.content), "Read the video transcript"));
            assertEquals(View.GONE, label(screen, answer).getVisibility());
            click(screen, "Reveal answer");
            screen.recreate();
            label(screen, "Watch replay video");
            label(screen, "Hide answer");
            assertEquals(View.VISIBLE, label(screen, answer).getVisibility());
            click(screen, "Back to library");
            screen.recreate();
            click(screen, entry);
            click(screen, "Start recall");
            assertEquals(View.GONE, label(screen, answer).getVisibility());
        }
    }

    @Test
    @Config(sdk = {26, 35})
    public void backupPickerAllowsGenericFileTypesAndValidatesContents() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        File transfer = File.createTempFile("library-backup", ".json", context.getCacheDir());
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            Files.write(transfer.toPath(), "Not a backup".getBytes(StandardCharsets.UTF_8));
            click(screen, "Restore library backup");
            IntentForResult picker = Shadows.shadowOf(screen.get()).getNextStartedActivityForResult();
            assertEquals(Intent.ACTION_OPEN_DOCUMENT, picker.intent.getAction());
            assertEquals("*/*", picker.intent.getType());
            screen.get().onActivityResult(picker.requestCode, Activity.RESULT_OK, new Intent().setData(Uri.fromFile(transfer)));
            awaitUi(() -> "Choose a valid Second Brain library backup up to 16 MB.".equals(ShadowToast.getTextOfLatestToast()));
        } finally {
            Files.deleteIfExists(transfer.toPath());
        }
    }

    @Test public void backupRangeSurvivesRecreationInTheDatePickerAndTheFilePicker() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        File destination = File.createTempFile("range-backup", ".json", context.getCacheDir());
        String selected = "2026-12-13";
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            library.writeReflection(selected, "Original question", "Selected reflection", null);
            library.writeReflection("2026-12-14", "Later question", "Outside the range", null);
            click(screen, "Export a date range");
            DatePickerDialog from = (DatePickerDialog) ShadowAlertDialog.getLatestAlertDialog();
            from.getDatePicker().updateDate(2026, 11, 13);
            from.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            DatePickerDialog previous = (DatePickerDialog) ShadowAlertDialog.getLatestAlertDialog();
            screen.recreate();
            DatePickerDialog through = (DatePickerDialog) ShadowAlertDialog.getLatestAlertDialog();
            assertNotSame(previous, through);
            through.getDatePicker().updateDate(2026, 11, 13);
            through.getButton(DialogInterface.BUTTON_POSITIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            int request = Shadows.shadowOf(screen.get()).getNextStartedActivityForResult().requestCode;
            screen.recreate();
            screen.get().onActivityResult(request, Activity.RESULT_OK, new Intent().setData(Uri.fromFile(destination)));
            awaitUi(() -> "Backup saved.".equals(ShadowToast.getTextOfLatestToast()));
            JSONObject archive = new JSONObject(new String(Files.readAllBytes(destination.toPath()), StandardCharsets.UTF_8));
            JSONObject notes = archive.getJSONObject("reflections");
            assertEquals(1, notes.length());
            assertEquals("Original question", notes.getJSONObject(selected).getString("prompt"));
        } finally {
            Files.deleteIfExists(destination.toPath());
        }
    }

    @Test public void removingALessonWhileTheExportPickerIsOpenPreservesTheDestination() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        ReplayFile replay = sample();
        File destination = File.createTempFile("second-brain-existing-export", ".json", context.getCacheDir());
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup();
             LocalLibrary library = new LocalLibrary(context)) {
            String id = library.saveReplay(replay);
            screen.recreate();
            click(screen, replay.date + " · " + replay.lesson.getString("topic"));
            click(screen, "Export replay");
            int request = Shadows.shadowOf(screen.get()).getNextStartedActivityForResult().requestCode;
            Intent result = new Intent().setData(Uri.fromFile(destination));
            screen.get().onActivityResult(request, Activity.RESULT_OK, result);
            awaitUi(() -> "Replay saved.".equals(ShadowToast.getTextOfLatestToast()));
            assertEquals(replay.json.toString(), new String(Files.readAllBytes(destination.toPath()), StandardCharsets.UTF_8));

            click(screen, "Export replay");
            Shadows.shadowOf(screen.get()).getNextStartedActivityForResult();
            library.removeReplay(id);
            screen.get().onActivityResult(request, Activity.RESULT_OK, result);
            awaitUi(() -> "Could not save the replay.".equals(ShadowToast.getTextOfLatestToast()));
            assertEquals(replay.json.toString(), new String(Files.readAllBytes(destination.toPath()), StandardCharsets.UTF_8));
        } finally {
            Files.deleteIfExists(destination.toPath());
        }
    }

    @Test public void updatesTheRecreatedLibraryWhenAnImportFinishesAfterRotation() throws Exception {
        ReplayFile replay = sample();
        String entry = replay.date + " · " + replay.lesson.getString("topic");
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            CountDownLatch release = importSample(screen);
            try {
                MainActivity old = screen.get();
                screen.recreate();
                assertNotSame(old, screen.get());
                assertNull(find(screen.get().findViewById(android.R.id.content), entry));
            } finally {
                release.countDown();
            }
            awaitUi(() -> find(screen.get().findViewById(android.R.id.content), entry) != null);
            assertEquals("Replay saved on this device.", ShadowToast.getTextOfLatestToast());
        }
    }

    @Test public void anImportFinishingAfterRotationKeepsTheReaderOnTheOpenLesson() throws Exception {
        ReplayFile replay = sample();
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            CountDownLatch release = importSample(screen);
            try {
                click(screen, "Try the five-minute sample");
                click(screen, "Start recall");
                click(screen, "Reveal answer");
                screen.recreate();
            } finally {
                release.countDown();
            }
            awaitUi(() -> "Replay saved on this device.".equals(ShadowToast.getTextOfLatestToast()));
            label(screen, "Hide answer");
            click(screen, "Back to library");
            label(screen, replay.date + " · " + replay.lesson.getString("topic"));
        }
    }

    private static CountDownLatch importSample(ActivityController<MainActivity> screen) throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        byte[] replay;
        try (InputStream source = context.getAssets().open("sample-replay.json")) {
            replay = source.readAllBytes();
        }
        Uri file = Uri.parse("content://second-brain-test/replay.json");
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch release = new CountDownLatch(1);
        Shadows.shadowOf(context.getContentResolver()).registerInputStreamSupplier(file, () -> {
            started.countDown();
            try {
                if (!release.await(10, TimeUnit.SECONDS)) throw new AssertionError("Import did not resume");
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                throw new AssertionError(error);
            }
            return new ByteArrayInputStream(replay);
        });
        click(screen, "Import replay");
        int request = Shadows.shadowOf(screen.get()).getNextStartedActivityForResult().requestCode;
        screen.get().onActivityResult(request, Activity.RESULT_OK, new Intent().setData(file));
        assertTrue("Import did not start", started.await(5, TimeUnit.SECONDS));
        return release;
    }

    private static void awaitUi(BooleanSupplier condition) throws Exception {
        long timeout = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        do {
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            if (condition.getAsBoolean()) return;
            Thread.sleep(10);
        } while (System.nanoTime() < timeout);
        throw new AssertionError("Import result did not reach the screen");
    }

    private static ReplayFile sample() throws Exception {
        try (InputStream source = RuntimeEnvironment.getApplication().getAssets().open("sample-replay.json")) {
            return ReplayFile.read(source);
        }
    }

    private static void click(ActivityController<MainActivity> screen, String text) {
        assertTrue(label(screen, text).performClick());
    }

    @Test
    @Config(sdk = {26, 36})
    public void capturedItemSearchFindsTheOriginalVisitBySiteOrTitle() throws Exception {
        ReplayFile replay = sample();
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            click(screen, "Try the five-minute sample");
            click(screen, "Browse " + replay.captures.length() + " captured items");
            AlertDialog dialog = ShadowAlertDialog.getLatestAlertDialog();
            EditText search = dialog.findViewById(android.R.id.input);
            android.widget.ListView visits = dialog.getListView();
            ListAdapter adapter = visits.getAdapter();
            search.setText("no-such-capture");
            assertEquals(0, adapter.getCount());
            assertEquals(View.VISIBLE, find(dialog.getWindow().getDecorView(), "No matching captures.").getVisibility());
            search.setText(" NASA.GOV ");
            assertEquals(1, adapter.getCount());
            assertEquals("Europa Clipper\nscience.nasa.gov", adapter.getItem(0).toString());
            search.setText("");
            assertEquals(replay.captures.length(), adapter.getCount());
            search.setText("api CONCEPTS");
            assertEquals(1, adapter.getCount());
            assertTrue(visits.performItemClick(null, 0, adapter.getItemId(0)));
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            label(screen, "Source review");
            label(screen, "Streams API concepts");
        }
    }

    private static void chooseVisit(ActivityController<MainActivity> screen, ReplayFile replay, String title) {
        click(screen, "Browse " + replay.captures.length() + " captured items");
        android.widget.ListView visits = ShadowAlertDialog.getLatestAlertDialog().getListView();
        ListAdapter adapter = visits.getAdapter();
        assertEquals(replay.captures.length(), adapter.getCount());
        for (int index = 0; index < adapter.getCount(); index++) {
            String label = adapter.getItem(index).toString();
            if (label.equals(title) || label.startsWith(title + "\n")) {
                assertTrue(visits.performItemClick(null, index, adapter.getItemId(index)));
                Shadows.shadowOf(Looper.getMainLooper()).idle();
                return;
            }
        }
        throw new AssertionError("Could not find capture " + title);
    }

    private static TextView label(ActivityController<MainActivity> screen, String text) {
        TextView label = find(screen.get().findViewById(android.R.id.content), text);
        assertNotNull(text, label);
        return label;
    }

    private static TextView find(View view, String text) {
        if (view instanceof TextView && text.contentEquals(((TextView) view).getText())) return (TextView) view;
        if (view instanceof ViewGroup) {
            ViewGroup group = (ViewGroup) view;
            for (int index = 0; index < group.getChildCount(); index++) {
                TextView label = find(group.getChildAt(index), text);
                if (label != null) return label;
            }
        }
        return null;
    }
}
