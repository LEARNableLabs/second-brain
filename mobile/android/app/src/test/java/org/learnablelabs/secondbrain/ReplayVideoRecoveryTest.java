package org.learnablelabs.secondbrain;

import android.app.Application;
import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ReplayVideoRecoveryTest {
    @Test
    @Config(sdk = {26, 36})
    public void importingTheSameVideoKeepsItsProgressAndReplacingItClearsProgress() throws Exception {
        Application app = RuntimeEnvironment.getApplication();
        try (LocalLibrary library = new LocalLibrary(app);
             InputStream lesson = app.getAssets().open("sample-replay.json")) {
            ReplayFile replay = ReplayFile.read(lesson);
            String id = library.saveReplay(replay);
            File movie = ReplayVideo.file(app, id);
            Files.createDirectories(movie.getParentFile().toPath());
            File staging = File.createTempFile(".import-", ".mp4", movie.getParentFile());
            byte[] contents = new byte[64 * 1024 + 7];
            try {
                Files.write(staging.toPath(), contents);
                library.attachVideo(id, staging, replay);
                new ReplayPlaybackBookmark(movie).remember(140_000, 300_000);

                Files.write(staging.toPath(), contents);
                library.attachVideo(id, staging, replay);
                assertEquals(140_000, new ReplayPlaybackBookmark(movie).position());

                // A same-size replacement with a difference only in the final block is a different movie.
                contents[contents.length - 1] = 1;
                Files.write(staging.toPath(), contents);
                library.attachVideo(id, staging, replay);
                assertArrayEquals(contents, Files.readAllBytes(movie.toPath()));
                assertEquals(0, new ReplayPlaybackBookmark(movie).position());
            } finally {
                Files.deleteIfExists(staging.toPath());
            }
        }
    }

    @Test public void relaunchClearsOnlyAppCreatedStagingFiles() throws Exception {
        Application app = RuntimeEnvironment.getApplication();
        assertTrue(app instanceof SecondBrainApplication);
        File complete = ReplayVideo.file(app, "a".repeat(64));
        File directory = complete.getParentFile();
        Files.createDirectories(directory.toPath());
        Files.write(complete.toPath(), new byte[]{1});
        File partial = File.createTempFile(".import-", ".mp4", directory);
        Files.write(partial.toPath(), new byte[]{2});
        File unrelated = new File(directory, ".import-manual.mp4");
        Files.write(unrelated.toPath(), new byte[]{3});
        File folder = new File(directory, ".import-3.mp4");
        Files.createDirectory(folder.toPath());
        File alias = new File(directory, ".import-4.mp4");
        Files.createSymbolicLink(alias.toPath(), complete.toPath());

        // Activity recreation occurs within the active process, where a copy can still be in progress.
        try (ActivityController<MainActivity> screen = Robolectric.buildActivity(MainActivity.class).setup()) {
            screen.recreate();
            assertTrue(partial.isFile());
        }
        app.onCreate();

        assertFalse(partial.exists());
        assertTrue(complete.isFile());
        assertTrue(unrelated.isFile());
        assertTrue(folder.isDirectory());
        assertTrue(Files.isSymbolicLink(alias.toPath()));
    }
}
