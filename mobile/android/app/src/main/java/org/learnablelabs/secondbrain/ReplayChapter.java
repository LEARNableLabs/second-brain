package org.learnablelabs.secondbrain;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

final class ReplayChapter {
    final int position;
    final String title;

    private ReplayChapter(int position, String title) {
        this.position = position;
        this.title = title;
    }

    static List<ReplayChapter> read(FileChannel file, long start, long length) throws IOException {
        if (start < 0 || length <= 0 || length > file.size() - start) return Collections.emptyList();
        Range movie = findBox(file, new Range(start, start + length), 0x6d6f6f76); // moov
        Range metadata = findBox(file, movie, 0x75647461); // udta
        Range chapters = findBox(file, metadata, 0x6368706c); // chpl
        if (chapters == null || chapters.end - chapters.start > 8457) return Collections.emptyList();
        ByteBuffer data = readAt(file, chapters.start, (int) (chapters.end - chapters.start));
        if (data == null || data.remaining() < 9 || data.getInt() != 0x01000000) return Collections.emptyList();
        data.getInt(); // Reserved.
        int count = Byte.toUnsignedInt(data.get());
        if (count < 2 || count > 32) return Collections.emptyList();
        List<ReplayChapter> result = new ArrayList<>(count);
        int previous = -1;
        for (int index = 0; index < count; index++) {
            if (data.remaining() < 9) return Collections.emptyList();
            long ticks = data.getLong();
            int size = Byte.toUnsignedInt(data.get());
            if (ticks < 0 || ticks >= 6_000_000_000L || size > data.remaining()) return Collections.emptyList();
            int position = (int) (ticks / 10_000);
            byte[] name = new byte[size];
            data.get(name);
            String title = new String(name, StandardCharsets.UTF_8).trim();
            if ((index == 0 && position != 0) || position <= previous || title.isEmpty()) return Collections.emptyList();
            result.add(new ReplayChapter(position, title));
            previous = position;
        }
        return result;
    }

    private static Range findBox(FileChannel file, Range parent, int wanted) throws IOException {
        if (parent == null) return null;
        long offset = parent.start;
        for (int index = 0; index < 256 && parent.end - offset >= 8; index++) {
            ByteBuffer header = readAt(file, offset, 8);
            if (header == null) return null;
            long size = Integer.toUnsignedLong(header.getInt());
            int type = header.getInt();
            int headerSize = 8;
            if (size == 1) {
                if (parent.end - offset < 16) return null;
                ByteBuffer extended = readAt(file, offset + 8, 8);
                if (extended == null) return null;
                size = extended.getLong();
                headerSize = 16;
            } else if (size == 0) {
                size = parent.end - offset;
            }
            if (size < headerSize || size > parent.end - offset) return null;
            if (type == wanted) return new Range(offset + headerSize, offset + size);
            offset += size;
        }
        return null;
    }

    private static ByteBuffer readAt(FileChannel file, long offset, int size) throws IOException {
        ByteBuffer buffer = ByteBuffer.allocate(size);
        while (buffer.hasRemaining()) {
            if (file.read(buffer, offset + buffer.position()) <= 0) return null;
        }
        buffer.flip();
        return buffer;
    }

    private static final class Range {
        final long start;
        final long end;

        Range(long start, long end) {
            this.start = start;
            this.end = end;
        }
    }
}
