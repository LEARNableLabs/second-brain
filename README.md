<p align="center">
  <img src="assets/second_brain_logo.png" alt="Second Brain logo" width="160">
</p>

# Second Brain

Second Brain helps you remember what you read online. It saves pages from your browser, turns them into daily notes, and picks one idea a day for a short lesson.

See the [project page](https://learnablelabs.github.io/second-brain/) for a one-minute video of how it works.

## The Chrome extension on its own

Install the extension and you can start straight away, with no account and no other software:

1. Click the brain in the toolbar and choose **Save this page**.
2. Choose **Play today’s recap**. Your saved pages become a recap of under a minute that plays in the browser.
3. Write down one thing to keep. The dashboard keeps every day as cards you can search, and older pages come back so you can test yourself.

Pages, shorts and notes stay in the browser. The desktop companion below is optional and adds daily Obsidian notes and longer videos.

## How it works

1. **Save.** Click **Save this page** in the browser extension, or turn on automatic capture.
2. **Collect.** A companion app on your computer stores your captures and writes a daily [Obsidian](https://obsidian.md) note.
3. **Learn.** Daily Replay turns one idea into a lesson of about five minutes, with an example and a recall question. You can watch it as a video.

Captures are stored on your own devices. AI is optional, and scheduled runs only use a local [Ollama](https://ollama.com) model.

## Get started

You need [Node.js](https://nodejs.org/) 24 and Chrome, Edge, or Chromium on macOS or Linux. Comet works on macOS.

```bash
git clone https://github.com/LEARNableLabs/second-brain.git
cd second-brain
./setup.sh
```

1. Open your browser’s Extensions page (`chrome://extensions` in Chrome or `edge://extensions` in Edge) and turn on **Developer Mode**.
2. Click **Load unpacked** and choose `extension/.output/chrome-mv3`.
3. Replace `YOUR_EXTENSION_ID` with the ID shown for Second Brain. For other browsers, replace `chrome` with `edge`, `chromium`, or `comet` (macOS only).

   ```bash
   ./pipeline/manifests/install-host.sh YOUR_EXTENSION_ID chrome
   ```

4. Restart the browser and click **Sync now** in the extension popup.

To see a lesson first, open **More** in the popup and choose **Try the five-minute sample**.

## Everyday commands

```bash
npx second-brain generate            # write today's note
npx second-brain search "heat maps"  # search your captures and notes
npx second-brain recap               # create yesterday's Daily Replay
npx second-brain doctor              # check the video tools
```

## Where your files live

| What | Location |
| --- | --- |
| Captures and settings | `~/.second-brain/` |
| Daily notes | `~/Documents/Obsidian/second-brain/` |
| Replays and videos | `recaps/` inside the notes folder |

## Status

The browser extension and desktop companion run from source. The iPhone and Android apps are still being tested.

## Learn more

- [Full guide](docs/guide.md): hourly automation, video setup, configuration, backups, and troubleshooting
- [Privacy policy draft](docs/privacy/privacy.html)
- [Release status](docs/release-readiness.md)
- Phone apps: [Android](mobile/android/) and [iPhone](mobile/ios/)

To work on the code, run `npm test` and `npm run build`.
