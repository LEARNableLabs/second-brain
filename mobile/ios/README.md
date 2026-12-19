# Second Brain for iPhone

The app saves web links from Safari and other apps through the iOS share sheet. It also imports Daily Replay files from the desktop so you can read the idea, try the exercise, and reveal the answer offline. Both targets use the same on-device App Group. Library files use iOS complete file protection and are excluded from system backup. The app has no service account or sync endpoint.

## Build with Xcode

On macOS with Xcode 26 or later and XcodeGen installed, run from this directory:

```bash
swift test
xcodegen generate
xcodebuild -project SecondBrain.xcodeproj -scheme SecondBrain -configuration Debug \
  -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

For a physical-device build, open `SecondBrain.xcodeproj`. Choose your Apple Developer team for **SecondBrain** and **SecondBrainShare**, and provision both bundle IDs with `group.org.learnablelabs.secondbrain`. If your team needs different identifiers, change the two bundle IDs in `project.yml` and keep the App Group identifier in `Signing/LocalLibrary.entitlements` and `LocalLibrary.appGroup` identical. Regenerate the project after updating the spec.

The **Verify Second Brain** workflow builds with Xcode 26 and provides the simulator app as a downloadable artifact. Its iPhone simulator test opens the bundled sample, waits for local playback, and reveals the practice answer. Import tests play the desktop sample, shareable preview, and occupancy lesson after deleting the transfer copies. A generated guided MP4 also tests source passage storage and preservation of the original replay. To run these tests locally, put the four files in `.build/phone-import` before running XcodeGen. Use the preview ZIPs from the packaging workflow or the locally built ZIPs documented in the [project guide](../../docs/guide.md). Validate the App Group on a provisioned physical-device build. For TestFlight, archive the **SecondBrain** scheme in Xcode with a physical-device destination and distribute from Organizer once both targets are provisioned. [Project README](../../README.md)

```bash
mkdir -p mobile/ios/.build/phone-import
node pipeline/bin/second-brain.js recap --demo --mp4 \
  > mobile/ios/.build/phone-import/second-brain-sample.second-brain.mp4
unzip -jo dist/release/second-brain-five-minute-recap.zip second-brain-five-minute-recap.mp4 \
  -d mobile/ios/.build/phone-import
unzip -p dist/release/second-brain-2026-12-15-replay.zip 2026-12-15.second-brain.mp4 \
  > mobile/ios/.build/phone-import/second-brain-occupancy-replay.mp4
node --import tsx scripts/release/render-guided-phone-fixture.mjs \
  > mobile/ios/.build/phone-import/second-brain-guided-recap.mp4
```

## Try the five-minute sample

Choose **Try the five-minute sample** on the library screen. The movie, captions, exercise, and recall question are bundled with the app. Open the sample in airplane mode and try the exercise before revealing the answer. Choose **Chapters** in the player to jump to the worked example, the exercise, or the recall question. The same control appears on imported videos that include chapters.

## Review links saved on iPhone

After you share a link to Second Brain, choose **Review a day** and pick its date. The suggested source and reflection prompts are available offline. If a link has a saved passage, the review starts with the most recently saved passage for the day. The screen shows the number of links saved that day. Use **Choose a source** above the recall prompts to focus on another link. Use **Open source** to revisit the web page in your browser.

Choose **Add saved passage** in the day review and paste up to 1,500 characters from the selected source. Reopen the passage under **Check and apply** to compare your memory against the text offline. Use **Edit saved passage** to replace or remove it.

The library offers **Review yesterday** and **Review today** whenever those dates have something to review. Each shortcut opens the latest imported replay or the day's saved links. A date with a reflection alone opens that reflection.

## Save a reflection

Choose **Your reflection** in a saved-link review or imported replay. After saving, reopen the date in **Saved reflections** to see what you wrote and the original question. You can remove that reflection or explicitly share a text copy.

## Import a desktop replay

1. In Safari, choose **Share → Second Brain**. Confirm the link with **Save link**.
2. In Second Brain on the desktop, export a date from the browser replay page or run `npx second-brain recap --bundle`.
3. Move the JSON file to **On My iPhone** using your preferred local transfer method. In the app, choose **Import replay** and select that file.
4. Open the replay, answer its question, and choose **Reveal the answer** when ready.

In an imported replay, an unfinished answer stays on the phone when you leave recall. Open recall again to continue. Clear the field and leave recall to erase the draft, or save the answer to the day’s reflection from the recall screen.

From Files, you can also share a replay JSON or phone replay MP4 to **Second Brain**, then choose **Import replay**. The extension saves a copy in the same local library used by the app. Open Second Brain to review it.

When you import an updated replay for a day, **Review yesterday** or **Review today** opens the newest distinct import for that date. Earlier versions are available under **Imported replays**. Importing an identical copy keeps its place in the list.

In an open replay, use **Remove video** to remove just the movie or **Remove replay** to delete the lesson and attached video. If the day has another imported version, the daily shortcut opens it next.

Swipe a link or replay to remove its copy from the iPhone library. Use **Library actions → Export library backup** to save links, passages, and reflections with their original questions. Move the JSON file to another device and choose **Restore library backup** on iPhone or Android, or **Restore browser backup** in Daily Replay. iPhone also restores browser backups and earlier link exports up to 16 MB. Existing review entries take priority. An empty date marked as removed in a full backup stays excluded from older restores and can be transferred in another full backup. Choose **Export saved links** for a copy containing only links. Export individual replays from their detail pages. Choose a local location in Files to keep a transfer or backup on your devices.

For a one-file transfer, choose **Save phone replay** in Daily Replay on the desktop after selecting a synced source. You can also run `npx second-brain recap --mp4` and save it from the generated player page. Transfer that MP4 and choose **Import replay** on the phone. The MP4 includes the lesson and sources, along with the captioned video. Use **Attach replay video** to add a separate MP4 to a lesson you already imported. If the MP4 contains a different lesson, choose **Import replay** to save it with that lesson. The app stores its copies on the phone. Open a saved replay with a video and choose **Export lesson and video** to transfer both in one MP4. You can import that file on either platform. **Export video** shares only the movie.

Before distributing, verify share capture from Safari and Chrome, receiving a link while the app is open, duplicate and invalid imports, offline relaunch, VoiceOver, and deletion on a physical device. Check the signed App Group, backup exclusion, release icon, and store submission requirements.
