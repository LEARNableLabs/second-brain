package org.learnablelabs.secondbrain;

import android.app.Activity;
import android.app.AlertDialog;
import android.app.DatePickerDialog;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcelable;
import android.text.Editable;
import android.text.InputFilter;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ArrayAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.text.Normalizer;
import java.time.LocalDate;
import java.time.ZoneId;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

public final class MainActivity extends Activity {
    private static final int PICK_REPLAY = 1;
    private static final int EXPORT_LINKS = 2;
    private static final int EXPORT_REPLAY = 3;
    private static final int ATTACH_VIDEO = 4;
    private static final int EXPORT_VIDEO = 5;
    private static final int IMPORT_BACKUP = 6;
    private static final int EXPORT_BACKUP = 7;
    private static final int EXPORT_PHONE_REPLAY = 8;
    private static final int EXPORT_BACKUP_RANGE = 9;
    private static final int PLAY_REPLAY = 10;
    private static final String SAMPLE_REPLAY = "sample";
    private FileOperations files;
    private boolean retainingFiles;
    private ScrollView scroll;
    private LinearLayout body;
    private boolean readingReplay;
    private OnBackInvokedCallback replayBackCallback;
    private String replayToExport;
    private String openedReplay;
    private int reviewedVisit = -1;
    private boolean recalling;
    private boolean answerRevealed;
    private String recallDraft = "";
    private String savedRecallDraft;
    private EditText recallResponse;
    private EditText visitResponse;
    private String reviewDay;
    private String reviewSource;
    private String reflectionDay;
    private String reflectionPrompt;
    private LocalLibrary.Reflection reflectionBaseline;
    private EditText reflectionAnswer;
    private String reflectionSearch = "";
    private Uri pendingReplayShare;
    private AlertDialog replayShareDialog;
    private DatePickerDialog backupDatePicker;
    private LocalDate backupStart;
    private LocalLibrary.BackupRange backupRangeToExport;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        FileOperations retained = (FileOperations) getLastNonConfigurationInstance();
        files = retained == null ? new FileOperations() : retained;
        if (state != null) {
            replayToExport = state.getString("replayToExport");
            reflectionSearch = state.getString("reflectionSearch", "");
            String rangeStart = state.getString("backupRangeStart");
            String rangeEnd = state.getString("backupRangeEnd");
            if (rangeStart != null && rangeEnd != null) {
                backupRangeToExport = new LocalLibrary.BackupRange(LocalDate.parse(rangeStart), LocalDate.parse(rangeEnd));
            }
        }
        scroll = new ScrollView(this);
        scroll.setClipToPadding(false);
        body = new LinearLayout(this);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(20), dp(20), dp(20), dp(20));
        scroll.addView(body);
        setContentView(EdgeInsets.libraryContent(scroll));
        if (Build.VERSION.SDK_INT >= 35) {
            getWindow().setNavigationBarContrastEnforced(false);
        }
        if (state != null) {
            String restoredReplay = state.getString("openedReplay");
            String restoredDay = state.getString("reviewDay");
            if (restoredReplay != null) {
                openedReplay = restoredReplay;
                recallDraft = state.getString("recallDraft", "");
                restoreReplay(restoredReplay, state.getBoolean("recalling"), state.getBoolean("answerRevealed"),
                        state.getInt("reviewedVisit", -1));
                if (visitResponse != null) visitResponse.setText(state.getString("visitResponse", ""));
            } else if (restoredDay != null) {
                showSavedReview(restoredDay, state.getString("reviewSource"));
            } else {
                Bundle reflection = state.getBundle("reflection");
                if (reflection != null) {
                    String revision = reflection.getString("revision");
                    LocalLibrary.Reflection baseline = revision == null ? null : new LocalLibrary.Reflection(
                            reflection.getString("savedPrompt", ""), reflection.getString("savedText", ""), revision);
                    renderReflection(reflection.getString("day"), reflection.getString("prompt", ""), baseline,
                            reflection.getString("draft", ""));
                }
            }
            if (readingReplay) scroll.post(() -> {
                if (readingReplay && recalling == state.getBoolean("recalling")) {
                    scroll.scrollTo(0, state.getInt("reviewScroll"));
                }
            });
            String sharedReplay = state.getString("pendingReplayShare");
            if (sharedReplay != null) confirmSharedReplay(Uri.parse(sharedReplay));
            String selectingDate = state.getString("backupPickerDate");
            if (selectingDate != null) {
                String selectedStart = state.getString("backupPickerStart");
                backupStart = selectedStart == null ? null : LocalDate.parse(selectedStart);
                showBackupDatePicker(LocalDate.parse(selectingDate));
            }
        } else {
            acceptReplayShare(getIntent());
        }
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        acceptReplayShare(intent);
    }

    private void acceptReplayShare(Intent intent) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) return;
        if (pendingReplayShare != null) {
            notice("Finish reviewing the shared file first.");
            return;
        }
        String type = intent.getType();
        if (!"application/json".equals(type) && !"video/mp4".equals(type)
                && !"video/*".equals(type) && !"*/*".equals(type)) return;
        try {
            Parcelable stream = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            ClipData clip = intent.getClipData();
            Uri uri = stream instanceof Uri ? (Uri) stream
                    : clip != null && clip.getItemCount() == 1 ? clip.getItemAt(0).getUri() : null;
            if (uri != null && ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
                confirmSharedReplay(uri);
                return;
            }
        } catch (RuntimeException error) {
            // An external intent may contain malformed extras.
        }
        notice("Could not open the shared file. Choose a Second Brain replay JSON or MP4.");
    }

    private void confirmSharedReplay(Uri uri) {
        pendingReplayShare = uri;
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setTitle("Import shared replay?")
                .setMessage("Save a local copy of this Daily Replay in your library.")
                .setNegativeButton("Cancel", (ignored, which) -> pendingReplayShare = null)
                .setPositiveButton("Import", (ignored, which) -> {
                    pendingReplayShare = null;
                    importSelectedReplay(uri);
                })
                .create();
        dialog.setOnCancelListener(ignored -> pendingReplayShare = null);
        dialog.setOnDismissListener(ignored -> {
            if (replayShareDialog == dialog) replayShareDialog = null;
        });
        replayShareDialog = dialog;
        dialog.show();
    }

    private void importSelectedReplay(Uri uri) {
        Context context = getApplicationContext();
        files.submit(() -> importReplay(context, uri));
    }

    @Override protected void onResume() {
        super.onResume();
        refreshVisibleLibrary();
        files.attach(this);
    }

    @Override protected void onPause() {
        rememberRecallDraft();
        files.detach(this);
        super.onPause();
    }

    private void refreshVisibleLibrary() {
        if (!readingReplay) {
            int position = scroll.getScrollY();
            showLibrary();
            if (position > 0) scroll.post(() -> { if (!readingReplay) scroll.scrollTo(0, position); });
        }
    }

    private void addLink() {
        EditText edit = new EditText(this);
        edit.setSingleLine();
        edit.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_VARIATION_URI);
        edit.setHint("https://");
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Save a link").setView(edit)
                .setNegativeButton("Cancel", null).setPositiveButton("Save", null).create();
        dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            String url = ReplayFile.webUrl(edit.getText().toString().trim());
            if (url == null) {
                edit.setError("Enter an HTTP or HTTPS link.");
                return;
            }
            try (LocalLibrary library = new LocalLibrary(this)) {
                library.saveLink(url, "");
            } catch (RuntimeException error) {
                edit.setError("Could not save this link. Try again.");
                return;
            }
            dialog.dismiss();
            showLibrary();
        }));
        dialog.show();
    }

    private void pickImport(int request) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        // Some document providers report JSON backups as a generic file type.
        intent.setType("*/*");
        try { startActivityForResult(intent, request); }
        catch (ActivityNotFoundException error) { notice("A file picker is unavailable."); }
    }

    private void createExport(int request, String filename, String mime) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        try { startActivityForResult(intent, request); }
        catch (ActivityNotFoundException error) { notice("A file picker is unavailable."); }
    }

    private void showBackupDatePicker(LocalDate initial) {
        LocalDate start = backupStart;
        DatePickerDialog picker = new DatePickerDialog(this, (view, year, month, day) -> {
            LocalDate chosen = LocalDate.of(year, month + 1, day);
            if (start == null) {
                backupStart = chosen;
                LocalDate today = LocalDate.now();
                showBackupDatePicker(chosen.isAfter(today) ? chosen : today);
            } else {
                backupRangeToExport = new LocalLibrary.BackupRange(start, chosen);
                createExport(EXPORT_BACKUP_RANGE, "second-brain-library-backup-" + start + "-to-" + chosen + ".json",
                        "application/json");
            }
        }, initial.getYear(), initial.getMonthValue() - 1, initial.getDayOfMonth());
        picker.setTitle(start == null ? "From date" : "Through date");
        if (start != null) {
            picker.getDatePicker().setMinDate(start.atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli());
        }
        backupDatePicker = picker;
        picker.setOnDismissListener(dialog -> {
            if (backupDatePicker == picker) backupDatePicker = null;
        });
        picker.show();
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PLAY_REPLAY) {
            if (result == RESULT_OK && openedReplay != null) restoreReplay(openedReplay, true, false);
            return;
        }
        boolean usesReplay = request == EXPORT_REPLAY || request == ATTACH_VIDEO || request == EXPORT_VIDEO || request == EXPORT_PHONE_REPLAY;
        String replayId = usesReplay ? replayToExport : null;
        if (usesReplay) replayToExport = null;
        LocalLibrary.BackupRange range = request == EXPORT_BACKUP_RANGE ? backupRangeToExport : null;
        if (request == EXPORT_BACKUP_RANGE) backupRangeToExport = null;
        if (result != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        Context context = getApplicationContext();
        if (request == EXPORT_LINKS || request == EXPORT_BACKUP || range != null
                || (replayId != null && usesReplay && request != ATTACH_VIDEO)) {
            files.submit(() -> exportTo(context, uri, replayId, request, range));
        } else if (request == ATTACH_VIDEO && replayId != null) {
            files.submit(() -> attachVideo(context, uri, replayId));
        } else if (request == IMPORT_BACKUP) {
            files.submit(() -> restoreBackup(context, uri));
        } else if (request == PICK_REPLAY) {
            importSelectedReplay(uri);
        }
    }

    private static Consumer<MainActivity> importReplay(Context context, Uri uri) {
        try (InputStream source = context.getContentResolver().openInputStream(uri)) {
            if (source == null) throw new IOException("Could not open replay");
            BufferedInputStream input = new BufferedInputStream(source);
            byte[] header = new byte[8];
            input.mark(header.length);
            new DataInputStream(input).readFully(header);
            input.reset();
            boolean phoneVideo = ReplayVideo.isMp4(header);
            if (phoneVideo) {
                ReplayVideo.importPhoneReplay(context, input);
            } else {
                try (LocalLibrary library = new LocalLibrary(context)) {
                    library.saveReplay(ReplayFile.read(input));
                }
            }
            return fileChanged(phoneVideo ? "Replay and video saved on this device." : "Replay saved on this device.");
        } catch (ReplayVideo.VideoNotSaved error) {
            return fileChanged(error.getMessage());
        } catch (Exception error) {
            return screen -> screen.notice("Could not import the file. Choose a Second Brain replay JSON or MP4.");
        }
    }

    private static Consumer<MainActivity> restoreBackup(Context context, Uri uri) {
        try (InputStream input = context.getContentResolver().openInputStream(uri);
             LocalLibrary library = new LocalLibrary(context)) {
            LocalLibrary.BackupImport restored = library.importLibraryBackup(input);
            return fileChanged(restored.links == 0 && restored.reflections == 0 ? "No new links or reflections to restore."
                    : "Restored " + restored.links + (restored.links == 1 ? " link and " : " links and ")
                    + restored.reflections + (restored.reflections == 1 ? " reflection." : " reflections."));
        } catch (Exception error) {
            return screen -> screen.notice("Choose a valid Second Brain library backup up to 16 MB.");
        }
    }

    private static Consumer<MainActivity> attachVideo(Context context, Uri uri, String id) {
        try {
            ReplayVideo.importMovie(context, uri, id);
            return screen -> {
                if (id.equals(screen.openedReplay)) screen.restoreReplay(id, screen.recalling, screen.answerRevealed);
                screen.notice("Video saved on this device.");
            };
        } catch (ReplayVideo.LessonMismatch error) {
            return screen -> new AlertDialog.Builder(screen)
                    .setTitle("Video belongs to another replay")
                    .setMessage(error.getMessage())
                    .setPositiveButton("OK", null)
                    .show();
        } catch (Exception error) {
            return screen -> screen.notice("Could not import the video. Choose the Daily Replay MP4, up to 64 MB.");
        }
    }

    private static Consumer<MainActivity> exportTo(Context context, Uri uri, String replayId, int request,
                                                  LocalLibrary.BackupRange range) {
        try (LocalLibrary library = new LocalLibrary(context)) {
            if (request == EXPORT_PHONE_REPLAY || request == EXPORT_VIDEO) {
                String replay = request == EXPORT_PHONE_REPLAY ? library.exportReplay(replayId) : null;
                ReplayVideo.exportVideo(ReplayVideo.file(context, replayId), replay, () -> openExport(context, uri));
                return screen -> screen.notice(request == EXPORT_PHONE_REPLAY ? "Phone replay saved." : "Video saved.");
            }
            String json;
            if (request == EXPORT_LINKS) json = library.exportLinks();
            else if (request == EXPORT_BACKUP || range != null) json = library.exportLibraryBackup(range);
            else json = library.exportReplay(replayId);
            byte[] data = json.getBytes(StandardCharsets.UTF_8);
            if (range != null && data.length > LocalLibrary.LINK_BACKUP_LIMIT) {
                return screen -> screen.notice("This backup exceeds 16 MB. Choose a shorter date range.");
            }
            try (OutputStream output = openExport(context, uri)) {
                output.write(data);
            }
            return screen -> screen.notice(request == EXPORT_REPLAY ? "Replay saved." : "Backup saved.");
        } catch (Exception error) {
            switch (request) {
                case EXPORT_PHONE_REPLAY:
                    return screen -> screen.notice("Could not save the phone replay. Check that it is still available and fits within 64 MB.");
                case EXPORT_VIDEO:
                    return screen -> screen.notice("Could not save the video.");
                case EXPORT_REPLAY:
                    return screen -> screen.notice("Could not save the replay.");
                default:
                    return screen -> screen.notice("Could not save the backup.");
            }
        }
    }

    private static OutputStream openExport(Context context, Uri uri) throws IOException {
        OutputStream output = context.getContentResolver().openOutputStream(uri, "wt");
        if (output == null) throw new IOException("Could not open the destination");
        return output;
    }

    private static Consumer<MainActivity> fileChanged(String message) {
        return screen -> {
            screen.refreshVisibleLibrary();
            screen.notice(message);
        };
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        if (pendingReplayShare != null) state.putString("pendingReplayShare", pendingReplayShare.toString());
        state.putString("replayToExport", replayToExport);
        if (backupRangeToExport != null) {
            state.putString("backupRangeStart", backupRangeToExport.start.toString());
            state.putString("backupRangeEnd", backupRangeToExport.end.toString());
        }
        if (backupDatePicker != null) {
            android.widget.DatePicker picker = backupDatePicker.getDatePicker();
            state.putString("backupPickerDate", LocalDate.of(picker.getYear(), picker.getMonth() + 1,
                    picker.getDayOfMonth()).toString());
            if (backupStart != null) state.putString("backupPickerStart", backupStart.toString());
        }
        state.putString("openedReplay", openedReplay);
        state.putInt("reviewedVisit", reviewedVisit);
        state.putBoolean("recalling", recalling);
        state.putBoolean("answerRevealed", answerRevealed);
        if (openedReplay != null) state.putString("recallDraft", readRecallDraft());
        if (openedReplay != null && visitResponse != null) state.putString("visitResponse", visitResponse.getText().toString());
        state.putString("reviewDay", reviewDay);
        state.putString("reviewSource", reviewSource);
        state.putString("reflectionSearch", reflectionSearch);
        if (reflectionAnswer != null) {
            Bundle reflection = new Bundle();
            reflection.putString("day", reflectionDay);
            reflection.putString("prompt", reflectionPrompt);
            reflection.putString("draft", reflectionAnswer.getText().toString());
            if (reflectionBaseline != null) {
                reflection.putString("savedPrompt", reflectionBaseline.prompt);
                reflection.putString("savedText", reflectionBaseline.text);
                reflection.putString("revision", reflectionBaseline.revision);
            }
            state.putBundle("reflection", reflection);
        }
        state.putInt("reviewScroll", scroll.getScrollY());
        super.onSaveInstanceState(state);
    }

    private void showLibrary() {
        setReadingReplay(false);
        reviewDay = null;
        reviewSource = null;
        body.removeAllViews();
        heading("Second Brain");
        scroll.scrollTo(0, 0);
        try (LocalLibrary library = new LocalLibrary(this)) {
            LocalDate today = LocalDate.now();
            boolean hasYesterday = showRecentReview(library, today.minusDays(1).toString(), "Review yesterday", true);
            showRecentReview(library, today.toString(), "Review today", !hasYesterday);
        } catch (JSONException | RuntimeException error) {
            notice("Could not open a recent review.");
        }
        text("Save links from your browser’s Share menu to review them here.");
        button("Save a link", this::addLink);
        button("Import replay", () -> pickImport(PICK_REPLAY));
        button("Try the five-minute sample", this::showSample);
        button("Privacy policy", this::showPrivacyPolicy);
        try (LocalLibrary library = new LocalLibrary(this); Cursor replays = library.replays()) {
            try (Cursor days = library.savedDays()) {
                if (days.getCount() > 0) heading("Review a day");
                while (days.moveToNext()) {
                    String day = days.getString(0);
                    int count = days.getInt(1);
                    button(day + " · " + count + (count == 1 ? " saved link" : " saved links"),
                            () -> showSavedReview(day, null));
                }
            }
            showReflectionSearch(library);
            showImportedReplays(replays);
            button("Restore library backup", () -> pickImport(IMPORT_BACKUP));
            button("Export library backup", () -> createExport(EXPORT_BACKUP, "second-brain-library-backup.json", "application/json"));
            button("Export a date range", () -> {
                backupStart = null;
                showBackupDatePicker(LocalDate.now().minusDays(29));
            });
            heading("Saved links");
            try (Cursor links = library.links()) {
                if (links.getCount() == 0) text("No links saved.");
                else button("Export saved links", () -> createExport(EXPORT_LINKS, "second-brain-links.json", "application/json"));
                while (links.moveToNext()) {
                    String url = links.getString(0);
                    String title = links.getString(1);
                    String day = links.getString(2);
                    Button entry = button((title.isEmpty() ? url : title) + " · " + day, () -> {
                        if (ReplayFile.webUrl(url) == null) showSavedReview(day, url);
                        else openLink(url);
                    });
                    entry.setOnLongClickListener(view -> {
                        confirmDeletion("Remove this saved link?", () -> {
                            try (LocalLibrary db = new LocalLibrary(this)) { db.removeLink(url, day); }
                        });
                        return true;
                    });
                    entry.setAccessibilityDelegate(new View.AccessibilityDelegate() {
                        @Override public void onInitializeAccessibilityNodeInfo(View host, AccessibilityNodeInfo info) {
                            super.onInitializeAccessibilityNodeInfo(host, info);
                            AccessibilityNodeInfo.AccessibilityAction action = AccessibilityNodeInfo.AccessibilityAction.ACTION_LONG_CLICK;
                            info.removeAction(action);
                            info.addAction(new AccessibilityNodeInfo.AccessibilityAction(action.getId(), "Remove saved link"));
                        }
                    });
                }
            }
        } catch (JSONException | RuntimeException error) {
            notice("Could not read the local library.");
        }
        namePane("Second Brain library");
    }

    private void showImportedReplays(Cursor rows) throws JSONException {
        heading("Imported replays");
        if (rows.getCount() == 0) text("No replays imported.");
        Map<String, ReplayFile> replays = new LinkedHashMap<>();
        Map<String, Integer> totals = new HashMap<>();
        boolean unreadable = false;
        while (rows.moveToNext()) {
            try {
                ReplayFile replay = new ReplayFile(new JSONObject(rows.getString(2)));
                totals.merge(importedReplayTitle(replay), 1, Integer::sum);
                replays.put(rows.getString(0), replay);
            } catch (JSONException error) {
                unreadable = true;
            }
        }
        if (unreadable) notice("Could not read some imported replays.");
        Map<String, Integer> remaining = new HashMap<>(totals);
        for (Map.Entry<String, ReplayFile> entry : replays.entrySet()) {
            ReplayFile replay = entry.getValue();
            String label = importedReplayTitle(replay);
            int total = totals.get(label);
            if (total > 1) {
                int copy = remaining.get(label);
                remaining.put(label, copy - 1);
                String detail = replay.lesson == null ? ReplayFile.captureLabel(replay.reviewSource)
                        : replay.lesson.getString("question");
                label += "\nCopy " + copy + " of " + total + " · " + detail;
            }
            button(label, () -> showReplay(entry.getKey(), replay));
        }
    }

    private static String importedReplayTitle(ReplayFile replay) throws JSONException {
        String title = replay.lesson == null ? "Source review" : replay.lesson.getString("topic");
        return replay.date + " · " + title;
    }

    private static final Pattern SEARCH_MARKS = Pattern.compile("\\p{M}+");
    private static final Pattern SEARCH_SPACES = Pattern.compile("[\\p{Z}\\s]+");

    private static final class ReflectionSearchEntry {
        final String day;
        final String prompt;
        final String searchable;

        ReflectionSearchEntry(String day, String prompt, String text) {
            this.day = day;
            this.prompt = prompt;
            searchable = searchText(day + "\n" + prompt + "\n" + text);
        }
    }

    private static String searchText(String value) {
        return SEARCH_MARKS.matcher(Normalizer.normalize(value, Normalizer.Form.NFKD)).replaceAll("")
                .toLowerCase(Locale.ROOT);
    }

    private void showReflectionSearch(LocalLibrary library) {
        List<ReflectionSearchEntry> entries = new ArrayList<>();
        try (Cursor rows = library.reflectionsForSearch()) {
            while (rows.moveToNext()) entries.add(new ReflectionSearchEntry(rows.getString(0), rows.getString(1), rows.getString(2)));
        }
        if (entries.isEmpty()) return;
        heading("Saved reflections");
        EditText search = new EditText(this);
        search.setHint("Search saved reflections");
        search.setContentDescription("Search saved reflections");
        search.setSingleLine(true);
        search.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        search.setFilters(new InputFilter[]{new InputFilter.LengthFilter(200)});
        search.setText(reflectionSearch);
        body.addView(search);
        TextView status = text("");
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        LinearLayout results = new LinearLayout(this);
        results.setOrientation(LinearLayout.VERTICAL);
        body.addView(results);
        showReflectionResults(entries, results, status);
        search.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence value, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence value, int start, int before, int count) {
                reflectionSearch = value.toString();
                showReflectionResults(entries, results, status);
            }
            @Override public void afterTextChanged(Editable value) {}
        });
    }

    private void showReflectionResults(List<ReflectionSearchEntry> entries, LinearLayout results, TextView status) {
        String query = SEARCH_SPACES.matcher(searchText(reflectionSearch)).replaceAll(" ").trim();
        boolean searching = !query.isEmpty();
        String[] terms = query.split(" ");
        results.removeAllViews();
        int matches = 0;
        for (ReflectionSearchEntry entry : entries) {
            if (!matchesReflection(entry, terms)) continue;
            matches++;
            button(results, entry.day, () -> showReflection(entry.day, ""));
            if (searching && !entry.prompt.isEmpty()) {
                TextView question = text(results, entry.prompt);
                question.setMaxLines(2);
                question.setEllipsize(TextUtils.TruncateAt.END);
            }
        }
        status.setVisibility(searching ? View.VISIBLE : View.GONE);
        status.setText(matches == 0 ? "No matching reflections."
                : matches + (matches == 1 ? " reflection found." : " reflections found."));
    }

    private static boolean matchesReflection(ReflectionSearchEntry entry, String[] terms) {
        for (String term : terms) {
            if (!entry.searchable.contains(term)) return false;
        }
        return true;
    }

    private boolean showRecentReview(LocalLibrary library, String day, String label, boolean startsSection) throws JSONException {
        try (Cursor rows = library.replaysForDay(day)) {
            if (rows.moveToFirst()) {
                String id = rows.getString(0);
                ReplayFile replay = new ReplayFile(new JSONObject(rows.getString(1)));
                String detail = replay.lesson == null ? ReplayFile.captureLabel(replay.reviewSource) : replay.lesson.getString("topic");
                addRecentReview(startsSection, label, detail, () -> showReplay(id, replay));
                return true;
            }
        }
        try (Cursor rows = library.linksForDay(day)) {
            if (rows.moveToFirst()) {
                String title = rows.getString(1);
                addRecentReview(startsSection, label, title.isEmpty() ? rows.getString(0) : title,
                        () -> showSavedReview(day, null));
                return true;
            }
        }
        if (library.reflection(day) == null) return false;
        addRecentReview(startsSection, label, "Saved reflection", () -> showReflection(day, ""));
        return true;
    }

    private void addRecentReview(boolean startsSection, String label, String detail, Runnable open) {
        if (startsSection) heading("Daily Replay");
        button(label, open);
        text(detail);
    }

    private void showSavedReview(String day, String selection) {
        try (LocalLibrary library = new LocalLibrary(this); Cursor links = library.linksForDay(day)) {
            if (!links.moveToFirst()) {
                showLibrary();
                return;
            }
            setReadingReplay(true);
            openedReplay = null;
            body.removeAllViews();
            button("Back to library", this::showLibrary);
            text(day);
            heading("Revisit one thing");
            int count = links.getCount();
            text(count == 1 ? "1 saved link" : count + " saved links");

            String focusUrl = links.getString(0);
            String focusTitle = links.getString(1);
            String passage = links.getString(2);
            if (selection != null) {
                do {
                    if (selection.equals(links.getString(0))) {
                        focusUrl = selection;
                        focusTitle = links.getString(1);
                        passage = links.getString(2);
                        break;
                    }
                } while (links.moveToNext());
            }
            String source = focusUrl;
            reviewDay = day;
            reviewSource = source;
            scroll.scrollTo(0, 0);
            heading(focusTitle.isEmpty() ? source : focusTitle);
            if (count > 1) addSourcePicker(day, source, links);
            heading("Recall");
            text("In one sentence, say why you saved this source.");
            heading("Check and apply");
            boolean canOpenSource = ReplayFile.webUrl(source) != null;
            if (passage != null) {
                text("Reveal your saved passage and find one detail that supports or changes what you remembered. Where could you use it this week?");
            } else if (canOpenSource) {
                text("Open the source and find one detail that supports or changes what you remembered. Where could you use it this week?");
            } else {
                text("Recall one detail you want to remember. Where could you use it this week?");
            }
            showSavedPassage(day, source, passage, null, () -> showSavedReview(day, source));
            if (canOpenSource) button("Open source", () -> openLink(source));
            String selectedLabel = focusTitle.isEmpty() ? source : focusTitle;
            button("Your reflection", () -> showReflection(day,
                    "What will you remember or try after revisiting “" + selectedLabel + "”?"));

            namePane("Saved-link review");
        } catch (RuntimeException error) {
            notice("Could not read saved links for this day.");
        }
    }

    private void addSourcePicker(String day, String source, Cursor links) {
        String[] urls = new String[links.getCount()];
        String[] titles = new String[urls.length];
        int checkedItem = 0;
        links.moveToPosition(-1);
        while (links.moveToNext()) {
            int position = links.getPosition();
            urls[position] = links.getString(0);
            String title = links.getString(1);
            titles[position] = title.isEmpty() ? urls[position] : title;
            if (urls[position].equals(source)) checkedItem = position;
        }
        int current = checkedItem;
        button("Choose a source", () -> new AlertDialog.Builder(this)
                .setTitle("Choose a source")
                .setSingleChoiceItems(titles, current, (dialog, position) -> {
                    dialog.dismiss();
                    if (position != current) showSavedReview(day, urls[position]);
                })
                .setNegativeButton("Cancel", null)
                .show());
    }

    private void showSavedPassage(String day, String url, String passage, String replayTitle, Runnable reopen) {
        if (passage != null) {
            Button reveal = new Button(this);
            reveal.setAllCaps(false);
            reveal.setText("Show saved passage");
            body.addView(reveal);
            TextView excerpt = text(passage);
            reveal.setOnClickListener(view -> {
                boolean opening = excerpt.getVisibility() != View.VISIBLE;
                excerpt.setVisibility(opening ? View.VISIBLE : View.GONE);
                reveal.setText(opening ? "Hide saved passage" : "Show saved passage");
            });
            excerpt.setVisibility(View.GONE);
            excerpt.setTextIsSelectable(true);
            excerpt.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        }
        button(passage == null ? "Add saved passage" : "Edit saved passage", () -> editPassage(day, url, passage, replayTitle, reopen));
    }

    private void editPassage(String day, String url, String passage, String replayTitle, Runnable reopen) {
        EditText field = new EditText(this);
        field.setContentDescription("Saved passage");
        field.setHint("Paste text from this source");
        field.setMinLines(3);
        field.setMaxLines(8);
        field.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(LocalLibrary.PASSAGE_LIMIT)});
        field.setText(passage);
        AlertDialog.Builder builder = new AlertDialog.Builder(this).setTitle("Saved passage")
                .setView(field).setNegativeButton("Cancel", null).setPositiveButton("Save passage", null);
        if (passage != null) builder.setNeutralButton("Remove passage", null);
        AlertDialog dialog = builder.create();
        dialog.setOnShowListener(ignored -> {
            dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
                String draft = field.getText().toString().trim();
                if (draft.isEmpty()) field.setError("Enter a passage.");
                else if (savePassage(day, url, draft, passage, replayTitle)) {
                    finishPassageEdit(dialog, field, reopen, "Passage saved.");
                }
            });
            if (passage != null) dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener(view -> {
                if (savePassage(day, url, null, passage, replayTitle)) {
                    finishPassageEdit(dialog, field, reopen, "Passage removed.");
                }
            });
        });
        dialog.show();
    }

    private void finishPassageEdit(AlertDialog dialog, EditText field, Runnable reopen, String message) {
        InputMethodManager keyboard = getSystemService(InputMethodManager.class);
        if (keyboard != null) keyboard.hideSoftInputFromWindow(field.getWindowToken(), 0);
        dialog.dismiss();
        reopen.run();
        notice(message);
    }

    private boolean savePassage(String day, String url, String text, String expected, String replayTitle) {
        try (LocalLibrary library = new LocalLibrary(this)) {
            if (replayTitle == null) library.writePassage(day, url, text, expected);
            else library.writeReplayPassage(day, url, replayTitle, text, expected);
        } catch (IllegalStateException error) {
            notice("The source or passage changed. Reopen the source.");
            return false;
        } catch (RuntimeException error) {
            notice("Could not update the passage.");
            return false;
        }
        return true;
    }

    private void showReflection(String day, String prompt) {
        LocalLibrary.Reflection saved;
        try (LocalLibrary library = new LocalLibrary(this)) {
            saved = library.reflection(day);
        } catch (RuntimeException error) {
            notice("Could not read the reflection.");
            return;
        }
        renderReflection(day, prompt, saved, saved == null ? "" : saved.text);
    }

    private void renderReflection(String day, String prompt, LocalLibrary.Reflection saved, String draftText) {
        setReadingReplay(true);
        openedReplay = null;
        reviewDay = null;
        reviewSource = null;
        body.removeAllViews();
        scroll.scrollTo(0, 0);
        button("Back to library", this::showLibrary);
        heading("Your reflection");
        text(day);
        String question = saved == null ? prompt : saved.prompt;
        if (!question.isEmpty()) text(question);

        EditText answer = new EditText(this);
        answer.setHint("What will you remember or try?");
        answer.setContentDescription("Your reflection");
        answer.setGravity(android.view.Gravity.TOP);
        answer.setMinLines(4);
        answer.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
        answer.setFilters(new InputFilter[]{new InputFilter.LengthFilter(LocalLibrary.REFLECTION_LIMIT)});
        answer.setText(draftText);
        reflectionDay = day;
        reflectionPrompt = prompt;
        reflectionBaseline = saved;
        reflectionAnswer = answer;
        body.addView(answer);
        TextView status = text("Reflections stay on this phone.");
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        button("Save reflection", () -> {
            String draft = answer.getText().toString().trim();
            if (draft.isEmpty()) {
                answer.setError("Enter a reflection.");
                return;
            }
            try (LocalLibrary library = new LocalLibrary(this)) {
                library.writeReflection(day, prompt, draft, saved == null ? null : saved.revision);
            } catch (RuntimeException error) {
                status.setText(error instanceof IllegalStateException ? error.getMessage() : "Could not save the reflection.");
                return;
            }
            showReflection(day, prompt);
            notice("Reflection saved.");
        });
        if (saved != null) {
            button("Share saved reflection", () -> {
                String shared = "Daily Replay · " + day + "\n\n"
                        + (question.isEmpty() ? "" : question + "\n\n") + saved.text;
                Intent share = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, shared);
                startActivity(Intent.createChooser(share, "Share reflection"));
            });
            button("Remove reflection", () -> confirmDeletion("Remove this reflection?", () -> {
                try (LocalLibrary library = new LocalLibrary(this)) {
                    library.writeReflection(day, prompt, null, saved.revision);
                }
            }));
        }
        namePane("Your reflection");
    }

    private void showPrivacyPolicy() {
        WebView document = new WebView(this);
        document.getSettings().setAllowFileAccess(false);
        document.getSettings().setAllowContentAccess(false);
        document.getSettings().setBlockNetworkLoads(true);
        document.setWebViewClient(new WebViewClient() {
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                if (request.isForMainFrame() && request.hasGesture()) {
                    openLink(request.getUrl().toString());
                }
                return true;
            }
        });
        AlertDialog dialog = new AlertDialog.Builder(this).setTitle("Privacy policy").setView(document)
                .setPositiveButton("Done", null).create();
        dialog.setOnDismissListener(ignored -> document.destroy());
        document.loadUrl("file:///android_asset/privacy.html");
        dialog.show();
    }

    private void showSample() {
        restoreReplay(SAMPLE_REPLAY, false, false);
    }

    private void restoreReplay(String id, boolean startRecall, boolean revealAnswer) {
        restoreReplay(id, startRecall, revealAnswer, -1);
    }

    private void restoreReplay(String id, boolean startRecall, boolean revealAnswer, int visit) {
        boolean sample = SAMPLE_REPLAY.equals(id);
        try {
            if (sample) {
                try (InputStream input = getAssets().open("sample-replay.json")) {
                    showReplay(null, ReplayFile.read(input), startRecall, revealAnswer, visit);
                }
            } else {
                try (LocalLibrary library = new LocalLibrary(this)) {
                    showReplay(id, new ReplayFile(new JSONObject(library.exportReplay(id))), startRecall, revealAnswer, visit);
                }
            }
        } catch (IOException | JSONException | RuntimeException error) {
            showLibrary();
            notice(sample ? "Could not open the sample replay." : "Could not open this replay.");
        }
    }

    private void showReplay(String id, ReplayFile replay) {
        showReplay(id, replay, false, false);
    }

    private void playReplay(String id) {
        startActivityForResult(new Intent(this, ReplayPlayerActivity.class)
                .putExtra(ReplayPlayerActivity.PLAY_SAMPLE, id == null)
                .putExtra("replayId", id), PLAY_REPLAY);
    }

    private void showReplay(String id, ReplayFile replay, boolean startRecall, boolean revealAnswer) {
        showReplay(id, replay, startRecall, revealAnswer, -1);
    }

    private void showReplaySourceReview(String id, ReplayFile replay, JSONObject capture, Runnable reopen) {
        String title = ReplayFile.captureLabel(capture);
        String source = ReplayFile.webUrl(capture.optString("url"));
        heading("Source review");
        heading(title);
        heading("Recall");
        text("In one sentence, say what you wanted to learn from this source.");
        if (id != null) {
            String prompt = "What did you learn from “" + title + "”?";
            EditText response = new EditText(this);
            response.setHint("Your takeaway");
            response.setContentDescription("Your takeaway");
            response.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            response.setFilters(new InputFilter[]{new InputFilter.LengthFilter(LocalLibrary.REFLECTION_LIMIT)});
            visitResponse = response;
            body.addView(response);
            TextView status = text("");
            status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
            button("Save takeaway to reflection", () -> {
                String draft = response.getText().toString().trim();
                if (draft.isEmpty()) response.setError("Write a takeaway first.");
                else status.setText(saveRecallResponse(replay.date, prompt, draft));
            });
        }
        heading("Check and apply");
        if (source != null) {
            button("Open source", () -> openLink(source));
            if (id != null) {
                try (LocalLibrary library = new LocalLibrary(this)) {
                    String passage = library.passageForLink(replay.date, source);
                    text(passage == null ? "Open the source and find one detail you can use."
                            : "Reveal your saved passage and find one detail you can use.");
                    showSavedPassage(replay.date, source, passage, title, reopen);
                } catch (RuntimeException error) {
                    text("Could not open the saved passage.");
                }
            }
        }
        text("Write the main idea in a sentence and give an example from your day.");
    }

    private void showReplay(String id, ReplayFile replay, boolean startRecall, boolean revealAnswer, int visit) {
        setReadingReplay(true);
        String replayKey = id == null ? SAMPLE_REPLAY : id;
        boolean sameReplay = replayKey.equals(openedReplay);
        String visitDraft = sameReplay && reviewedVisit == visit && visitResponse != null ? visitResponse.getText().toString() : "";
        visitResponse = null;
        if (!sameReplay || savedRecallDraft == null) {
            savedRecallDraft = id == null ? "" : loadRecallDraft(id);
        }
        recallDraft = sameReplay ? readRecallDraft() : savedRecallDraft;
        recallResponse = null;
        openedReplay = replayKey;
        JSONObject selectedVisit = replay.captures.optJSONObject(visit);
        reviewedVisit = selectedVisit == null ? -1 : visit;
        JSONObject lesson = replay.lesson;
        recalling = selectedVisit == null && startRecall;
        answerRevealed = revealAnswer && recalling && lesson != null;
        reviewDay = null;
        reviewSource = null;
        body.removeAllViews();
        scroll.scrollTo(0, 0);
        if (selectedVisit != null) {
            button("Back to replay", () -> showReplay(id, replay));
            text(id == null ? "Sample day · Fictional activity" : replay.date);
            showReplaySourceReview(id, replay, selectedVisit, () -> showReplay(id, replay, false, false, visit));
            if (visitResponse != null) visitResponse.setText(visitDraft);
            namePane("Source review");
            return;
        }
        button("Back to library", this::showLibrary);
        boolean sample = id == null;
        text(sample ? "Sample day · Fictional activity" : replay.date);
        if (sample) {
            button("Watch the five-minute sample", () -> playReplay(null));
            if (!recalling) button("Read the video transcript", this::showSampleTranscript);
        } else {
            File video = ReplayVideo.file(this, id);
            if (video.isFile()) {
                button("Watch replay video", () -> playReplay(id));
                if (!recalling) {
                    JSONArray transcript = ReplayVideo.readTranscript(video);
                    if (transcript != null) button("Read the video transcript", () -> showTranscript(transcript));
                }
            }
        }
        if (!recalling) {
            int count = replay.captures.length();
            button("Browse " + count + (count == 1 ? " captured item" : " captured items"),
                    () -> chooseReplayVisit(id, replay));
        }
        String sourceLabel = ReplayFile.captureLabel(replay.reviewSource);
        String prompt = lesson == null ? "What did you learn from “" + sourceLabel + "”?" : lesson.optString("question");
        if (lesson == null && !recalling) {
            showReplaySourceReview(id, replay, replay.reviewSource, () -> showReplay(id, replay));
            if (visitResponse != null) visitResponse.setText(visitDraft);
        } else if (!recalling) {
            heading(lesson.optString("topic"));
            text(lesson.optString("why"));
            String source = ReplayFile.webUrl(lesson.optString("sourceUrl"));
            if (source != null) button("Open lesson source", () -> openLink(source));
            heading("Understand it");
            text(lesson.optString("idea"));
            if (lesson.has("example")) {
                heading("Worked example");
                text(lesson.optString("example"));
            }
            heading("Try it");
            text(lesson.optString("exercise"));
            button("Start recall", () -> showReplay(id, replay, true, false));
        } else {
            heading("Check your understanding");
            text(prompt);
            EditText response = new EditText(this);
            response.setHint("Your answer (optional)");
            response.setContentDescription("Your answer (optional)");
            response.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE);
            response.setGravity(android.view.Gravity.TOP);
            response.setMinLines(3);
            response.setFilters(new InputFilter[]{new InputFilter.LengthFilter(LocalLibrary.REFLECTION_LIMIT)});
            response.setText(recallDraft);
            recallResponse = response;
            body.addView(response);
            if (!sample) text("Your draft stays on this phone.");
            if (lesson != null) showRecallEvidence(lesson.optString("answer"), false);
            else if (!sample) {
                String source = ReplayFile.webUrl(replay.reviewSource.optString("url"));
                if (source != null) {
                    try (LocalLibrary library = new LocalLibrary(this)) {
                        String passage = library.passageForLink(replay.date, source);
                        if (passage != null) showRecallEvidence(passage, true);
                    } catch (RuntimeException error) {
                        text("Could not open the saved passage.");
                    }
                }
            }
            if (!sample) {
                TextView status = text("");
                status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
                button("Save answer to reflection", () -> {
                    String draft = response.getText().toString().trim();
                    if (draft.isEmpty()) response.setError("Write an answer first.");
                    else status.setText(saveRecallResponse(replay.date, prompt, draft));
                });
            }
            button(lesson == null ? "Back to replay" : "Back to lesson", () -> showReplay(id, replay));
        }
        if (!sample) {
            button("Your reflection", () -> showReflection(replay.date, prompt));
        }
        namePane(recalling ? "Replay recall" : sample ? "Sample Daily Replay" : lesson == null ? "Source review" : "Daily Replay");
        if (sample) return;
        button("Export replay", () -> {
            replayToExport = id;
            createExport(EXPORT_REPLAY, replay.date + ".second-brain.json", "application/json");
        });
        boolean hasVideo = ReplayVideo.file(this, id).isFile();
        button(hasVideo ? "Replace video" : "Attach replay video", () -> {
            replayToExport = id;
            Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            picker.addCategory(Intent.CATEGORY_OPENABLE);
            picker.setType("video/mp4");
            try { startActivityForResult(picker, ATTACH_VIDEO); }
            catch (ActivityNotFoundException error) { notice("A file picker is unavailable."); }
        });
        if (hasVideo) {
            button("Export lesson and video", () -> {
                replayToExport = id;
                createExport(EXPORT_PHONE_REPLAY, replay.date + ".second-brain.mp4", "video/mp4");
            });
            button("Export video", () -> {
                replayToExport = id;
                createExport(EXPORT_VIDEO, replay.date + ".mp4", "video/mp4");
            });
            button("Remove video", () -> confirmDeletion("Remove this video?", () -> {
                try (LocalLibrary library = new LocalLibrary(this)) { library.removeVideo(id); }
            }, () -> {
                int position = scroll.getScrollY();
                showReplay(id, replay, recalling, answerRevealed);
                scroll.post(() -> { if (id.equals(openedReplay)) scroll.scrollTo(0, position); });
            }));
        }
        button("Remove replay", () -> confirmDeletion("Remove this replay?", () -> {
            try (LocalLibrary library = new LocalLibrary(this)) { library.removeReplay(id); }
        }));
    }

    private static final class ReplayVisitChoice {
        final int index;
        final String label;
        final String searchable;

        ReplayVisitChoice(int index, JSONObject capture) {
            this.index = index;
            String title = ReplayFile.captureLabel(capture);
            String domain = capture.optString("domain");
            label = domain.isEmpty() || domain.equals(title) ? title : title + "\n" + domain;
            searchable = searchText(label);
        }

        @Override public String toString() { return label; }
    }

    private void chooseReplayVisit(String id, ReplayFile replay) {
        List<ReplayVisitChoice> choices = new ArrayList<>(replay.captures.length());
        for (int index = 0; index < replay.captures.length(); index++) {
            JSONObject capture = replay.captures.optJSONObject(index);
            choices.add(new ReplayVisitChoice(index, capture));
        }

        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.VERTICAL);
        header.setPadding(dp(24), dp(12), dp(24), 0);
        header.setFocusableInTouchMode(true);
        TextView title = text(header, id == null ? "Example visits" : "Captured items");
        title.setTextSize(22);
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
        EditText search = new EditText(this);
        search.setId(android.R.id.input);
        search.setHint("Search titles and sites");
        search.setContentDescription("Search titles and sites");
        search.setSingleLine(true);
        search.setInputType(android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        search.setFilters(new InputFilter[]{new InputFilter.LengthFilter(200)});
        header.addView(search);
        TextView empty = text(header, "No matching captures.");
        empty.setVisibility(View.GONE);
        empty.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);

        ArrayAdapter<ReplayVisitChoice> adapter = new ArrayAdapter<>(this, android.R.layout.select_dialog_item,
                new ArrayList<>(choices));
        AlertDialog dialog = new AlertDialog.Builder(this)
                .setCustomTitle(header)
                .setAdapter(adapter, (picker, position) -> showReplay(id, replay, false, false, adapter.getItem(position).index))
                .setNegativeButton("Cancel", null)
                .create();
        search.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence value, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence value, int start, int before, int count) {
                String query = searchText(value.toString().trim());
                adapter.setNotifyOnChange(false);
                adapter.clear();
                for (ReplayVisitChoice choice : choices) {
                    if (choice.searchable.contains(query)) adapter.add(choice);
                }
                adapter.notifyDataSetChanged();
                empty.setVisibility(adapter.isEmpty() ? View.VISIBLE : View.GONE);
                dialog.getListView().setSelection(0);
            }
            @Override public void afterTextChanged(Editable value) {}
        });
        dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN
                | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        dialog.show();
        dialog.getWindow().clearFlags(WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM);
        header.requestFocus();
    }

    private void showRecallEvidence(String content, boolean passage) {
        String showLabel = passage ? "Show saved passage" : "Reveal answer";
        String hideLabel = passage ? "Hide saved passage" : "Hide answer";
        boolean initiallyVisible = !passage && answerRevealed;
        Button reveal = button(initiallyVisible ? hideLabel : showLabel, () -> {});
        TextView evidence = text(content);
        evidence.setVisibility(initiallyVisible ? View.VISIBLE : View.GONE);
        evidence.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        reveal.setOnClickListener(view -> {
            boolean visible = evidence.getVisibility() != View.VISIBLE;
            if (!passage) answerRevealed = visible;
            evidence.setVisibility(visible ? View.VISIBLE : View.GONE);
            reveal.setText(visible ? hideLabel : showLabel);
        });
    }

    private void confirmDeletion(String message, Runnable delete) {
        confirmDeletion(message, delete, this::showLibrary);
    }

    private void confirmDeletion(String message, Runnable delete, Runnable onRemoved) {
        new AlertDialog.Builder(this).setTitle(message).setNegativeButton("Cancel", null)
                .setPositiveButton("Remove", (dialog, which) -> {
                    try {
                        delete.run();
                        onRemoved.run();
                    } catch (RuntimeException error) {
                        notice("Could not remove the item.");
                    }
                }).show();
    }

    private void openLink(String address) {
        String url = ReplayFile.webUrl(address);
        if (url == null) return;
        try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); }
        catch (ActivityNotFoundException error) { notice("No browser is available."); }
    }

    private void showSampleTranscript() {
        try (InputStream source = getAssets().open("sample-storyboard.json")) {
            showTranscript(ReplayFile.readJson(source, 64 * 1024).getJSONArray("scenes"));
        } catch (IOException | JSONException error) {
            notice("The sample transcript is unavailable.");
        }
    }

    private void showTranscript(JSONArray scenes) {
        try {
            ScrollView transcript = new ScrollView(this);
            LinearLayout sections = new LinearLayout(this);
            sections.setOrientation(LinearLayout.VERTICAL);
            sections.setPadding(dp(24), dp(8), dp(24), dp(8));
            transcript.addView(sections);
            for (int index = 0; index < scenes.length(); index++) {
                JSONObject scene = scenes.getJSONObject(index);
                TextView title = text(sections, scene.getString("title"));
                title.setTextSize(20);
                if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
                JSONArray paragraphs = scene.getJSONArray("speech");
                for (int paragraph = 0; paragraph < paragraphs.length(); paragraph++) {
                    text(sections, paragraphs.getString(paragraph));
                }
            }
            new AlertDialog.Builder(this)
                    .setTitle("Video transcript")
                    .setView(transcript)
                    .setPositiveButton("Done", null)
                    .show();
        } catch (JSONException error) {
            notice("The video transcript is unavailable.");
        }
    }

    private TextView text(String content) {
        return text(body, content);
    }

    private TextView text(LinearLayout container, String content) {
        TextView view = new TextView(this);
        view.setText(content);
        view.setTextSize(16);
        view.setPadding(0, dp(6), 0, dp(10));
        container.addView(view);
        return view;
    }

    private void heading(String content) {
        TextView title = text(content);
        title.setTextSize(22);
        if (Build.VERSION.SDK_INT >= 28) title.setAccessibilityHeading(true);
    }

    private void namePane(String title) {
        if (Build.VERSION.SDK_INT >= 28) body.setAccessibilityPaneTitle(title);
    }

    private Button button(String label, Runnable action) {
        return button(body, label, action);
    }

    private Button button(LinearLayout container, String label, Runnable action) {
        Button view = new Button(this);
        view.setText(label);
        view.setAllCaps(false);
        view.setOnClickListener(ignored -> action.run());
        container.addView(view);
        return view;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void notice(String message) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show();
    }

    private void setReadingReplay(boolean reading) {
        rememberRecallDraft();
        reflectionAnswer = null;
        reflectionBaseline = null;
        if (!reading) {
            openedReplay = null;
            recallDraft = "";
            savedRecallDraft = null;
            recallResponse = null;
            visitResponse = null;
        }
        if (readingReplay == reading) return;
        readingReplay = reading;
        if (Build.VERSION.SDK_INT >= 33) {
            if (reading) {
                replayBackCallback = this::goBackFromReview;
                getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                        OnBackInvokedDispatcher.PRIORITY_DEFAULT, replayBackCallback);
            } else {
                getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(replayBackCallback);
                replayBackCallback = null;
            }
        }
    }

    private String readRecallDraft() {
        return recallResponse == null ? recallDraft : recallResponse.getText().toString();
    }

    private String loadRecallDraft(String id) {
        try (LocalLibrary library = new LocalLibrary(this)) {
            return library.recallDraft(id);
        } catch (RuntimeException error) {
            notice("Could not open the recall draft.");
            return "";
        }
    }

    private void rememberRecallDraft() {
        if (recallResponse == null || openedReplay == null || SAMPLE_REPLAY.equals(openedReplay)) return;
        String draft = readRecallDraft();
        if (draft.equals(savedRecallDraft)) return;
        try (LocalLibrary library = new LocalLibrary(this)) {
            library.writeRecallDraft(openedReplay, draft);
            savedRecallDraft = draft;
        } catch (RuntimeException error) {
            notice("Could not save the recall draft.");
        }
    }

    private String saveRecallResponse(String day, String prompt, String response) {
        try (LocalLibrary library = new LocalLibrary(this)) {
            LocalLibrary.Reflection saved = library.reflection(day);
            String addition = prompt + "\n\n" + response;
            if (saved != null && ((saved.prompt.equals(prompt) && saved.text.equals(response))
                    || ("\n\n" + saved.text + "\n\n").contains("\n\n" + addition + "\n\n"))) {
                return "This answer is already in your reflection.";
            }
            String combined = saved == null ? response : saved.text + "\n\n" + addition;
            if (combined.length() > LocalLibrary.REFLECTION_LIMIT) {
                return "Shorten your answer or reflection to keep both within 4,000 characters.";
            }
            library.writeReflection(day, prompt, combined, saved == null ? null : saved.revision);
            return "Answer saved to your reflection.";
        } catch (RuntimeException error) {
            return error instanceof IllegalStateException ? error.getMessage() : "Could not save the answer.";
        }
    }

    private void goBackFromReview() {
        if (openedReplay != null && (recalling || reviewedVisit >= 0)) restoreReplay(openedReplay, false, false);
        else showLibrary();
    }

    @Override public void onBackPressed() {
        if (readingReplay) goBackFromReview();
        else super.onBackPressed();
    }

    @Override public Object onRetainNonConfigurationInstance() {
        retainingFiles = true;
        return files;
    }

    @Override protected void onDestroy() {
        if (replayShareDialog != null) replayShareDialog.dismiss();
        if (backupDatePicker != null) backupDatePicker.dismiss();
        setReadingReplay(false);
        files.detach(this);
        if (!retainingFiles) files.close();
        super.onDestroy();
    }

    private static final class FileOperations {
        private final ExecutorService worker = Executors.newSingleThreadExecutor();
        private final Handler main = new Handler(Looper.getMainLooper());
        private final ArrayDeque<Consumer<MainActivity>> pending = new ArrayDeque<>();
        private MainActivity screen;
        private boolean closed;

        void submit(Supplier<Consumer<MainActivity>> work) {
            worker.execute(() -> {
                Consumer<MainActivity> result = work.get();
                main.post(() -> {
                    if (closed) return;
                    if (screen == null) pending.addLast(result);
                    else result.accept(screen);
                });
            });
        }

        void attach(MainActivity activity) {
            screen = activity;
            while (screen == activity && !pending.isEmpty()) pending.removeFirst().accept(activity);
        }

        void detach(MainActivity activity) {
            if (screen == activity) screen = null;
        }

        void close() {
            closed = true;
            pending.clear();
            worker.shutdown();
        }
    }
}
