package org.learnablelabs.secondbrain;

import android.graphics.Color;
import android.graphics.Insets;
import android.os.Build;
import android.util.TypedValue;
import android.view.View;
import android.view.WindowInsets;
import android.widget.FrameLayout;

final class EdgeInsets {
    private EdgeInsets() {}

    static View libraryContent(View content) {
        if (Build.VERSION.SDK_INT < 35) {
            pad(content, true);
            return content;
        }
        FrameLayout root = new FrameLayout(content.getContext());
        root.setBackgroundColor(Color.BLACK);
        TypedValue background = new TypedValue();
        content.getContext().getTheme().resolveAttribute(android.R.attr.colorBackground, background, true);
        content.setBackgroundColor(background.data);
        root.addView(content);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets navigation = insets.getInsets(WindowInsets.Type.navigationBars());
            int types = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime();
            Insets contentInsets = Insets.subtract(insets.getInsets(types), navigation);
            view.setPadding(navigation.left, navigation.top, navigation.right, navigation.bottom);
            content.setPadding(contentInsets.left, contentInsets.top, contentInsets.right, contentInsets.bottom);
            return insets;
        });
        return root;
    }

    static void pad(View root, boolean includeKeyboard) {
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (Build.VERSION.SDK_INT >= 30) {
                int types = WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout();
                if (includeKeyboard) types |= WindowInsets.Type.ime();
                Insets padding = insets.getInsets(types);
                view.setPadding(padding.left, padding.top, padding.right, padding.bottom);
            } else {
                view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            }
            return insets;
        });
    }
}
