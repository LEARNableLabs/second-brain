package org.learnablelabs.secondbrain;

import android.app.Application;

public final class SecondBrainApplication extends Application {
    @Override public void onCreate() {
        super.onCreate();
        // A new app process has no active imports in this private directory.
        ReplayVideo.discardInterruptedImports(this);
    }
}
