package org.learnablelabs.secondbrain;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.AssetFileDescriptor;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.ParcelFileDescriptor;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.MediaController;
import android.widget.Toast;
import android.widget.VideoView;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;

public final class ReplayPlayerActivity extends Activity {
    static final String PLAY_SAMPLE = "playSample";
    private final Set<Integer> syncChapterPositions = new HashSet<>();
    private VideoView player;
    private Button chaptersButton;
    private MediaController controls;
    private AlertDialog chapterPicker;
    private boolean resumed;
    private boolean suspended;
    private boolean restorePosition;
    private boolean startWhenReady;
    private int position;
    private int pendingChapterPosition = -1;
    private ReplayPlaybackBookmark bookmark;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        startWhenReady = state == null;
        restorePosition = state != null;
        if (state != null) position = state.getInt("position");
        boolean sample = getIntent().getBooleanExtra(PLAY_SAMPLE, false);
        Uri source;
        File movie = null;
        if (sample) {
            source = Uri.parse("android.resource://" + getPackageName() + "/" + R.raw.sample_replay_video);
        } else {
            try { movie = ReplayVideo.file(this, getIntent().getStringExtra("replayId")); }
            catch (IllegalArgumentException error) { finish(); return; }
            if (!movie.isFile()) {
                Toast.makeText(this, "This video is no longer available.", Toast.LENGTH_LONG).show();
                finish();
                return;
            }
            source = Uri.fromFile(movie);
            bookmark = new ReplayPlaybackBookmark(movie);
            if (state == null) {
                position = bookmark.position();
                restorePosition = position > 0;
            }
        }
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(android.graphics.Color.BLACK);
        EdgeInsets.pad(frame, false);
        player = new VideoView(this);
        player.setContentDescription(sample ? "Sample replay video" : "Daily Replay video");
        FrameLayout surface = new FrameLayout(this);
        surface.addView(player, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        layout.addView(surface, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1));
        chaptersButton = new Button(this);
        chaptersButton.setText("Chapters");
        chaptersButton.setAllCaps(false);
        chaptersButton.setVisibility(View.GONE);
        LinearLayout actions = new LinearLayout(this);
        actions.addView(chaptersButton, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        Button recallButton = new Button(this);
        recallButton.setText("Start recall");
        recallButton.setAllCaps(false);
        recallButton.setOnClickListener(view -> {
            setResult(RESULT_OK);
            finish();
        });
        actions.addView(recallButton, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1));
        layout.addView(actions);
        frame.addView(layout, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 35) {
            // Apply this after the window decor loads its defaults. The player already draws a black background.
            getWindow().setNavigationBarContrastEnforced(false);
        }
        List<ReplayChapter> chapters = readChapters(movie);
        findChapterSyncPositions(source, chapters);
        controls = new MediaController(this);
        controls.setAnchorView(player);
        player.setMediaController(controls);
        player.setOnErrorListener((video, what, detail) -> {
            Toast.makeText(this, "Could not play this video.", Toast.LENGTH_LONG).show();
            finish();
            return true;
        });
        player.setOnPreparedListener(video -> {
            video.setOnSeekCompleteListener(seeked -> pendingChapterPosition = -1);
            List<ReplayChapter> playable = new ArrayList<>();
            for (ReplayChapter chapter : chapters) {
                if (chapter.position < player.getDuration()) playable.add(chapter);
            }
            if (playable.size() > 1) {
                chaptersButton.setVisibility(View.VISIBLE);
                chaptersButton.setOnClickListener(view -> showChapters(playable, video));
            }
            preparePlayback();
        });
        player.setOnCompletionListener(video -> {
            pendingChapterPosition = -1;
            if (bookmark != null) bookmark.remember(0, player.getDuration());
        });
        player.setVideoURI(source);
    }

    private void preparePlayback() {
        if (!resumed || player == null || player.getDuration() <= 0) return;
        if (restorePosition) {
            player.seekTo(position < player.getDuration() ? position : 0);
            restorePosition = false;
        }
        if (startWhenReady) {
            startWhenReady = false;
            player.start();
        } else {
            controls.show();
        }
    }

    private void rememberPosition() {
        if (player != null && !restorePosition && player.getDuration() > 0) {
            position = pendingChapterPosition >= 0 ? pendingChapterPosition : player.getCurrentPosition();
            if (bookmark != null) bookmark.remember(position, player.getDuration());
        }
    }

    private List<ReplayChapter> readChapters(File movie) {
        try {
            if (movie != null) {
                try (FileInputStream input = new FileInputStream(movie)) {
                    return ReplayChapter.read(input.getChannel(), 0, input.getChannel().size());
                }
            }
            try (AssetFileDescriptor asset = getResources().openRawResourceFd(R.raw.sample_replay_video)) {
                // The parser checks offsets against the whole APK, but the asset stream can report only the entry size.
                try (FileInputStream input = new ParcelFileDescriptor.AutoCloseInputStream(
                        ParcelFileDescriptor.dup(asset.getFileDescriptor()))) {
                    return ReplayChapter.read(input.getChannel(), asset.getStartOffset(), asset.getLength());
                }
            }
        } catch (IOException | RuntimeException error) {
            return Collections.emptyList();
        }
    }

    private void findChapterSyncPositions(Uri source, List<ReplayChapter> chapters) {
        if (chapters.isEmpty()) return;
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(this, source, null);
            for (int track = 0; track < extractor.getTrackCount(); track++) {
                String type = extractor.getTrackFormat(track).getString(MediaFormat.KEY_MIME);
                if (type == null || !type.startsWith("video/")) continue;
                extractor.selectTrack(track);
                // The extractor can expose the video's composition offset. Chapters and playback start at zero.
                extractor.seekTo(0, MediaExtractor.SEEK_TO_NEXT_SYNC);
                long trackStartUs = extractor.getSampleTime();
                if (trackStartUs < 0) return;
                for (ReplayChapter chapter : chapters) {
                    long positionUs = trackStartUs + chapter.position * 1000L;
                    extractor.seekTo(positionUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC);
                    long sampleUs = extractor.getSampleTime();
                    if (sampleUs >= 0 && Math.abs(sampleUs - positionUs) < 1000
                            && (extractor.getSampleFlags() & MediaExtractor.SAMPLE_FLAG_SYNC) != 0) {
                        syncChapterPositions.add(chapter.position);
                    }
                }
                return;
            }
        } catch (IOException | RuntimeException error) {
            syncChapterPositions.clear();
        } finally {
            extractor.release();
        }
    }

    private void showChapters(List<ReplayChapter> chapters, MediaPlayer video) {
        String[] entries = new String[chapters.size()];
        for (int index = 0; index < chapters.size(); index++) {
            ReplayChapter chapter = chapters.get(index);
            int seconds = chapter.position / 1000;
            entries[index] = String.format(Locale.getDefault(), "%d:%02d · %s", seconds / 60, seconds % 60, chapter.title);
        }
        boolean wasPlaying = player.isPlaying();
        if (wasPlaying) player.pause();
        controls.hide();
        AlertDialog picker = new AlertDialog.Builder(this).setTitle("Chapters")
                .setItems(entries, (dialog, index) -> {
                    int target = chapters.get(index).position;
                    int mode = syncChapterPositions.contains(target) ? MediaPlayer.SEEK_CLOSEST_SYNC : MediaPlayer.SEEK_CLOSEST;
                    pendingChapterPosition = target;
                    video.seekTo(target, mode);
                })
                .setNegativeButton("Cancel", null).create();
        picker.setOnDismissListener(dialog -> {
            if (chapterPicker != picker) return;
            chapterPicker = null;
            if (wasPlaying && resumed && !isFinishing()) player.start();
        });
        chapterPicker = picker;
        picker.show();
    }

    @Override protected void onStart() {
        super.onStart();
        if (suspended) {
            suspended = false;
            player.resume();
        }
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        preparePlayback();
    }

    @Override protected void onPause() {
        resumed = false;
        startWhenReady = false;
        if (chapterPicker != null) {
            AlertDialog picker = chapterPicker;
            chapterPicker = null;
            picker.dismiss();
        }
        rememberPosition();
        if (player != null) {
            player.pause();
            controls.hide();
        }
        super.onPause();
    }

    @Override protected void onStop() {
        if (player != null) {
            chaptersButton.setVisibility(View.GONE);
            chaptersButton.setOnClickListener(null);
            restorePosition = true;
            pendingChapterPosition = -1;
            suspended = true;
            player.suspend();
        }
        super.onStop();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        if (resumed) rememberPosition();
        state.putInt("position", position);
        super.onSaveInstanceState(state);
    }

    @Override protected void onDestroy() {
        if (player != null) player.stopPlayback();
        super.onDestroy();
    }
}
