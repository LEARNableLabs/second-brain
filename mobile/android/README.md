# Second Brain for Android

This app accepts a web link from the Android share sheet, prompts before saving it, and returns you to the app that shared the link. You can also import a desktop Daily Replay JSON file. The library displays the lesson, practice, revealable answer, and captured sources. It stores links and imported replays in a private SQLite database located in the app's no-backup directory. The app’s manifest grants no Internet permission. It excludes the private library from Android cloud backup and system device transfer. Tapping a saved link opens the system browser.

## Build

Use Android Studio to open this directory, or use JDK 17, Gradle 8.11.1, and Android SDK 36:

```bash
gradle :app:assembleDebug :app:bundleRelease
```

Run `gradle :app:testDebugUnitTest` with JDK 21 to include Android 16 layout tests.

The **Verify Second Brain** workflow provides an installable debug APK for device testing and an unsigned release App Bundle. To prepare a Play Console upload, generate a signed release bundle in Android Studio using the publisher's upload key. On Android 16, check that the system back gesture returns from a saved-link review, replay, or reflection to the library. Test the back button on an older Android device as well.

The workflow also runs `scripts/release/test-android.py` against the built debug APK on a fresh Android 16 emulator. It enables airplane mode, opens the bundled video, saves a link sent through Android’s share intent, and checks that its passage and reflection survive a process restart. It imports `second-brain-five-minute-recap.mp4` from the shareable preview through Android’s file picker, removes the transfer file, and verifies the saved video and lesson after restarting the app.

With TalkBack enabled, check that the library, replay, and reflection screens are announced when you open them. In the sample, navigate by heading and check that the answer becomes available after choosing **Reveal answer**. Use the saved link’s **Remove saved link** action and check both canceling and confirming the dialog.

## Try the five-minute sample

Choose **Try the five-minute sample** on the library screen. The movie, captions, exercise, and recall question are bundled with the app. Open the sample in airplane mode and try the exercise before revealing the answer. Choose **Chapters** in the player to jump to the worked example, the exercise, or the recall question. The same control appears on imported videos that include chapters.

## Review links saved on Android

After sharing a page, choose **Review a day** and tap the date. The review shows the number of links saved that day and the suggested source. **Choose a source** opens the day's links above the recall prompts. The prompts are available in airplane mode. Try recalling why you saved the page before opening it in your browser. Saving the same URL again on the same date keeps a single entry. Saving it on a later date adds it to that day's review.

Choose **Add saved passage** in the day review and paste up to 1,500 characters from the selected source. Reopen the passage under **Check and apply** to compare your memory against the text offline. Use **Edit saved passage** to replace or remove it.

The library offers **Review yesterday** and **Review today** whenever those dates have something to review. Each shortcut opens the latest imported replay or the day's saved links. A date with a reflection alone opens that reflection.

## Save a reflection

Choose **Your reflection** in a saved-link review or imported replay. After saving, reopen the date in **Saved reflections** to see what you wrote and the original question. You can remove that reflection or explicitly share a text copy.

## Bring a replay to the phone

On the desktop, run `npx second-brain recap --bundle` in the repository. Copy the generated `YYYY-MM-DD.second-brain.json` file from the configured output directory's `recaps/` folder onto the phone. Open Second Brain and choose **Import replay**. The file picker can show local and cloud locations. Choose a local file to keep the transfer on your devices.

You can also select a replay JSON file or a one-file replay MP4 in Downloads, choose **Share → Second Brain**, and confirm **Import**. Second Brain saves its own local copy and leaves the shared file available at its original location. [Android Sharesheet](https://developer.android.com/training/sharing/send)

Open the lesson in airplane mode to verify offline playback of the text and answer reveal. Imported files are copied into the library. An import continues through rotation, and the library updates when it finishes. Importing the same replay again reuses its library entry, including when it was exported from an iPhone. Removing a replay removes that in-app copy. Long-press a saved link to remove it.

In an imported replay, an unfinished answer stays on the phone when you leave recall. Reopen **Start recall** to continue. Clear the field and leave recall to erase the draft. Choose **Save answer to reflection** to add it to the day’s reflection.

When you import an updated replay for a day, **Review yesterday** or **Review today** opens the newest distinct import for that date. Earlier versions are available under **Imported replays**. Importing an identical copy keeps its place in the list.

In an open replay, **Remove video** frees the space used by the movie and leaves the lesson open. **Remove replay** deletes that lesson and any attached video from Android. If the day has another imported version, the daily shortcut opens it next.

Choose **Export library backup** to save links, passages, and reflections with their original questions. Move the JSON file to another device and choose **Restore library backup** on Android or iPhone, or **Restore browser backup** in Daily Replay. Android also restores browser backups and earlier link exports up to 16 MB. Existing review entries take priority. An empty date marked as removed in a full backup stays excluded from older restores and can be transferred in another full backup. Use **Export saved links** for a copy containing only links, or **Export replay** from a lesson to save it individually. Choose a local location in the Android file picker to keep the backup on the device.

Choose **Export a date range** to move a large library in smaller files. The selected dates are inclusive, and each file can be up to 16 MB.

For a one-file transfer, choose **Save phone replay** in Daily Replay on the desktop after selecting a synced source. You can also run `npx second-brain recap --mp4` and save it from the generated player page. Transfer that MP4 and choose **Import replay** on the phone. The MP4 includes the lesson and sources, along with the captioned video. Use **Attach replay video** to add a separate MP4 to a lesson you already imported. If the MP4 contains a different lesson, choose **Import replay** to save it with that lesson. The app stores its copies on the phone. Open a saved replay with a video and choose **Export lesson and video** to transfer both in one MP4. You can import that file on either platform. **Export video** shares only the movie.

When reviewing links saved on the phone, Daily Replay starts with the most recently saved passage for that day. You can recall why you saved the link and reveal the passage offline before opening the source.
