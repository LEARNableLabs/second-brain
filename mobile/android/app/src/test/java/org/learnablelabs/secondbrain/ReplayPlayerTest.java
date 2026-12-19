package org.learnablelabs.secondbrain;

import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Looper;
import android.view.View;
import android.widget.MediaController;
import android.widget.VideoView;
import java.io.File;
import java.io.InputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Map;
import org.junit.Test;
import org.junit.runner.RunWith;
import org.robolectric.Robolectric;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.Shadows;
import org.robolectric.android.controller.ActivityController;
import org.robolectric.annotation.Config;
import org.robolectric.annotation.Implementation;
import org.robolectric.annotation.Implements;
import org.robolectric.shadows.ShadowAlertDialog;
import org.robolectric.shadows.ShadowMediaExtractor;
import org.robolectric.shadows.ShadowVideoView;
import org.robolectric.util.ReflectionHelpers;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35)
public class ReplayPlayerTest {
    @Test public void startsOnceWhenPreparedBeforeResumeAndRestoresPositionAfterBackgrounding() {
        try (ActivityController<ReplayPlayerActivity> screen = openPlayer().create().start()) {
            VideoView player = video(screen);
            finishPreparation(screen);
            assertFalse(player.isPlaying());
            screen.resume().visible();
            assertTrue(player.isPlaying());

            player.seekTo(237_000);
            screen.pause().stop();
            ShadowVideoView shadow = Shadows.shadowOf(player);
            assertEquals(ShadowVideoView.SUSPEND, shadow.getCurrentVideoState());
            // Model the decoder dropping its state along with the playback surface.
            player.seekTo(0);
            shadow.setDuration(0);
            screen.restart().resume().visible();
            assertEquals(ShadowVideoView.RESUME, shadow.getCurrentVideoState());
            finishPreparation(screen);
            assertEquals(237_000, player.getCurrentPosition());
            assertFalse(player.isPlaying());
        }
    }

    @Test
    @Config(sdk = {26, 35, 36}, shadows = OffsetVideoExtractor.class)
    public void findsAndSeeksToTheBundledSampleChapters() {
        try (ActivityController<ReplayPlayerActivity> screen = openPlayer().setup()) {
            SeekRecordingPlayer decoder = finishPreparation(screen);
            AlertDialog picker = openChapters(screen);
            assertEquals("1:37 · A fifteen-degree gap", picker.getListView().getAdapter().getItem(3));
            Shadows.shadowOf(picker).clickOnItem(3);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertEquals(97_625L, decoder.position);
            assertEquals(MediaPlayer.SEEK_CLOSEST_SYNC, decoder.mode);
        }
    }

    @Test
    @Config(sdk = {26, 35, 36})
    public void choosingAChapterPausesNarrationAndRestoresThePreviousPlaybackState() throws Exception {
        try (ActivityController<ReplayPlayerActivity> screen = openImportedPlayer().setup()) {
            SeekRecordingPlayer decoder = finishPreparation(screen);
            VideoView player = video(screen);
            player.seekTo(10_000);

            AlertDialog picker = openChapters(screen);
            assertFalse(player.isPlaying());
            picker.getButton(DialogInterface.BUTTON_NEGATIVE).performClick();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertTrue(player.isPlaying());
            assertEquals(10_000, player.getCurrentPosition());
            assertEquals(-1L, decoder.position);

            picker = openChapters(screen);
            assertFalse(player.isPlaying());
            Shadows.shadowOf(picker).clickOnItem(3);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertEquals(97_625L, decoder.position);
            assertEquals(MediaPlayer.SEEK_CLOSEST, decoder.mode);
            assertTrue(player.isPlaying());

            player.pause();
            picker = openChapters(screen);
            Shadows.shadowOf(picker).clickOnItem(0);
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertEquals(0L, decoder.position);
            assertFalse(player.isPlaying());

            player.start();
            picker = openChapters(screen);
            screen.pause().stop().restart().resume().visible();
            Shadows.shadowOf(Looper.getMainLooper()).idle();
            assertFalse(picker.isShowing());
            assertFalse(player.isPlaying());
            View chaptersButton = ReflectionHelpers.getField(screen.get(), "chaptersButton");
            assertEquals(View.GONE, chaptersButton.getVisibility());
        }
    }

    private static AlertDialog openChapters(ActivityController<ReplayPlayerActivity> screen) {
        ArrayList<View> matches = new ArrayList<>();
        screen.get().getWindow().getDecorView().findViewsWithText(matches, "Chapters", View.FIND_VIEWS_WITH_TEXT);
        assertEquals(1, matches.size());
        assertTrue(matches.get(0).performClick());
        AlertDialog picker = ShadowAlertDialog.getLatestAlertDialog();
        assertNotNull(picker);
        assertTrue(picker.isShowing());
        return picker;
    }

    @Test public void keepsAnImportedReplaysPositionIfRecreatedBeforeTheDecoderIsReady() throws Exception {
        try (ActivityController<ReplayPlayerActivity> screen = openImportedPlayer().setup()) {
            VideoView player = video(screen);
            finishPreparation(screen);
            assertTrue(player.isPlaying());
            player.seekTo(130_000);

            screen.recreate();
            // Rotate again before the new decoder reports its loaded position.
            screen.recreate();
            VideoView restored = video(screen);
            finishPreparation(screen);
            assertEquals(130_000, restored.getCurrentPosition());
            assertFalse(restored.isPlaying());
        }
    }

    @Test public void aFreshPlayerResumesAnImportedVideoAndClearsProgressAtTheEnd() throws Exception {
        Intent intent;
        try (ActivityController<ReplayPlayerActivity> screen = openImportedPlayer().setup()) {
            finishPreparation(screen);
            video(screen).seekTo(142_000);
            intent = new Intent(screen.get().getIntent());
            screen.pause().stop();
        }
        try (ActivityController<ReplayPlayerActivity> screen = Robolectric.buildActivity(ReplayPlayerActivity.class, intent).setup()) {
            finishPreparation(screen);
            assertEquals(142_000, video(screen).getCurrentPosition());
            assertTrue(video(screen).isPlaying());
            video(screen).seekTo(299_000);
            screen.pause().stop();
        }
        try (ActivityController<ReplayPlayerActivity> screen = Robolectric.buildActivity(ReplayPlayerActivity.class, intent).setup()) {
            finishPreparation(screen);
            assertEquals(0, video(screen).getCurrentPosition());
        }
    }

    @Test public void keepsTheSelectedChapterWhenLeavingBeforeTheSeekFinishes() throws Exception {
        Intent intent;
        try (ActivityController<ReplayPlayerActivity> screen = openImportedPlayer().setup()) {
            finishPreparation(screen);
            video(screen).seekTo(10_000);
            Shadows.shadowOf(openChapters(screen)).clickOnItem(3);
            assertEquals(10_000, video(screen).getCurrentPosition());
            intent = new Intent(screen.get().getIntent());
            screen.pause().stop();
        }
        try (ActivityController<ReplayPlayerActivity> screen = Robolectric.buildActivity(ReplayPlayerActivity.class, intent).setup()) {
            SeekRecordingPlayer decoder = finishPreparation(screen);
            assertEquals(97_625, video(screen).getCurrentPosition());
            Shadows.shadowOf(openChapters(screen)).clickOnItem(0);
            decoder.seekComplete.onSeekComplete(decoder);
            video(screen).seekTo(60_000);
            screen.pause().stop();
        }
        try (ActivityController<ReplayPlayerActivity> screen = Robolectric.buildActivity(ReplayPlayerActivity.class, intent).setup()) {
            finishPreparation(screen);
            assertEquals(60_000, video(screen).getCurrentPosition());
        }
    }

    @Test public void removingAnImportedVideoClearsItsPlaybackPosition() throws Exception {
        try (ActivityController<ReplayPlayerActivity> screen = openImportedPlayer().setup()) {
            finishPreparation(screen);
            video(screen).seekTo(140_000);
            String id = screen.get().getIntent().getStringExtra("replayId");
            File movie = ReplayVideo.file(screen.get(), id);
            screen.pause().stop();
            assertEquals(140_000, new ReplayPlaybackBookmark(movie).position());
            try (LocalLibrary library = new LocalLibrary(screen.get())) { library.removeVideo(id); }
            assertFalse(movie.isFile());
            assertFalse(new File(movie.getParentFile(), movie.getName() + ".position").exists());
        }
    }

    private static ActivityController<ReplayPlayerActivity> openPlayer() {
        Intent intent = new Intent(RuntimeEnvironment.getApplication(), ReplayPlayerActivity.class);
        intent.putExtra(ReplayPlayerActivity.PLAY_SAMPLE, true);
        return Robolectric.buildActivity(ReplayPlayerActivity.class, intent);
    }

    private static ActivityController<ReplayPlayerActivity> openImportedPlayer() throws Exception {
        Context context = RuntimeEnvironment.getApplication();
        String id;
        try (InputStream input = context.getAssets().open("sample-replay.json");
             LocalLibrary library = new LocalLibrary(context)) {
            id = library.saveReplay(ReplayFile.read(input));
        }
        File movie = ReplayVideo.file(context, id);
        Files.createDirectories(movie.getParentFile().toPath());
        try (InputStream input = context.getResources().openRawResource(R.raw.sample_replay_video)) {
            Files.copy(input, movie.toPath());
        }
        Intent intent = new Intent(context, ReplayPlayerActivity.class).putExtra("replayId", id);
        return Robolectric.buildActivity(ReplayPlayerActivity.class, intent);
    }

    private static VideoView video(ActivityController<ReplayPlayerActivity> screen) {
        return ReflectionHelpers.getField(screen.get(), "player");
    }

    private static SeekRecordingPlayer finishPreparation(ActivityController<ReplayPlayerActivity> screen) {
        VideoView player = video(screen);
        MediaController controls = ReflectionHelpers.getField(screen.get(), "controls");
        // The shadow skips VideoView's attachment of the controller to the prepared player.
        controls.setMediaPlayer(player);
        ShadowVideoView shadow = Shadows.shadowOf(player);
        shadow.setDuration(300_000);
        SeekRecordingPlayer decoder = new SeekRecordingPlayer();
        shadow.getOnPreparedListener().onPrepared(decoder);
        return decoder;
    }

    @Implements(MediaExtractor.class)
    public static final class OffsetVideoExtractor extends ShadowMediaExtractor {
        private static final long FIRST_KEYFRAME_US = 250_000;
        private static final long WORKED_EXAMPLE_KEYFRAME_US = 97_625_000 + FIRST_KEYFRAME_US;
        private long sampleUs;

        @Implementation @Override
        protected void setDataSource(Context context, Uri uri, Map<String, String> headers) {}

        @Implementation @Override
        protected int getTrackCount() { return 1; }

        @Implementation @Override
        protected MediaFormat getTrackFormat(int index) {
            return MediaFormat.createVideoFormat("video/avc", 640, 360);
        }

        @Implementation @Override
        protected void selectTrack(int index) {}

        @Implementation
        protected void seekTo(long positionUs, int mode) {
            sampleUs = positionUs == WORKED_EXAMPLE_KEYFRAME_US ? WORKED_EXAMPLE_KEYFRAME_US : FIRST_KEYFRAME_US;
        }

        @Implementation
        protected long getSampleTime() { return sampleUs; }

        @Implementation
        protected int getSampleFlags() { return MediaExtractor.SAMPLE_FLAG_SYNC; }
    }

    private static final class SeekRecordingPlayer extends MediaPlayer {
        long position = -1;
        int mode = -1;
        OnSeekCompleteListener seekComplete;

        @Override public void setOnSeekCompleteListener(OnSeekCompleteListener listener) {
            seekComplete = listener;
        }

        @Override public void seekTo(long position, int mode) {
            this.position = position;
            this.mode = mode;
        }
    }
}
