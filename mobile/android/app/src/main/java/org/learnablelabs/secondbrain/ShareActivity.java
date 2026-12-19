package org.learnablelabs.secondbrain;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

public final class ShareActivity extends Activity {
    private AlertDialog confirmation;
    private EditText passage;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Intent intent = getIntent();
        if (!Intent.ACTION_SEND.equals(intent.getAction())) {
            finish();
            return;
        }
        String url = sharedLink(intent);
        if (url == null) {
            confirmation = new AlertDialog.Builder(this)
                    .setMessage("Share a web link to save it.")
                    .setPositiveButton("Done", (dialog, which) -> finish())
                    .setOnCancelListener(dialog -> finish())
                    .show();
            return;
        }
        String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if (title == null || title.trim().isEmpty()) title = intent.getStringExtra(Intent.EXTRA_TITLE);
        String safeTitle = title == null ? "" : title.trim();
        int end = Math.min(512, safeTitle.length());
        if (end < safeTitle.length() && Character.isHighSurrogate(safeTitle.charAt(end - 1))) end--;
        String label = safeTitle.substring(0, end);
        passage = new EditText(this);
        passage.setId(android.R.id.edit);
        passage.setHint("Paste a passage (optional)");
        passage.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        passage.setMinLines(2);
        passage.setMaxLines(5);
        if (state != null) passage.setText(state.getString("passageDraft", ""));

        TextView address = new TextView(this);
        address.setText(url);
        LinearLayout fields = new LinearLayout(this);
        fields.setOrientation(LinearLayout.VERTICAL);
        int padding = (int) (24 * getResources().getDisplayMetrics().density);
        fields.setPadding(padding, padding / 2, padding, 0);
        fields.addView(address);
        fields.addView(passage);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(fields);

        confirmation = new AlertDialog.Builder(this)
                .setTitle("Save this link?")
                .setView(scroll)
                .setNegativeButton("Cancel", (dialog, which) -> finish())
                .setPositiveButton("Save", null)
                .setOnCancelListener(dialog -> finish())
                .show();
        confirmation.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN
                | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        confirmation.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(view -> {
            try (LocalLibrary library = new LocalLibrary(this)) {
                library.saveLink(url, label, passage.getText().toString());
            } catch (LocalLibrary.SharedPassageConflict error) {
                passage.setError("This link already has a saved passage. Clear this field to save the link, or edit the passage in Second Brain.");
                return;
            } catch (IllegalArgumentException error) {
                passage.setError(error.getMessage());
                return;
            } catch (RuntimeException error) {
                passage.setError("Could not save this link. Try again.");
                return;
            }
            Toast.makeText(getApplicationContext(), "Link saved", Toast.LENGTH_SHORT).show();
            finish();
        });
    }

    private static String sharedLink(Intent intent) {
        ClipData clips = intent.getClipData();
        if (clips == null) return firstLink(intent.getCharSequenceExtra(Intent.EXTRA_TEXT));
        for (int index = 0; index < clips.getItemCount(); index++) {
            Uri uri = clips.getItemAt(index).getUri();
            if (uri != null) {
                String url = ReplayFile.webUrl(uri.toString());
                if (url != null) return url;
            }
        }
        String url = firstLink(intent.getCharSequenceExtra(Intent.EXTRA_TEXT));
        if (url != null) return url;
        for (int index = 0; index < clips.getItemCount(); index++) {
            url = firstLink(clips.getItemAt(index).getText());
            if (url != null) return url;
        }
        return null;
    }

    private static String firstLink(CharSequence text) {
        if (text == null || text.length() > 65536) return null;
        for (String part : text.toString().split("[\\p{Z}\\s]+")) {
            if (part.length() > 2) {
                int wrapper = "(<[{\"“".indexOf(part.charAt(0));
                if (wrapper >= 0 && part.charAt(part.length() - 1) == ")>]}\"”".charAt(wrapper)) {
                    part = part.substring(1, part.length() - 1);
                }
            }
            String url = ReplayFile.webUrl(part);
            if (url != null) return url;
        }
        return null;
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (passage != null) state.putString("passageDraft", passage.getText().toString());
    }

    @Override protected void onDestroy() {
        if (confirmation != null) confirmation.dismiss();
        super.onDestroy();
    }
}
