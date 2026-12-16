package org.learnablelabs.secondbrain;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertThrows;

public class ReplayVideoExportTest {
    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test public void missingInvalidAndOversizedMoviesDoNotOpenTheDestination() throws IOException {
        Path movie = temporary.getRoot().toPath().resolve("video.mp4");
        ReplayVideo.ExportDestination destination = () -> {
            throw new AssertionError("Invalid exports must leave the destination alone");
        };
        assertThrows(IOException.class, () -> ReplayVideo.exportVideo(movie.toFile(), "{}", destination));
        Files.write(movie, new byte[]{0, 0, 0, 8, 'n', 'o', 'p', 'e'});
        assertThrows(IOException.class, () -> ReplayVideo.exportVideo(movie.toFile(), "{}", destination));
        Files.write(movie, new byte[]{0, 0, 0, 8, 'f', 't', 'y', 'p'});
        try (RandomAccessFile file = new RandomAccessFile(movie.toFile(), "rw")) {
            file.setLength(64L * 1024 * 1024);
        }
        assertThrows(IOException.class, () -> ReplayVideo.exportVideo(movie.toFile(), "{}", destination));
        assertThrows(IOException.class, () -> ReplayVideo.exportVideo(movie.toFile(), "", destination));
    }

    @Test public void exportContinuesFromTheOpenedMovieIfItIsRemovedWhileChoosingAnOutput() throws IOException {
        byte[] video = {0, 0, 0, 8, 'f', 't', 'y', 'p', 1, 2, 3};
        Path movie = temporary.newFile("video.mp4").toPath();
        Files.write(movie, video);
        ByteArrayOutputStream standalone = new ByteArrayOutputStream();
        ReplayVideo.exportVideo(movie.toFile(), null, () -> standalone);
        assertArrayEquals(video, standalone.toByteArray());

        ByteArrayOutputStream combined = new ByteArrayOutputStream();
        ReplayVideo.exportVideo(movie.toFile(), "{}", () -> {
            Files.delete(movie);
            return combined;
        });
        byte[] written = combined.toByteArray();
        assertArrayEquals(video, Arrays.copyOf(written, video.length));
        assertEquals(2, ByteBuffer.wrap(written, written.length - 12, 4).getInt());
        assertEquals("SBMP4V01", new String(written, written.length - 8, 8, StandardCharsets.US_ASCII));
    }
}
