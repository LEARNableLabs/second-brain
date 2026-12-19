package org.learnablelabs.secondbrain;

import android.util.AtomicFile;
import android.util.Log;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;

/** A per-video position stored beside the imported movie in the private library. */
final class ReplayPlaybackBookmark {
    private static final int MINIMUM_REMAINING_MS = 5_000;
    private final File movie;
    private final AtomicFile bookmark;
    private final long modified;
    private final long size;

    ReplayPlaybackBookmark(File movie) {
        this.movie = movie;
        bookmark = bookmarkFile(movie);
        modified = movie.lastModified();
        size = movie.length();
    }

    int position() {
        try (DataInputStream input = new DataInputStream(bookmark.openRead())) {
            if (input.readLong() != modified || input.readLong() != size) return 0;
            return Math.max(0, input.readInt());
        } catch (IOException ignored) {
            return 0;
        }
    }

    void remember(int position, int duration) {
        if (movie.lastModified() != modified || movie.length() != size || duration <= 0) return;
        if (position < MINIMUM_REMAINING_MS || duration - position < MINIMUM_REMAINING_MS) {
            bookmark.delete();
            return;
        }
        FileOutputStream file = null;
        try {
            file = bookmark.startWrite();
            DataOutputStream output = new DataOutputStream(file);
            output.writeLong(modified);
            output.writeLong(size);
            output.writeInt(position);
            bookmark.finishWrite(file);
        } catch (IOException error) {
            bookmark.failWrite(file);
            Log.w("ReplayVideo", "Could not save the playback position", error);
        }
    }

    static void clear(File movie) { bookmarkFile(movie).delete(); }

    private static AtomicFile bookmarkFile(File movie) {
        return new AtomicFile(new File(movie.getParentFile(), movie.getName() + ".position"));
    }
}
