# Second Brain store submission notes

The [privacy policy](privacy/privacy.html) ships with the Chromium extension, Android app, and iPhone app. The working copy is ready for publisher review. Confirm the publisher name and privacy contact. The policy is public at https://learnablelabs.github.io/second-brain/privacy.html, published from the `gh-pages` branch by `scripts/release/build-site.sh`; use that address in the listings. The public issue tracker in the draft belongs to LEARNableLabs. Confirm whether to use it or a dedicated contact. Use that URL in the Chrome Web Store, Play Console, and App Store Connect. The project page with the explainer video is https://learnablelabs.github.io/second-brain/. Add that URL in the iPhone app for App Store review. [Chrome privacy policy requirements](https://developer.chrome.com/docs/webstore/program-policies/privacy) · [Google Play User Data policy](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) · [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/#privacy)

## macOS companion

From the package workflow, download and extract the companion archive for Apple silicon or Intel. The bundled Node 24 runtime requires macOS 13.5 or later. Use a Mac that can run the archive’s Node binary and a Developer ID Application identity in its Keychain. From the repository root, build the disk image from the extracted companion folder. [Node.js supported platforms](https://github.com/nodejs/node/blob/v24.24.0/BUILDING.md#platform-list)

```sh
mkdir -p dist/release
python3 scripts/release/sign-macos-companion.py /path/to/second-brain-companion \
  dist/release/SecondBrain-macOS.dmg \
  --identity 'Developer ID Application: PUBLISHER NAME (TEAMID1234)'
```

The script checks that every bundled executable and native module targets macOS and supports the processor architectures in the bundled Node runtime. It then signs the binaries, verifies the signed disk image, and mounts it read-only. It runs the installer smoke test from the mounted volume and detaches it before writing the output. Repeat for each architecture you distribute. [Apple Developer ID code signing](https://developer.apple.com/documentation/security/resolving-common-notarization-issues)

When the publisher authorizes notarization, submit the image with the publisher’s existing notary Keychain profile. After Apple reports **Accepted**, staple and validate the ticket, check Gatekeeper, and write the checksum for the final image.

```sh
xcrun notarytool submit dist/release/SecondBrain-macOS.dmg --keychain-profile 'Second Brain' --wait
xcrun stapler staple dist/release/SecondBrain-macOS.dmg
xcrun stapler validate dist/release/SecondBrain-macOS.dmg
spctl --assess --type open --context context:primary-signature --verbose=2 dist/release/SecondBrain-macOS.dmg
(cd dist/release && shasum -a 256 SecondBrain-macOS.dmg > SecondBrain-macOS.dmg.sha256)
```

Verify a fresh download on a clean Mac with Gatekeeper enabled. Mount the image, follow its install instructions, and confirm **Sync now** and Daily Replay work with the installed browser extension. [Apple notarization and stapling](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow)

## Mobile packages

- Android targets API 36 and supports API 26 and later. The verification workflow builds a debug APK and an unsigned release App Bundle. It uses the same APK for a full Android 16 smoke test and an Android 8 check that opens the offline sample, selects its worked-example video chapter, reveals the recall answer, and reopens a shared link with its saved passage after relaunch. Use the local signing procedure below with the publisher’s Play upload key. The workflow also exercises signing with a temporary key. [Google Play target API requirements](https://support.google.com/googleplay/android-developer/answer/11926878)
- iOS verification selects Xcode 26.3 and checks that the share extension is embedded. Use Xcode 26 or later with iOS SDK 26 or later for a signed archive. For submissions starting April 2027, use the iOS 27 SDK or later and target iOS 15 or later. The project already targets iOS 16. [Current Apple SDK requirements](https://developer.apple.com/support/upcoming-requirements/requirement-20260428a) · [Apple submission requirements](https://developer.apple.com/app-store/submitting/)

### Sign an Android App Bundle

Build the unsigned bundle from `mobile/android` with `gradle :app:bundleRelease`. From the repository root, run the signer with JDK 17 and Python 3 available. Use the bundletool JAR and SHA-256 check from the verification workflow. Set `SECOND_BRAIN_ANDROID_KEYSTORE` to the upload keystore path and `SECOND_BRAIN_ANDROID_KEY_ALIAS` to the alias in that keystore. Set `SECOND_BRAIN_ANDROID_STORE_PASSWORD` and `SECOND_BRAIN_ANDROID_KEY_PASSWORD` in the shell environment through your secret manager or a hidden prompt. Keep the upload key outside the source tree. [Android verification workflow](../.github/workflows/verify.yml)

```sh
mkdir -p dist/release
bash scripts/release/sign-android.sh \
  mobile/android/app/build/outputs/bundle/release/app-release.aab \
  dist/release/SecondBrain.aab \
  /path/to/bundletool.jar
```

Run the signer from the checkout used to build the bundle. It checks the packaged privacy notice, sample lesson, storyboard, and video against the checkout. Before signing, it validates the bundle and checks the application ID, Android API levels, Internet permission, debugging, and backup settings. It reads the compiled backup rules and checks that both cloud backup and device transfer exclude every storage domain. It verifies the signature against the configured upload certificate before writing the signed file. Upload the signed bundle to the Play internal testing track for device checks when authorized. [Android command-line signing](https://developer.android.com/build/building-cmdline) · [Play App Signing](https://developer.android.com/studio/publish/app-signing)

### Export an iPhone archive

Create App IDs for `org.learnablelabs.secondbrain` and `org.learnablelabs.secondbrain.share` and enable `group.org.learnablelabs.secondbrain` on both. Install an Apple Distribution identity with its private key and the matching provisioning profile for each target. Run `xcodegen generate` in `mobile/ios`, open the generated project in Xcode, and choose your team for both targets. In the app target's Release build settings, set `SECOND_BRAIN_PRIVACY_POLICY_URL` to the same public HTTPS policy URL you enter in App Store Connect. Archive the **SecondBrain** scheme for a generic iOS device using Release.

From the same checkout you used to build the archive, pass the archive path, team ID, and installed profile names or UUIDs. The output directory must already exist. The exporter checks the app and extension privacy manifests, the in-app privacy page, and the bundled sample against that checkout before writing the IPA. App Store export requires a configured HTTPS privacy policy link. The app still opens its bundled policy offline. Verify **Open privacy policy website** from the exported app's **Privacy policy** sheet before submitting. [Apple App Review Guidelines](https://developer.apple.com/app-store/review/guidelines/#privacy)

For both export methods, the exporter checks that the embedded app and share extension profiles are unexpired distribution profiles for the selected team, App IDs, and App Group. It checks that both executables target arm64 iOS devices and exclude the debug library override. It also verifies iPhone and iPad support and the share extension's controller and accepted input types. App Store profiles must omit the registered-device list. Release-testing profiles must share at least one registered device. [Apple provisioning profile fields](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles)

```sh
mkdir -p dist/release
python3 scripts/release/export-ios.py /path/to/SecondBrain.xcarchive dist/release/SecondBrain.ipa \
  --team TEAMID1234 --app-profile 'Second Brain App Store' \
  --share-profile 'Second Brain Share App Store'
```

Use `--method release-testing` with both registered-device profiles for direct installation. Add `--device-udid` for each iPhone or iPad in the device test, using its hardware UDID from Xcode. When supplied, every UDID must be present in both profiles before the exporter writes the IPA. The exporter also verifies the signature, App Group, matching versions, and offline sample. [Apple device identifiers](https://developer.apple.com/documentation/xcode/locating-device-identifiers) · [Apple provisioning profiles](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) · [Apple beta and release distribution](https://developer.apple.com/documentation/xcode/distributing-your-app-for-beta-testing-and-releases/)

On a registered device with the signed build, open a public demo page in Safari and stage `second-brain-five-minute-recap.mp4` in **On My iPhone** or **On My iPad** in Files. Turn off Wi-Fi and mobile data. Use Safari’s share sheet to save the page to Second Brain with an optional passage. Then share the MP4 from Files and confirm **Import replay**. Delete the staged MP4, quit and relaunch Second Brain, and verify that the saved link and imported lesson are present. Open the link’s review and reveal the passage you saved. In the lesson, choose **Browse 9 captured items** and search for `nasa.gov`. Open **Europa Clipper** and save a takeaway to the reflection. Return to the lesson and check **Your reflection** for the visit’s question and answer. Play the video and open **Chapters**. Confirm the narration pauses while the picker is visible and resumes when you cancel. Then jump to **Check your understanding** and open **Start recall**. Confirm the explanation is initially hidden and can be opened on demand. This checks the signed share extension and the app’s shared local library on hardware.

Repeat recall offline with VoiceOver enabled on an iPhone and an iPad. Move to the answer field and verify that VoiceOver reads the current lesson question with the field label. Enter a draft, expand **Reveal the answer**, and navigate to the explanation. Collapse the disclosure and check that VoiceOver can no longer reach the explanation and that the draft still appears in the editor. Close recall and confirm you can find **Start recall** again. Repeat with a saved link to verify that the editor reads that link’s review question and **Show saved passage** reveals its own excerpt.

## Upgrade checks

Pushing `release/second-brain-candidate` to GitHub runs **Package Second Brain** and **Verify Second Brain** on that commit. These runs attach test and package artifacts to GitHub Actions. They can create the first baseline while the default branch still lacks the workflows. [GitHub workflow branch filters](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow)

Once the workflows are on the default branch, run them manually to compare the candidate with a successful baseline from this repository. Supply that workflow's run ID as `previous_chromium_run_id` in **Package Second Brain** or `previous_android_run_id` in **Verify Second Brain**. Leave the inputs blank to build another baseline. The Android upgrade job signs two disposable copies with a single temporary test key and runs the upgrade on Android 16. The normal verification run includes both Apple simulators and the unsigned iOS device build. [Manually running a workflow](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow) · [GitHub Actions artifact downloads](https://github.com/actions/download-artifact/blob/v4/README.md#download-artifacts-from-other-workflow-runs-or-repositories)

Use two unpacked Chromium archives. Supply the desktop companion archive directory to verify that queued changes sync after the browser restarts. The test uses a disposable profile and a fictional library. If both archives use the same manifest version, the test gives the earlier copy a lower version in the disposable profile.

```sh
xvfb-run -a node scripts/release/test-browser-upgrade.mjs \
  /path/to/google-chrome /path/to/earlier-extension /path/to/candidate-extension \
  /path/to/second-brain-companion
```

Use a clean Android emulator and two debug APKs with the same application ID and signer. The smoke test opens the earlier app, imports a fictional library and phone replay, replaces the APK in place, and reopens the original reflection and private video offline.

```sh
python3 scripts/release/test-android.py /path/to/candidate.apk \
  --upgrade-from /path/to/earlier.apk \
  --phone-replay dist/release/second-brain-sample.second-brain.mp4 \
  --diagnostics /tmp/second-brain-android-upgrade
```

## Listing artwork

- Use the [128 × 128 Chrome Web Store icon](../extension/public/icon-store-128.png) supplied in the extension ZIP. Upload the four 1280 × 800 screenshots in order: [dashboard](../assets/store/chrome-1-dashboard.png), [short](../assets/store/chrome-2-short.png), [question](../assets/store/chrome-3-question.png), and [takeaway](../assets/store/chrome-4-takeaway.png). Use the [440 × 280 promotional tile](../assets/store/chrome-promo-440x280.png). All pages shown are fictional. [Chrome Web Store image requirements](https://developer.chrome.com/docs/webstore/images)
- Use the [512 × 512 Play Store icon](../assets/store/play-store-icon.png) in Play Console. After a hosted verification run, review the `second-brain-android-listing-screenshots` artifact. It captures the bundled fictional lesson and recall prompt on the Android 16 emulator for review alongside the signed build. [Play Store icon specifications](https://developer.android.com/distribute/google-play/resources/icon-design-specifications)
- The [1024 × 1024 App Store icon](../mobile/ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon.png) is selected by the iPhone and iPad target. Compare the `second-brain-iphone-listing-screenshots` and `second-brain-ipad-listing-screenshots` artifacts from hosted verification with the signed build. The same fictional lesson and recall prompt are captured at 1206 × 2622 on iPhone 17 and 2064 × 2752 on a 13-inch iPad Pro. [App Store screenshot sizes](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications) · [Apple asset catalog guidance](https://developer.apple.com/documentation/xcode/configuring-your-app-icon)

## Chromium listing copy

**Single purpose**

Save web pages on your device and review them as short daily recaps.

**Description**

You read something good. A week later it’s gone. Second Brain helps you keep it.

1. Save a page with one click from the toolbar.
2. Press play. The day’s pages become a short of about a minute that plays right in Chrome, then asks you one question.
3. Write down one thing to keep.

The dashboard shows each day as cards. Search every page still in your browser by title, site, description, or the text you highlighted. Pages you saved earlier come back after a day, three days, a week, and longer, so you can test what you remember.

It’s private. Pages, shorts, and notes are kept in your browser. There’s no account, no advertising, and no tracking. Narration uses only voices installed on your computer.

You can also use a keyboard shortcut or the context menu, and highlight text to save a passage. If you choose automatic capture, Second Brain records the titles and addresses of pages you spend time on in the active tab so you can revisit them later. Daily Replay prompts you to recall and apply one idea from the day. Save a short reflection in your browser to revisit it later. Pair the extension with the local desktop companion for generated notes and video replays, or try the bundled five-minute sample immediately.

| Permission | Reason |
| --- | --- |
| `activeTab` | Read the current page's title, address, and short description when you choose to save it. |
| `scripting` | Run one packaged function in the tab you are saving to read its description. It runs only after you choose to save, and no remote code is used. |
| `storage` | Keep saved sources, reflections, capture preferences, pending sync batches, and removal requests in the browser profile. |
| `unlimitedStorage` | Retain on-device batches when the companion is unavailable. |
| `nativeMessaging` | Exchange captures, removal confirmations, and replays with the desktop companion on the same computer. |
| `contextMenus` | Save a page, link, or highlighted passage when the user chooses that action. |
| `alarms` | Retry local sync and check whether an opted-in replay reminder is due. |
| Optional `tabs` and `webNavigation` | Detect visits in the active tab for automatic capture after the user opts in. |
| Optional `notifications` | Show a generic operating-system notification when the morning replay is ready. |

The Chrome disclosure should account for web history and website activity handled in the browser. Browser data supports the disclosed save-and-review experience. The separate desktop CLI can contact websites, an explicitly configured remote AI provider, or Gmail when the user invokes the relevant command. Describe those choices in the public policy and review the applicable dashboard fields before submission. [Chrome Web Store Limited Use](https://developer.chrome.com/docs/webstore/program-policies/limited-use)

### Reviewer walkthrough

The bundled lesson and manual-capture flow are available immediately after installation. They run within the browser profile without an account or desktop setup.

1. Open the extension popup and choose **See an example recap**. The short plays in the dashboard without a network connection. Return to the popup, open **More**, and choose **Try the five-minute sample**. Choose **Watch the five-minute sample** on the replay page. The fictional day includes nine visits and focuses on what a heat map can tell you about the air.
2. Below the video, choose **9 example visits** to inspect the sources. Return to the video, choose **Start recall**, and type a response before choosing **Reveal the answer**.
3. On an ordinary web page, open the extension popup and choose **Save this page**, then **Play today’s recap**. At the end, type a takeaway and save it. Close the short to see the page’s card and your takeaway on the dashboard. **Backup and settings** at the bottom of the dashboard opens Daily Replay, with optional exercises, backup and day removal. Pages saved earlier come back after a day, three days, a week and longer: the toolbar icon shows a badge, and **Quick quiz** in the popup plays a short that asks for a guess before showing the page again. The context menu can also save a highlighted passage.
4. To review the optional capture prompt, turn on **Also save pages I spend time on** in the popup and choose **Turn on automatic capture** on the setup page. Chrome labels the grant **Read your browsing history**. Approving it enables capture for pages you spend time on in the active tab. Manual capture is available when this permission is declined.

## Android and iPhone listing copy

**Short description**

Save links privately and learn from one idea at a time.

**Description**

Share links from your browser with an optional passage, then review them by date. Pick one source, recall why you saved it, and decide what you can use from it. Import desktop replays and captioned videos to study offline. The app includes a five-minute sample with a readable transcript.

The current phone sources use local app storage for links and replay imports. Their export and share actions hand files to the destination the user selects. The store disclosures should be checked against the actual signed binaries, included SDKs, and the stores’ definitions of collection and sharing. [Google Play Data safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en) · [Apple App Privacy Details](https://developer.apple.com/app-store/app-privacy-details/)

The iOS app and share extension bundle the same privacy manifest. It declares `C617.1` for file timestamps used to order imported replays, track which local video a bookmark belongs to, and clean up temporary share copies. Those timestamps stay inside the app and shared containers. [Apple’s required-reason API documentation](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacyaccessedapitypes/nsprivacyaccessedapitype)
