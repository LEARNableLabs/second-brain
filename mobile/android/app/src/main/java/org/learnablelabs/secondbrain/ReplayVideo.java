package org.learnablelabs.secondbrain;

import android.content.Context;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.util.Log;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.util.Arrays;
import java.util.UUID;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class ReplayVideo {
    private static final long MAX_SIZE = 64L * 1024 * 1024;
    private static final UUID USER_TYPE = UUID.fromString("8d6ee87d-d436-45b1-aca8-138a04e6992d");
    private static final String MARKER = "SBMP4V01";
    private static final UUID TRANSCRIPT_TYPE = UUID.fromString("c6a205a9-b63e-4aac-beda-b68d08b4acbb");
    private static final long TRANSCRIPT_MARKER = 0x5342545854563031L; // SBTXTV01
    private static final String STAGING_PREFIX = ".import-";
    private static final Pattern STAGED_MOVIE = Pattern.compile(Pattern.quote(STAGING_PREFIX) + "[0-9]+\\.mp4");

    private static File directory(Context context) {
        return new File(context.getNoBackupFilesDir(), "replay-videos");
    }

    static File file(Context context, String id) {
        if (id == null || !id.matches("[a-f0-9]{64}")) throw new IllegalArgumentException("Invalid replay");
        return new File(directory(context), id + ".mp4");
    }

    static void discardInterruptedImports(Context context) {
        File[] entries = directory(context).listFiles((folder, name) -> STAGED_MOVIE.matcher(name).matches());
        if (entries == null) return;
        for (File entry : entries) {
            if (!Files.isRegularFile(entry.toPath(), LinkOption.NOFOLLOW_LINKS)) continue;
            try {
                Files.deleteIfExists(entry.toPath());
            } catch (IOException error) {
                Log.w("ReplayVideo", "Could not discard a partial video import", error);
            }
        }
    }

    static final class VideoNotSaved extends IOException {
        VideoNotSaved(Throwable cause) {
            super("The lesson was saved. Reimport the MP4 to retry video attachment.", cause);
        }
    }

    static final class LessonMismatch extends IOException {
        LessonMismatch() {
            super("This MP4 contains a different replay. Open Import replay to save it with its own lesson.");
        }
    }

    static void importMovie(Context context, Uri source, String id) throws IOException, JSONException {
        try (InputStream input = context.getContentResolver().openInputStream(source)) {
            File staging = stage(context, input);
            try {
                ReplayFile embedded = extractReplay(staging, false);
                validate(staging);
                try (LocalLibrary library = new LocalLibrary(context)) { library.attachVideo(id, staging, embedded); }
            } finally {
                Files.deleteIfExists(staging.toPath());
            }
        }
    }

    static void importPhoneReplay(Context context, InputStream input) throws IOException, JSONException {
        File staging = stage(context, input);
        try {
            ReplayFile replay = extractReplay(staging, true);
            validate(staging);
            try (LocalLibrary library = new LocalLibrary(context)) {
                String id = library.saveReplay(replay);
                try {
                    library.attachVideo(id, staging, null);
                } catch (IOException | RuntimeException error) {
                    throw new VideoNotSaved(error);
                }
            }
        } finally {
            Files.deleteIfExists(staging.toPath());
        }
    }

    static boolean sameMovie(File staging, File saved) throws IOException {
        long remaining = staging.length();
        if (!saved.isFile() || saved.length() != remaining) return false;
        try (RandomAccessFile incoming = new RandomAccessFile(staging, "r");
             RandomAccessFile existing = new RandomAccessFile(saved, "r")) {
            byte[] newBlock = new byte[64 * 1024];
            byte[] savedBlock = new byte[newBlock.length];
            while (remaining > 0) {
                int count = (int) Math.min(remaining, newBlock.length);
                incoming.readFully(newBlock, 0, count);
                existing.readFully(savedBlock, 0, count);
                // Bytes beyond count are untouched and already equal.
                if (!Arrays.equals(newBlock, savedBlock)) return false;
                remaining -= count;
            }
            return true;
        }
    }

    @FunctionalInterface
    interface ExportDestination {
        OutputStream open() throws IOException;
    }

    static void exportVideo(File movie, String replay, ExportDestination destination) throws IOException {
        byte[] json = replay == null ? null : replay.getBytes(StandardCharsets.UTF_8);
        if (json != null && (json.length == 0 || json.length > ReplayFile.MAX_BYTES)) {
            throw new IOException("Replay exceeds the 2 MB limit");
        }
        try (FileInputStream input = new FileInputStream(movie)) {
            long movieSize = input.getChannel().size();
            long replaySize = json == null ? 0 : 36L + json.length;
            if (movieSize + replaySize > MAX_SIZE) throw new IOException("The video and lesson exceed the 64 MB limit");
            byte[] buffer = new byte[65536];
            new DataInputStream(input).readFully(buffer, 0, 8);
            if (!isMp4(buffer)) throw new IOException("Expected an MP4 file");
            // A document provider can truncate the destination as soon as it opens.
            try (DataOutputStream output = new DataOutputStream(destination.open())) {
                output.write(buffer, 0, 8);
                for (int count; (count = input.read(buffer)) != -1; ) output.write(buffer, 0, count);
                if (json != null) {
                    output.writeInt(36 + json.length);
                    output.writeBytes("uuid");
                    output.writeLong(USER_TYPE.getMostSignificantBits());
                    output.writeLong(USER_TYPE.getLeastSignificantBits());
                    output.write(json);
                    output.writeInt(json.length);
                    output.writeBytes(MARKER);
                }
            }
        }
    }

    private static File stage(Context context, InputStream input) throws IOException {
        if (input == null) throw new IOException("Could not open the selected file");
        File folder = directory(context);
        Files.createDirectories(folder.toPath());
        File staging = File.createTempFile(STAGING_PREFIX, ".mp4", folder);
        boolean complete = false;
        try {
            try (FileOutputStream output = new FileOutputStream(staging)) {
                byte[] buffer = new byte[65536];
                long total = 0;
                for (int count; (count = input.read(buffer)) != -1; ) {
                    total += count;
                    if (total > MAX_SIZE) throw new IOException("Video exceeds the 64 MB limit");
                    output.write(buffer, 0, count);
                }
                output.getFD().sync();
            }
            complete = true;
            return staging;
        } finally {
            if (!complete) Files.deleteIfExists(staging.toPath());
        }
    }

    private static ReplayFile extractReplay(File staging, boolean required) throws IOException, JSONException {
        try (RandomAccessFile file = new RandomAccessFile(staging, "rw")) {
            long size = file.length();
            if (size < 44) {
                if (!required) return null;
                throw new IOException("Expected a Second Brain replay MP4");
            }
            file.seek(size - 12);
            int replaySize = file.readInt();
            byte[] marker = new byte[8];
            file.readFully(marker);
            boolean hasMarker = MARKER.equals(new String(marker, StandardCharsets.US_ASCII));
            if (!required && !hasMarker) return null;
            long boxSize = 36L + replaySize;
            long offset = size - boxSize;
            if (!hasMarker || replaySize <= 0 || replaySize > ReplayFile.MAX_BYTES || offset < 8) {
                throw new IOException("Expected a Second Brain replay MP4");
            }
            file.seek(offset);
            if (file.readInt() != boxSize || file.readInt() != 0x75756964
                    || file.readLong() != USER_TYPE.getMostSignificantBits()
                    || file.readLong() != USER_TYPE.getLeastSignificantBits()) {
                throw new IOException("Invalid replay metadata");
            }
            byte[] json = new byte[replaySize];
            file.readFully(json);
            ReplayFile replay = ReplayFile.read(new ByteArrayInputStream(json));
            // Keep the movie and its transcript without the replay's source records.
            file.setLength(offset);
            file.getFD().sync();
            return replay;
        }
    }

    static JSONArray readTranscript(File movie) {
        try (RandomAccessFile file = new RandomAccessFile(movie, "r")) {
            long size = file.length();
            if (size < 44 || size > MAX_SIZE) return null;
            file.seek(size - 12);
            int bytes = file.readInt();
            long boxSize = 36L + bytes;
            if (file.readLong() != TRANSCRIPT_MARKER || bytes <= 0 || bytes > 128 * 1024 || size - boxSize < 8) return null;
            file.seek(size - boxSize);
            if (file.readInt() != boxSize || file.readInt() != 0x75756964
                    || file.readLong() != TRANSCRIPT_TYPE.getMostSignificantBits()
                    || file.readLong() != TRANSCRIPT_TYPE.getLeastSignificantBits()) return null;
            byte[] json = new byte[bytes];
            file.readFully(json);
            JSONArray scenes = new JSONArray(new String(json, StandardCharsets.UTF_8));
            if (scenes.length() == 0 || scenes.length() > 32) return null;
            for (int index = 0; index < scenes.length(); index++) {
                JSONObject scene = scenes.getJSONObject(index);
                JSONArray speech = scene.getJSONArray("speech");
                if (!(scene.get("title") instanceof String) || speech.length() == 0) return null;
                for (int line = 0; line < speech.length(); line++) {
                    if (!(speech.get(line) instanceof String)) return null;
                }
            }
            return scenes;
        } catch (IOException | JSONException error) {
            return null;
        }
    }

    static boolean isMp4(byte[] header) {
        return header.length >= 8 && header[4] == 'f' && header[5] == 't' && header[6] == 'y' && header[7] == 'p';
    }

    private static void validate(File file) throws IOException {
        byte[] header = new byte[8];
        try (DataInputStream input = new DataInputStream(new FileInputStream(file))) {
            input.readFully(header);
        }
        if (!isMp4(header)) {
            throw new IOException("Expected an MP4 file");
        }
        MediaExtractor extractor = new MediaExtractor();
        try {
            extractor.setDataSource(file.getAbsolutePath());
            boolean video = false;
            boolean audio = false;
            for (int index = 0; index < extractor.getTrackCount(); index++) {
                MediaFormat format = extractor.getTrackFormat(index);
                String mime = format.getString(MediaFormat.KEY_MIME);
                video |= "video/avc".equals(mime);
                audio |= "audio/mp4a-latm".equals(mime);
            }
            if (!video || !audio) throw new IOException("Expected MP4 with H.264 video and AAC narration");
        } finally {
            extractor.release();
        }
    }
}
