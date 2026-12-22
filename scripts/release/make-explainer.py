#!/usr/bin/env python3
"""Build the short "how it works" video for the project page from real extension screenshots.

Usage: make-explainer.py SHOTS_DIR OUTPUT_DIR

SHOTS_DIR holds 1280x720 (page) and 340x600 (popup) screenshots taken in a test browser,
named as in SCENES below. Narration uses eSpeak NG on this computer, so nothing leaves it.
Writes how-it-works.mp4, how-it-works.vtt and how-it-works-poster.png to OUTPUT_DIR.
"""
import shutil
import subprocess
import sys
import wave
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "pipeline" / "video"))
from render import Narrator  # noqa: E402  (shared with the companion's video renderer)

W, H, FPS = 1280, 720, 30
NAVY, WHITE, GOLD, MUTED = "#08112f", "#ffffff", "#ffc35a", "#c3d0ee"
FONT = "DejaVuSans.ttf"
BOLD = "DejaVuSans-Bold.ttf"

# (kind, image or images, narration). Kinds: card, page, popup (popup over a page).
SCENES = [
    ("title", None, "Second Brain. Remember what you read."),
    ("popup", ("01.png", "02.png"), "Reading something worth keeping? Click the brain icon, and press Save this page."),
    ("popup", ("01.png", "03.png"), "That's it. The title, address and a short description stay in your browser."),
    ("page", "04.png", "Later, press play. Your day becomes a recap of under a minute, right in the browser."),
    ("page", "05.png", "Each page you saved gets one screen, with what it was about."),
    ("page", "07.png", "At the end, keep one thing in your own words."),
    ("page", "08.png", "Your notes and pages wait on the dashboard."),
    ("popup", ("01.png", "09.png"), "A few days later, the icon shows a number. A quick quiz on something you saved is ready."),
    ("page", "10.png", "Guess what you remember first."),
    ("page", "11.png", "Then see what the page said, and how close you came."),
    ("page", "13.png", "Lost something? Search the way you remember it."),
    ("privacy", None, "No account. No server. Everything stays in your browser, and you can remove any page."),
    ("end", None, "Second Brain, for Chrome."),
]


def font(name, size):
    return ImageFont.truetype(name, size)


def caption(img, text):
    """A band at the bottom with the narration, so the video works with the sound off."""
    draw = ImageDraw.Draw(img, "RGBA")
    face = font(BOLD, 30)
    words, lines, line = text.split(), [], ""
    for word in words:
        trial = f"{line} {word}".strip()
        if draw.textlength(trial, font=face) > W - 160 and line:
            lines.append(line)
            line = word
        else:
            line = trial
    lines.append(line)
    height = 30 + 42 * len(lines)
    draw.rectangle([0, H - height, W, H], fill=(5, 10, 32, 225))
    for i, text_line in enumerate(lines):
        width = draw.textlength(text_line, font=face)
        draw.text(((W - width) / 2, H - height + 15 + 42 * i), text_line, font=face, fill=WHITE)
    return img


def backdrop():
    img = Image.new("RGB", (W, H), NAVY)
    glow = Image.new("RGB", (W, H), NAVY)
    ImageDraw.Draw(glow).ellipse([W * 0.55, -200, W * 1.2, H * 0.7], fill="#1d3b8a")
    ImageDraw.Draw(glow).ellipse([-250, H * 0.45, W * 0.45, H * 1.4], fill="#3b1d6e")
    return Image.blend(img, glow.filter(ImageFilter.GaussianBlur(140)), 0.9)


def card(kind, logo):
    img = backdrop()
    draw = ImageDraw.Draw(img)
    if kind == "title":
        mark = logo.resize((180, 180))
        img.paste(mark, ((W - 180) // 2, 120), mark)
        for text, face, y, fill in (("Second Brain", font(BOLD, 72), 330, WHITE),
                                    ("Remember what you read.", font(FONT, 38), 425, GOLD)):
            draw.text(((W - draw.textlength(text, font=face)) / 2, y), text, font=face, fill=fill)
    elif kind == "privacy":
        draw.text((140, 150), "Private by design", font=font(BOLD, 60), fill=WHITE)
        for i, line in enumerate(("No account, no server", "Pages stay in this browser",
                                  "Narration uses voices on your computer", "Remove any page, any time")):
            draw.text((150, 270 + 62 * i), "✓  " + line, font=font(FONT, 38), fill=MUTED if i % 2 else WHITE)
    else:
        mark = logo.resize((140, 140))
        img.paste(mark, ((W - 140) // 2, 130), mark)
        for text, face, y, fill in (("Second Brain", font(BOLD, 64), 300, WHITE),
                                    ("Free for Chrome", font(FONT, 36), 390, GOLD),
                                    ("learnablelabs.github.io/second-brain", font(FONT, 30), 450, MUTED)):
            draw.text(((W - draw.textlength(text, font=face)) / 2, y), text, font=face, fill=fill)
    return img


def popup_over(page, popup):
    """The popup as it appears under the toolbar icon, over the page you are reading."""
    img = page.convert("RGB").copy()
    shade = Image.new("RGB", img.size, "#000000")
    img = Image.blend(img, shade, 0.25)
    pop = popup.convert("RGB")
    x, y = W - pop.width - 60, 14
    shadow = Image.new("RGBA", (pop.width + 40, pop.height + 40), (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([20, 20, pop.width + 20, pop.height + 20], 16, fill=(0, 0, 0, 160))
    img.paste(shadow.filter(ImageFilter.GaussianBlur(12)), (x - 20, y - 14), shadow.filter(ImageFilter.GaussianBlur(12)))
    mask = Image.new("L", pop.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, pop.width, pop.height], 14, fill=255)
    scale = min(1.0, (H - 40) / pop.height)
    if scale < 1:
        pop = pop.resize((int(pop.width * scale), int(pop.height * scale)))
        mask = mask.resize(pop.size)
    img.paste(pop, (x, y), mask)
    return img


def stamp(seconds):
    return f"{int(seconds // 3600):02}:{int(seconds % 3600 // 60):02}:{seconds % 60:06.3f}"


def main():
    shots, out = Path(sys.argv[1]), Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    ffmpeg = shutil.which("ffmpeg") or sys.exit("ffmpeg is needed")
    logo = Image.open(ROOT / "extension" / "public" / "logo.png").convert("RGBA")
    narrator = Narrator()
    narrator.library.espeak_SetParameter(1, 150, 0)  # words per minute: calm, clear
    with TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        audio, cues, listing, clock = bytearray(), [], [], 0.0
        silence = lambda s: bytes(int(narrator.rate * s) * 2)  # noqa: E731
        for index, (kind, source, text) in enumerate(SCENES):
            if kind in ("title", "privacy", "end"):
                frame = card(kind, logo)
            elif kind == "popup":
                frame = popup_over(Image.open(shots / source[0]), Image.open(shots / source[1]))
            else:
                frame = Image.open(shots / source).convert("RGB").resize((W, H))
            frame = caption(frame, text)
            path = tmp / f"{index:02}.png"
            frame.save(path)
            if index == 0:
                frame.save(out / "how-it-works-poster.png")
            speech = narrator.speak(text)
            lead, tail = 0.35, 0.65
            seconds = lead + len(speech) / 2 / narrator.rate + tail
            audio += silence(lead) + speech + silence(tail)
            # Keep the audio exactly in step with the frames.
            audio = audio[: int((clock + seconds) * narrator.rate) * 2]
            audio += bytes(int((clock + seconds) * narrator.rate) * 2 - len(audio))
            cues.append((clock, clock + seconds, text))
            listing.append(f"file '{path}'\nduration {seconds:.3f}\n")
            clock += seconds
        listing.append(f"file '{tmp / f'{len(SCENES) - 1:02}.png'}'\n")
        (tmp / "list.txt").write_text("".join(listing))
        with wave.open(str(tmp / "voice.wav"), "wb") as wav:
            wav.setnchannels(1)
            wav.setsampwidth(2)
            wav.setframerate(narrator.rate)
            wav.writeframes(bytes(audio))
        subprocess.run([ffmpeg, "-y", "-loglevel", "error", "-f", "concat", "-safe", "0", "-i", str(tmp / "list.txt"),
                        "-i", str(tmp / "voice.wav"), "-vf", f"fps={FPS},format=yuv420p", "-c:v", "libx264",
                        "-preset", "slow", "-crf", "24", "-tune", "stillimage", "-c:a", "aac", "-b:a", "96k",
                        "-movflags", "+faststart", "-shortest", str(out / "how-it-works.mp4")], check=True)
    vtt = ["WEBVTT", ""] + [f"{stamp(a)} --> {stamp(b)}\n{text}\n" for a, b, text in cues]
    (out / "how-it-works.vtt").write_text("\n".join(vtt))
    print(f"{clock:.1f} seconds, {len(SCENES)} scenes")


if __name__ == "__main__":
    main()
