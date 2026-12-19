package org.learnablelabs.secondbrain;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.time.LocalDate;
import java.time.format.DateTimeParseException;
import java.util.Objects;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class ReplayFile {
    static final int MAX_BYTES = 2 * 1024 * 1024;
    static final String[] LESSON_FIELDS = {"topic", "sourceUrl", "why", "idea", "exercise", "question", "answer"};
    private static final String[] CAPTURE_FIELDS = {"url", "title", "domain", "source"};
    private static final Pattern URL_SCHEME = Pattern.compile("^[a-zA-Z][a-zA-Z0-9+.-]*:");
    final JSONObject json;
    final String date;
    final JSONArray captures;
    final JSONObject lesson;
    final JSONObject reviewSource;

    static ReplayFile read(InputStream input) throws IOException, JSONException {
        JSONObject json = readJson(input, MAX_BYTES);
        removeNull(json, "lesson");
        removeNull(json, "focusUrl");
        JSONObject lesson = json.optJSONObject("lesson");
        if (lesson != null) removeNull(lesson, "example");

        // Stored records use the constructor so older imported entries remain readable.
        ReplayFile replay = new ReplayFile(json);
        if (replay.date.length() != 10 || replay.date.startsWith("0000-")) {
            throw new JSONException("Expected a four-digit Gregorian year from 0001 to 9999");
        }
        for (int index = 0; index < replay.captures.length(); index++) {
            String url = text(replay.captures.getJSONObject(index), "url");
            if (!URL_SCHEME.matcher(url).find()) throw new JSONException("Expected an absolute replay source URL");
        }
        return replay;
    }

    private static void removeNull(JSONObject object, String key) {
        if (object.isNull(key)) object.remove(key);
    }

    static JSONObject readJson(InputStream input, int limit) throws IOException, JSONException {
        if (input == null) throw new IOException("Could not open the file");
        ByteArrayOutputStream data = new ByteArrayOutputStream();
        byte[] buffer = new byte[8192];
        for (int count; (count = input.read(buffer)) != -1; ) {
            if (data.size() + count > limit) throw new IOException("File exceeds the import limit");
            data.write(buffer, 0, count);
        }
        return new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8));
    }

    ReplayFile(JSONObject json) throws JSONException {
        this.json = json;
        if (!"second-brain-replay".equals(text(json, "format"))
                || !(json.get("version") instanceof Number) || json.getDouble("version") != 1) {
            throw new JSONException("Unsupported replay file");
        }
        date = text(json, "date");
        try { LocalDate.parse(date); }
        catch (DateTimeParseException error) { throw new JSONException("Invalid replay date"); }
        captures = json.getJSONArray("captures");
        if (captures.length() == 0) throw new JSONException("Replay has no captures");
        lesson = json.has("lesson") ? json.getJSONObject("lesson") : null;
        if (lesson != null) {
            for (String field : LESSON_FIELDS) {
                if (text(lesson, field).trim().isEmpty()) throw new JSONException("Lesson field is empty");
            }
            if (lesson.has("example") && text(lesson, "example").trim().isEmpty()) {
                throw new JSONException("Example is empty");
            }
        }
        String focus = json.has("focusUrl") ? text(json, "focusUrl") : null;
        if (lesson != null && focus != null) throw new JSONException("Choose a lesson or a source review");
        String preferred = lesson == null ? focus : text(lesson, "sourceUrl");
        JSONObject selected = null;
        JSONObject latestManual = null;
        JSONObject latestLive = null;
        for (int index = 0; index < captures.length(); index++) {
            JSONObject capture = captures.getJSONObject(index);
            String url = text(capture, "url");
            text(capture, "title");
            text(capture, "domain");
            String source = text(capture, "source");
            if (!validCaptureSource(source)) {
                throw new JSONException("Invalid capture source");
            }
            if (url.equals(preferred)) selected = capture;
            if (source.equals("manual")) latestManual = capture;
            if (source.equals("live")) latestLive = capture;
        }
        if (preferred != null && selected == null) throw new JSONException("Replay source is missing");
        if (selected != null) reviewSource = selected;
        else if (latestManual != null) reviewSource = latestManual;
        else if (latestLive != null) reviewSource = latestLive;
        else reviewSource = captures.getJSONObject(captures.length() - 1);
    }

    static boolean validCaptureSource(String source) {
        return "manual".equals(source) || "live".equals(source) || "backfill".equals(source);
    }

    static String captureLabel(JSONObject capture) {
        String title = capture.optString("title").trim();
        String domain = capture.optString("domain");
        if (!title.isEmpty()) return title;
        return domain.isEmpty() ? capture.optString("url") : domain;
    }

    boolean matches(ReplayFile other) throws JSONException {
        if (!date.equals(other.date) || !sameField(json, other.json, "focusUrl")) return false;
        if (lesson == null || other.lesson == null) {
            if (lesson != other.lesson) return false;
        } else {
            if (!sameField(lesson, other.lesson, "example")) return false;
            for (String field : LESSON_FIELDS) if (!sameField(lesson, other.lesson, field)) return false;
        }
        if (captures.length() != other.captures.length()) return false;
        for (int index = 0; index < captures.length(); index++) {
            JSONObject capture = captures.getJSONObject(index);
            JSONObject candidate = other.captures.getJSONObject(index);
            for (String field : CAPTURE_FIELDS) if (!sameField(capture, candidate, field)) return false;
        }
        return true;
    }

    private static boolean sameField(JSONObject left, JSONObject right, String field) {
        return Objects.equals(left.optString(field, null), right.optString(field, null));
    }

    static String webUrl(String text) {
        if (text == null || text.length() > 16384) return null;
        try {
            URI uri = new URI(text);
            String scheme = uri.getScheme();
            if (("https".equalsIgnoreCase(scheme) || "http".equalsIgnoreCase(scheme))
                    && uri.getHost() != null && uri.getRawUserInfo() == null) return uri.toASCIIString();
        } catch (URISyntaxException ignored) {
            // A share target can receive arbitrary text.
        }
        return null;
    }

    static String backupAddress(String text) {
        String web = webUrl(text);
        if (web != null) return web;
        if (text.length() > 16384) return null;
        try {
            URI uri = new URI(text);
            if ("claude-code".equalsIgnoreCase(uri.getScheme()) && "conversation".equalsIgnoreCase(uri.getHost())
                    && uri.getRawUserInfo() == null && uri.getPort() == -1) return text;
        } catch (URISyntaxException ignored) {
            // Backup references must be valid URIs.
        }
        return null;
    }

    static String text(JSONObject object, String key) throws JSONException {
        Object value = object.get(key);
        if (value instanceof String) return (String) value;
        throw new JSONException("Unexpected value for " + key);
    }
}
