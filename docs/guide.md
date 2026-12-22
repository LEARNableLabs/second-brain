<p align="center">
  <img src="../assets/second_brain_logo.png" alt="Second Brain logo" width="200">
</p>

# Second Brain guide

Second Brain turns browsing, saved pages, and captured conversations into searchable Obsidian notes and a daily lesson on one idea worth exploring. [Privacy policy draft](privacy/privacy.html)

## Try Daily Replay

To try the demo without installing Second Brain, extract `dist/release/second-brain-five-minute-recap.zip` and open `second-brain-generated-demo.html` in a browser. Open the included MP4 in a video player or choose **Download MP4** on the demo page to save a copy. Both work offline.

The fictional seat-occupancy demo is packaged in `dist/release/second-brain-2026-12-15-replay.zip`. Extract it and open `2026-12-15-standalone.html` to review five visits, read the transcript, and try the recall question. The ZIP also includes the same captioned video as `2026-12-15.second-brain.mp4` for phone import.

Rebuild the occupancy demo with `python3 scripts/release/render-occupancy-demo.py /path/to/second-brain-companion dist/release` after installing the local rendering tools. The script uses the fictional day in this repository and the extracted companion package. The packaging workflow supplies the ZIP and checksum as the **second-brain-occupancy-demo** artifact.

Choose **Try the five-minute sample** in the extension popup at any time. The sample contains a narrated video with captions, a short exercise, and a recall question. Below the video, **9 example visits** pauses playback and shows the fictional day's browsing, with the deep-dive source marked. Return to the video to continue from the same point. The video and lesson are bundled with the extension and both phone apps so the sample opens offline. Choose **Read the video transcript** to read the narration by chapter. Transcripts are also available after a daily video is prepared in the extension or after a new phone replay is imported.

In the browser sample, choose **Save phone replay** to download one MP4 with the movie, lesson, transcript, and nine example visits. Move it to your phone and choose **Import replay** in Second Brain.

To make one offline HTML file with the captioned five-minute video and the sample slides, run:

```bash
npx second-brain recap --demo --video > second-brain-sample.html
```

Open `second-brain-sample.html` in a browser. Use **Back** and **Next** or the arrow keys for the slides. **Start recall** below the video goes straight to the question, where you can type an answer before revealing the explanation. Run the same command with `--demo` alone for the smaller text-only file. The packaging workflow provides both the standalone HTML and a separate MP4 in the **second-brain-five-minute-demo** artifact. The fictional day pairs a conversation about mapping shade on a walk home with research on urban heat, amid visits spanning space science, web development, watchmaking, and art.

To render the fictional day with the same opening as an automatic daily recap, use `npx second-brain recap --demo --generated > second-brain-generated-demo.html`. This uses the local video tools and produces a single HTML file with the movie, chapter links, slides, and recall. Add `--mp4` and redirect to a `.second-brain.mp4` file to make a phone import instead.

The **second-brain-generated-five-minute-demo** workflow download includes the interactive HTML and a video you can open in a standard player. After extracting the download, open `second-brain-generated-demo.html` for chapters, all nine visits, and recall, or `second-brain-five-minute-recap.mp4` for the video. Choose **Review** beside a visit to recall what you learned from it. Each answer stays in the open page, so you can return to it while exploring other visits. You can also package a locally rendered demo with `node scripts/release/package.mjs demo --demo-html second-brain-generated-demo.html`. The resulting `dist/release/second-brain-five-minute-recap.zip` works offline.

After saving a page from the extension popup, choose **Review today** to find it. **Open Daily Replay** opens yesterday when it has captures or a reflection, and opens today when yesterday is empty and today has something to review. Use **Today**, **Yesterday**, or the date field to choose a day. The browser shows the companion's local lesson when available. Use **Choose a source to review** to focus on another visit, or return to the suggested lesson and video. Use **Export replay** to save your current review for Android or iPhone. A source review opens on the capture you chose.

Daily Replay remembers where you left off in a saved-day video in this browser. Finishing the video or removing the day clears that position.

In the captured items list, select **Review** next to a visit to focus on it. Then choose **Review in slides** to see a few of the day's captures, revisit that source, and recall an idea you could use. If you saved a passage, reveal it after recall to check your answer. You can move the answer into a reflection and save it in the browser. The slides work offline with the captures and passages already saved there.

To keep evidence for a deeper replay, highlight a passage on a web page, right-click, and choose **Save selected text to Second Brain**. Daily Replay can show the saved passage even when the page is unavailable. The extension keeps up to 1,500 characters per page per day. The desktop companion can use it for scheduled local curation or `curate --local-only`. Browser capture backups include the saved passage. The browser keeps a passage until the desktop confirms its text. If the desktop has a different version, Daily Replay shows both passages. Choose **Keep browser version** or **Keep desktop version** to use that passage in the browser and desktop library. Other captures can still sync while you decide. Portable replay files can include a lesson based on the passage and omit the raw saved text.

On Android or iPhone, share links to Second Brain and open **Daily Replay** from the library. **Review yesterday** and **Review today** each appear when that date has a saved link, imported replay, or reflection. Choose **Review a day** to revisit a different date. The saved-link review shows how many links you saved that day and suggests the most recently saved passage, or the newest link if there are no passages. Use **Choose a source** above the recall prompts to focus on another link. The review works offline. **Open source** hands the link to your browser. Add a saved passage to check your memory against selected text even while you’re offline. Choose **Your reflection** to save what you learned from the review or an imported replay, and revisit it under **Saved reflections** on that phone.

Choose **Start recall** after the exercise or directly from the lesson video in the extension or phone app. Write an optional answer before revealing the source’s answer. **Use in reflection** adds your answer to an editable browser draft. On the phone, **Save answer to reflection** adds it to the day’s local reflection. Choose **Back to lesson** to see the teaching and worked example again.

Choose a date under **Saved reflections** to return to your note and its original question. **Search saved reflections** finds words in dates, questions, and notes stored on the current device. On iPhone, **Your reflection** is also available directly from the recall screen of an imported lesson.

In Daily Replay, turn on **Remind me about yesterday’s replay** for a browser notification after 9 a.m. local time when there’s something to review. Chrome asks for notification permission when you turn it on. The reminder contains no page titles or links and opens that date’s replay.

After trying a replay exercise, use **Your reflection** to save what you want to remember or apply. **Saved reflections** lets you revisit an earlier day even when its captures are no longer in the browser. Download a reflection as text if you want to keep a separate copy.

Use **Export browser backup** on the replay page to save captures, reflections, and removed-date records from this browser. On another profile, **Restore browser backup** merges those records into the local library. You can also restore a phone’s **Export library backup** file here. On either phone, use **Restore library backup** to move saved links, passages, and reflections from a phone or browser backup. Phone backups preserve capture types from the browser. Saving a passage marks the source as manually saved on either device. Existing entries take priority. An empty date marked as removed in a full backup stays excluded from older restores. To import captures and applicable removal records into the desktop database, run `npx second-brain import /path/to/second-brain-browser-backup.json`.

For a library larger than the phone's 16 MB restore limit, choose **Export a date range** in Daily Replay or on either phone. Move the resulting files one at a time. Each file includes the captures, reflections, and removed-date records within its selected dates.

To save the desktop library, run `~/.second-brain/bin/second-brain backup ~/second-brain-backup` with the installed companion, or `npx second-brain backup ~/second-brain-backup` from source. Use a new directory. The backup contains a standalone SQLite database, generated Markdown, and offline replay files with their local media and captions. Open the copied HTML and Markdown directly or inspect `data.db` with SQLite. The command takes a consistent database snapshot and copies the generated files as they are available. Configuration and unrelated vault files stay in place. The backup is unencrypted, so keep it in a location you control.

To recover a desktop library, run `second-brain restore-backup ~/second-brain-backup ~/second-brain-restored` using the installed CLI or `npx second-brain` from source. The destination must be a new directory. To inspect the restored library with the CLI, set `SECOND_BRAIN_DATA_DIR=~/second-brain-restored` when running `second-brain search` or `second-brain recap`. To make the restored library available to a new browser companion installation, restore directly to `~/.second-brain` before installing the companion. From an extracted companion archive, use `./runtime/node ./pipeline/bin/second-brain.js restore-backup ~/second-brain-backup ~/.second-brain`. The restored profile puts its generated files under its own `notes` directory and retains removed dates so old uploads cannot bring them back.

Use **Remove this day** on the replay page to clear the browser copies and reflection, the desktop database records, and Second Brain’s generated files under the configured output folder. If the companion is unavailable, the browser queues its part of the removal and retries. A removed date stays blocked so a stale browser queue or legacy snapshot cannot recreate it. The confirmation shows the exact date and explains that exported files, copies on phones, backups, and Git history are managed separately.

For desktop-only removal, run `npx second-brain remove-day --date YYYY-MM-DD --confirm YYYY-MM-DD`. Prefer removal from the replay page when browser copies may still exist. The phone apps let you remove their copies locally.

Each curated replay picks one idea, explains why it fits the day, and follows a worked example with an exercise and a question whose answer you can reveal. Older lessons still open. The rest of the day's captures are available at the end. On a day without a curated lesson, the video helps you return to one source, find evidence for an answer, and try the idea in a situation from your own day.

```bash
npx second-brain recap                     # Write yesterday's replay
npx second-brain recap --date 2026-09-22    # Write or regenerate a specific replay
npx second-brain recap --bundle             # Export yesterday as portable JSON
npx second-brain recap --standalone         # Save one HTML file with the replay video
```

Replays live under `recaps/` in your configured output directory. The slideshow works offline. Running `recap` manually reuses your saved captures and existing lesson. A replay can contain browsing titles, links, and details from captured conversations. Review it before sharing. If your output directory syncs to a cloud vault, its replays can sync with it.

In the browser extension, use **Save offline HTML** beside the video controls when the desktop companion is connected. Open the `YYYY-MM-DD-standalone.html` file in your browser to play the video, read the chapter-linked transcript, browse the day’s sources, and try recall offline. Use **Download reflection** to keep your answer with its original question and date. You can move the HTML file by itself. **Save phone replay** downloads its MP4 for import into Second Brain on a phone.

To package that file with its phone replay and opening instructions, run `node scripts/release/package.mjs demo --demo-html YYYY-MM-DD-standalone.html`. The ZIP is named `second-brain-YYYY-MM-DD-replay.zip`.

### Check local video setup

Run `~/.second-brain/bin/second-brain doctor` with the installed companion, or `npx second-brain doctor` from source. It checks narration, fonts, and a short encode for each format using the same environment as the renderer. Daily Replay also reports missing tools when you request a new video. Saved videos and text reviews are available independently of the render tools.

On Ubuntu, install the local video packages, then run the check. [Ubuntu GStreamer plugins](https://packages.ubuntu.com/en/noble/libs/gstreamer1.0-plugins-good)

```bash
sudo apt install python3-pil libespeak-ng1 espeak-ng-data fonts-dejavu-core \
  gstreamer1.0-tools gstreamer1.0-plugins-base gstreamer1.0-plugins-good ffmpeg
```

On macOS with Homebrew, install the tools and create a Python environment for the companion. [eSpeak NG](https://formulae.brew.sh/formula/espeak-ng) · [GStreamer](https://formulae.brew.sh/formula/gstreamer) · [FFmpeg](https://formulae.brew.sh/formula/ffmpeg) · [DejaVu fonts](https://formulae.brew.sh/cask/font-dejavu)

```bash
brew install python espeak-ng gstreamer ffmpeg
brew install --cask font-dejavu
"$(brew --prefix)/bin/python3" -m venv "$HOME/.second-brain/video-env"
"$HOME/.second-brain/video-env/bin/python3" -m pip install Pillow
"$HOME/.second-brain/bin/second-brain" doctor
```

### Render a daily lesson as video

```bash
npx second-brain recap --date 2026-09-22 --video
```

This reads the same local lesson as the slideshow and writes `YYYY-MM-DD-video.html` under `recaps/` with a WebM and WebVTT captions. When there is a lesson, the narration opens with why the idea matters. The opening shows the number of captured sources and reveals up to two page titles as it mentions them. It then gives the selected source the full card before the lesson starts. The opening favors manually saved captures and shows different sites when available. A longer worked example appears in up to four steps, with the connection to each new step drawn as its narration begins. The video runs about five minutes, with countdowns for the exercise, recall, and a personal reflection. During exercise and recall countdowns, the video brings the scenario and question back together when they fit on one card. Use **Chapters** in Chromium or the offline player to revisit a scene. **Captured items** pauses the video and opens the day’s visits, where **Review** lets you recall one source at a time. **Start recall** opens the lesson exercise with the answer hidden. Generated MP4s carry chapter markers for players that display them. Longer lessons can run past five minutes. If curation is unavailable, the video gives you time to find evidence in one source and apply what you learn. Preview the storyboard with `--video --dry`. The renderer uses the local dependencies described below.

When a day has no generated lesson, the companion looks for a saved passage with explicit instructions for a task such as comparing readings, calculating a result, or photographing a moving subject. It can teach that procedure from the original text without a model. If the saved passages offer no such procedure, it checks other captures with locally cached text. If none support a lesson, Daily Replay guides a review of the most recently saved passage, or uses a captured source when no passage is saved. The lesson quotes the relevant instructions and any linked calculation example. The day’s other captures remain available to choose from.

For automatic recaps on busy days, the local model gets a short list of possible deep dives, starting with recently saved passages, plus a sample of titles from the rest of the day. The full browsing log stays available in Daily Replay.

When the current lesson has a local WebM, **Watch replay video** appears on that day's browser replay. The extension reads the clip and captions from the desktop companion when you press the button. The text lesson stays available if the video can't be loaded. When a source has synced to the companion, choose **Make video for this source** to render it on demand. Pick another capture from the day to review that source. If its locally cached page text contains an explicit procedure, the review can teach it and include it in the video. The companion keeps the suggested lesson and reuses a matching local render. If the movie or captions are missing or unreadable, playback requests can rebuild the local files from the saved lesson. Simultaneous requests for the same video share one render. If you saved a passage for the selected source, **Prepare a deep dive** can use local Ollama to turn that passage into a worked example, exercise, and recall question. Explicit source instructions can support that lesson directly when a model is unavailable. When the daily replay already focuses on that source, **Back to suggested deep dive** switches from the saved-passage lesson to the daily lesson. The saved-passage lesson highlights the exact quote you can use to check it. You can also watch the lesson in either video format. If you edit the passage during a render or transfer, reopen the day to prepare a new deep dive.

Use **Continue with text** while a video is rendering to jump to the saved passage or lesson. When it is ready, choose **Play replay video** to start watching.

In the browser extension, a recall draft stays with its source and question when you reopen the day. **Use in reflection** copies your answer to the reflection editor. If you add another answer with a different question, it appears below the earlier notes with its own question. Choose **Save reflection** to keep those answers with the day’s notes. Clear the answer field to erase the draft, or remove the entire day to erase its drafts together.

A guided review that has a saved passage shows and reads its opening excerpt in the desktop WebM and captions. After the recall prompt, jump back to the **Saved passage** chapter to compare your answer with the text while offline. The text and narration are included when you copy or share the WebM or its captions. Guided reviews exported as phone MP4s use a prompt to open the source and find evidence. In an imported guided review, choose **Add saved passage** to paste evidence from the source. The passage is saved on that phone for the replay's date and also appears in that day's saved-link review.

When you leave an imported video partway through, the phone remembers its playback position. The position stays in the private library and is cleared when you finish, replace, or remove the video.

In Chromium's **Daily Replay**, find **Daily video** and select **Generate yesterday’s video automatically**. The local desktop companion saves the setting. If hourly processing is inactive, open **Set up hourly processing** for the Linux or macOS installation command. The hourly job can make a video for yesterday and catch up on one older day per run. It reuses the existing video when the storyboard is unchanged. For command-line installations, `"dailyVideo": true` in the config remains the default until you save a preference in Daily Replay.

New scheduled lessons and lessons prepared from a saved passage start from a range of numbered sentences in the source. The companion includes nearby sentences that are needed to read a restriction or trade-off in context. Daily Replay shows that excerpt before the worked example, then returns to it when you reveal the recall answer. In the video, longer excerpts appear in stages as the narration reads them. A worked example pairs a hypothetical goal with a step from the excerpt and its linked context. When the selected passage supports a distinct explanation, the lesson can use that explanation and offer practice even if the example is unusable. If a practice or recall situation repeats the solution or supplies its own question, Daily Replay substitutes a prompt. A source with neither a usable example nor a distinct explanation opens as a guided review.

For phone playback, choose **Save phone replay** in Chromium’s Daily Replay after selecting a synced source. The local companion needs FFmpeg on PATH. Transfer that one MP4 to the phone and choose **Import replay**. From the desktop CLI, you can also run `npx second-brain recap --date 2026-09-22 --mp4` and save the file from the generated player page. The file contains the captioned video, lesson, and captured source titles and links. You can still import replay JSON and attach an ordinary MP4 separately.

### Render the narrated video demo

Generate a five-minute demo you can import into either phone app. It includes the worked example, answer, and all nine fictional visits.

```bash
mkdir -p dist/release
npx second-brain recap --demo --mp4 > dist/release/second-brain-sample.second-brain.mp4
```

The experimental video renderer takes a JSON storyboard and produces a WebM with local narration and a WebVTT caption file. The five-minute heat-map demo includes a progressively drawn route diagram, an animated comparison of two surface readings, a timed sketch exercise, and an 18-second recall countdown before the answer.

The renderer was tested on Linux with Python 3, Pillow, eSpeak NG with English voice data, DejaVu fonts, and GStreamer with the VP9, Vorbis, and WebM plugins. From the project directory:

```bash
python3 pipeline/video/render.py shared/src/demo/sample-storyboard.json dist/demo/daily-replay-5min.webm
```

Edit the storyboard to change the scenes, narration, and exercise timing. Add `--preview` to render a smaller file. The chapter menus use the scene titles from the storyboard. After re-encoding the demo, update the times in `shared/src/sample-replay.ts` using the WebVTT chapter markers for WebM and the embedded chapter times for MP4.

The extension ships the same generated movie and captions as `extension/public/demo/heat-map.webm` and `extension/public/demo/heat-map.vtt`. After editing the storyboard, render directly to `extension/public/demo/heat-map.webm` for the browser and `mobile/demo/res/raw/sample_replay_video.mp4` for the phone apps. The mobile render uses FFmpeg with H.264 and AAC and draws the captions directly into the picture.

## How It Works

```
Chrome/Comet browser
    |
    v
[Browser Extension] -- saves URLs and titles manually, with optional automatic capture
    |
    v  (native messaging)
[Native Host]        -- saves captures directly to local SQLite database
    |
    v
[Generate]          -- creates Obsidian-compatible daily notes
    |
    v
[Fetch]             -- optional, explicit command to retrieve page content
    |
    v
[Curate]            -- optional, local Ollama can prepare a daily lesson
    |
    v
~/Documents/Obsidian/second-brain/2026-04-14.md + Daily Replay
```

**Three components:**

1. **Browser Extension** (`extension/`) -- A WXT-based Chrome/Comet extension that starts in manual save mode. Automatic capture asks for browser permissions and uses dwell-time filtering and a skipped-site list.

2. **CLI Pipeline** (`pipeline/`) -- A Node.js CLI (`second-brain`) with these commands:
   - `second-brain export` -- Imports a legacy `export.json` snapshot into SQLite; current extensions sync directly
   - `second-brain generate` -- Writes Obsidian-compatible markdown daily notes from captures
   - `second-brain fetch` -- Extracts full page content (arxiv API, article extraction, enhanced meta)
   - `second-brain curate` -- AI-generates summaries with topic clustering and [[wikilinks]]
   - `second-brain capture-conversation` -- Logs Claude Code conversation topics to daily note
   - `second-brain email` -- Sends morning email digest via Gmail/gws
   - `second-brain search` -- Full-text search across captures and daily notes
   - `second-brain recap` -- Generates the Daily Replay slideshow

3. **Shared Types** (`shared/`) -- Zod schemas and TypeScript types shared between extension and pipeline.

## Phone app

The phone apps accept links from the share sheet and keep saved links and imported replays on the device. To try the five-minute lesson, transfer `second-brain-five-minute-recap.mp4` to the phone and choose **Import replay** in Second Brain. Open the imported lesson for offline video playback and recall. Tap a visit in **Captured items** to review it or save a passage to the local library. Use **Save takeaway to reflection** to add what you learned to the day’s local reflection, then return to the imported lesson. The apps also import Daily Replay JSON files. See the [Android project](../mobile/android/), [iPhone project](../mobile/ios/), and [release review](release-readiness.md).

## Desktop release packages

The Node runtime bundled in the macOS companion requires macOS 13.5 or later. [Node.js supported platforms](https://github.com/nodejs/node/blob/v24.24.0/BUILDING.md#platform-list)

The packaging workflow builds a Chromium ZIP and per-platform companion archives for Linux x64 and macOS Apple silicon and Intel. To try the release candidate, extract the Chromium ZIP and load its directory from the browser’s Extensions page in Developer Mode (`chrome://extensions` in Chrome, `edge://extensions` in Edge). Open **Desktop companion setup** in the toolbar popup and select your browser. The setup page supplies a command with the extension ID already filled in. Run it from the extracted companion folder. Then choose **Check connection**, **Sync saved pages**, and **Review today** on the setup page.

Use **Check video tools** on that setup page to check browser video and phone export separately before rendering. It uses the same local probes as `second-brain doctor` and reports any missing dependency for each format.

Use **Check local model** to confirm that Ollama is running on this computer with cloud features off and that the model named in the companion configuration is installed. The check sends no browsing data. For example, if your configuration names `llama3.1`, install it with `ollama pull llama3.1` before trying to prepare a deep dive. [Ollama local model list](https://docs.ollama.com/api/tags) · [Ollama local-only setup](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)

In the same setup page, choose **Find installed models**, select a local text model, and choose **Save local model**. The companion uses this device preference for new scheduled recaps and saved-passage lessons. **Use desktop configuration** clears the preference. A manual `curate` command continues to use `config.json` unless you pass `--local-only`.

To set up from the terminal directly, copy the extension ID from your browser’s Extensions page and run the installer from the extracted companion folder.

```bash
cd second-brain-companion
./install.sh --extension-id YOUR_EXTENSION_ID
~/.second-brain/bin/second-brain --help
```

If your companion archive includes `extension-id.txt` for the Chrome installation, run `./install.sh` from the extracted folder to register that ID automatically.

Use `--browser chromium` for Chromium, `--browser edge` for Microsoft Edge Stable on Linux or macOS, or `--browser comet` for Comet on macOS. To share the local library between Chrome and Edge, run the setup command shown in each browser so the installer registers each extension ID. If the IDs are identical, you can repeat `--browser` in one command. The installed companion uses the Node runtime in the archive. The installer keeps the existing local capture database on upgrades. For optional hourly processing, use the automation instructions below from `~/.second-brain/companion/current`. The video renderer has separate Python, font, narration, and encoding dependencies described above.

To remove the desktop companion software, run `./install.sh --uninstall` from the extracted archive. It unregisters the companion from the browsers in your current profile configuration and stops hourly runs installed for the companion. The capture database, configuration, and generated files are available after reinstall. Remove the browser extension separately through your browser's extension manager if desired.

See the [macOS signing procedure](store-submission.md#macos-companion), [release workflow](../.github/workflows/package.yml), and [release gates](release-readiness.md) for distribution and verification.

## Run from source

Use [Node.js](https://nodejs.org/) 24 with npm 10 or later and a supported Chromium browser. Hourly scheduling is available with launchd on macOS and with a systemd user session on Linux.

```bash
git clone https://github.com/LEARNableLabs/second-brain.git
cd second-brain
./setup.sh
```

This installs dependencies, builds the extension, and creates `~/.second-brain/`. Run `./setup.sh --help` to see the browser steps again without rebuilding.

1. Open your browser’s Extensions page (`chrome://extensions` in Chrome or `edge://extensions` in Edge) and enable **Developer Mode**.
2. Click **Load unpacked** and select `extension/.output/chrome-mv3`.
3. Replace `YOUR_EXTENSION_ID` with the ID shown for Second Brain. For other browsers, replace `chrome` with `edge`, `chromium`, `chrome-for-testing`, or `comet` (macOS only).

   ```bash
   ./pipeline/manifests/install-host.sh YOUR_EXTENSION_ID chrome
   ```

Restart the browser, then open the extension popup and click **Sync now**. Confirm that it says **Synced just now**. Verify the CLI with `npx second-brain --help`.

To update, use the same extension ID and browser name as above, then reload Second Brain on the Extensions page. For example, Edge users run `./setup.sh YOUR_EXTENSION_ID edge`. Omitting the browser name selects Chrome. Rerun setup if you move the checkout or change your Node installation so the native host launcher uses the new paths. The background retry alarm requires the `alarms` permission.

## Configuration (optional)

Configuration lives at `~/.second-brain/config.json`:

```bash
mkdir -p ~/.second-brain
```

**Output directory** — daily notes are written to `~/Documents/Obsidian/second-brain/` by default:

```json
{"outputDir": "/absolute/path/to/your/obsidian/vault"}
```

**AI provider** — optional. With no provider, Daily Replay guides you through one saved or visited source. The hourly scheduler uses Ollama on this computer only after Ollama confirms its cloud features are disabled. An explicit manual `curate` command may use a remote provider you configure and will send captured material to that provider.

```json
{"llm": {"provider": "claude"}}
```

Requires `ANTHROPIC_API_KEY` in your environment.

```json
{"llm": {"provider": "ollama", "model": "llama3.1"}}
```

For scheduled curation, run a recent Ollama on this computer with `OLLAMA_NO_CLOUD=1` or `disable_ollama_cloud: true` in its server configuration. When Ollama cannot confirm that setting, the scheduler still builds the replay with a source review. [Ollama local-only setup](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features) Without fetched or captured source text, the replay uses source-review mode.

**Email digest** — requires an installed, authenticated `gws` CLI. The scheduler does not send email. When you explicitly run `email`, the digest goes to the signed-in Gmail user by default; configure another recipient with:

```json
{"email": {"to": "you@example.com"}}
```

Preview without contacting Gmail:

```bash
npx second-brain email --date 2026-09-22 --dry
```

`--to you@example.com` overrides the configured recipient. Invalid configuration stops the command, preserving the selected output location and AI provider.

## Usage

### Browse normally

Use **Save this page** to capture a page. Turn on **Also save pages I spend time on** in the popup to save visits as you browse. On first use, confirm the optional Chrome permissions from the setup tab. Automatic capture requires a five-second dwell and respects skipped sites. It starts with new visits and stays off across restarts when disabled. Use the popup to:
- Turn automatic capture on or off. Turning it off clears pending visits and releases its optional browser permissions.
- Quick-block the current domain
- See capture stats and local sync status
- Edit skipped domains directly in the popup
- Retry a failed sync with **Sync now**

The browser keeps unconfirmed captures on this device and retries interrupted transfers with backoff. **Sync now** retries immediately. Once the desktop confirms a capture, its browser copy is kept for seven days.

### Run the full pipeline manually

```bash
npx second-brain export                    # Optional: import a legacy export.json snapshot
npx second-brain generate                  # Create daily note
npx second-brain fetch                     # Extract full page content
npx second-brain curate                    # AI summary + topic clusters
npx second-brain curate --eod             # End-of-day polished summary
npx second-brain email                     # Send yesterday's digest via Gmail
```

`generate`, `fetch`, `curate`, and `email` support `--date YYYY-MM-DD` and `--dry`. Dates use your local timezone. Export supports `--dry` or `--dry-run`; previews retain the snapshot for a later import. `curate --dry` still calls the configured AI provider to generate its preview.

### Search your captures

```bash
npx second-brain search "transformer attention"
npx second-brain search "react hooks" --from 2026-01-01 --domain dev.to
npx second-brain search "RLHF" --notes-only        # search daily notes only
npx second-brain search "arxiv" --db-only           # search captures DB only
```

### Capture Claude Code conversations

```bash
npx second-brain capture-conversation --topic "RL training loop" --summary "Discussed PPO vs GRPO..."
```

### Set up hourly automation

On macOS, install the launchd agent. It runs on the hour and catches up after a missed run during sleep. To update an existing agent, rerun the same installer from your active companion directory. [Apple’s launchd scheduling guide](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/ScheduledJobs.html)

```bash
./pipeline/launchd/install.sh
```

On Linux, enable the per-user systemd timer from your login session.

```bash
./pipeline/systemd/install.sh
```

Both schedulers write local notes hourly. If local Ollama is configured, they curate changed material and request the end-of-day summary at 11 p.m. Yesterday's replay is written on the first run at or after 8 a.m. that can process the captured day. Each run also refreshes one older day that was missed or received later captures or passage edits. The runner saves this queue locally, so catch-up continues after restart. If local Ollama is unavailable, the existing lesson stays available. If a stage fails, the runner logs the error, attempts the remaining stages, and reports a failed run to the scheduler. The scheduled pipeline skips page fetching, remote AI, Git hooks, and email. On Linux, use `systemctl --user start second-brain.service` to run once now, `journalctl --user -u second-brain.service` for logs, and `systemctl --user disable --now second-brain.timer` to stop future runs. On macOS, logs are at `~/.second-brain/logs/second-brain.log`.

Each daily note includes:
- AI-curated highlights with topic clusters and [[wikilinks]]
- YAML frontmatter (date, capture counts, top domains, browsers)
- Browsing log grouped by domain with meta descriptions
- Source markers (star for manual saves, history suffix for backfills)

Notes are written atomically. Manual `generate` and `curate` may commit notes to a local Git repository when `"autoCommit": true` is set in the configuration.

## Project Structure

```
second-brain/
  extension/          # Browser extension (WXT + TypeScript)
    components/       #   Storage, types, dwell tracking, blocklist
    entrypoints/      #   Background service worker, popup UI
    tests/            #   Capture, sync, and popup regression tests
  pipeline/           # CLI pipeline (Node.js + TypeScript)
    src/
      ai/             #   LLM provider abstraction, curation prompt, vault scanner
      commands/       #   export, generate, fetch, curate, email, capture-conversation, search
      config/         #   Config reader with Zod validation
      db/             #   SQLite connection, migrations, operations, content table
      extractors/     #   Domain-aware content extraction (arxiv, article, general)
      generators/     #   Markdown engine, frontmatter, meta fetcher, atomic writer
      git/            #   Auto-commit to output repo
      messaging/      #   Chrome Native Messaging protocol
      search/         #   Full-text search across notes and captures
    launchd/          #   macOS launchd agent for hourly automation
    tests/            #   CLI, database, messaging, and note regression tests
  shared/             # Shared Zod schemas and types
    src/
    tests/
```

## Development

```bash
# Run all tests
npm test

# Run tests for a specific workspace
npm test --workspace=extension
npm test --workspace=pipeline

# Type check
npm run type-check --workspaces --if-present

# Build the extension and check pipeline compilation
npm run build
```

## Verification and troubleshooting

- **Local sync unavailable:** rerun setup with the correct extension ID, restart the browser, and click **Sync now**. Captures remain queued in the browser until the native host confirms they are saved.
- **No highlights:** check the selected AI provider. Ollama needs a running local server and the configured model. If you opted in to Claude Code for manual curation, it needs an authenticated CLI. A failed curation preserves the previous highlights.
- **No email:** preview the digest, then check `gws` authentication and the recipient. Email tests mock Gmail; the test suite never sends mail.
- **Custom data location:** `SECOND_BRAIN_DATA_DIR` selects a separate database/config directory for CLI commands and tests. The browser host uses `~/.second-brain` by default.

Automated checks cover framed native-host input in a separate process, database persistence, retries and retention, hourly note regeneration, conversation summaries, popup interactions, and email argument construction. Loading the unpacked extension, visual rendering in Chrome/Comet and Obsidian, real AI generation, and Gmail delivery still require a configured local installation.

## Roadmap

- [x] Phase 1: Browser Extension Foundation
- [x] Phase 2: Data Export Pipeline
- [x] Phase 3: Daily Note Generation
- [x] Phase 4: Content Processing (full page content fetching)
- [x] Phase 5: AI Curation (summaries, topic clustering, wikilinks)
- [x] Phase 6: Automation (hourly launchd scheduling)
- [x] Phase 7: Conversation Capture & Email Delivery
- [x] Daily Replay slideshow with one source-backed lesson, an exercise, and a recall question
- [ ] Verify a fresh macOS install across browser sync, curation, overnight replay, and Obsidian
- [ ] Try the replay with a small group and see which takeaways and prompts they revisit
