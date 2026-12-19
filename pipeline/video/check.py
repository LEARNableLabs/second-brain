"""Check the dependencies used by the local replay renderer."""

import argparse
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import wave


def check(formats):
    try:
        from render import BOLD, SANS, SERIF, Image, ImageFont, Narrator, encode, encode_mp4
    except ModuleNotFoundError as error:
        if error.name != "PIL":
            raise
        return dict.fromkeys(formats, "Install Pillow for the companion’s Python interpreter.")

    try:
        voice = Narrator()
        narration = voice.speak("Daily Replay video check.")
        if not narration:
            raise RuntimeError("Narration produced no audio")
    except (OSError, RuntimeError):
        return dict.fromkeys(formats, "Install eSpeak NG and its English voice data for local narration.")

    try:
        for font in (SANS, BOLD, SERIF):
            ImageFont.truetype(font, 22)
    except OSError:
        return dict.fromkeys(formats, "Install DejaVu Sans and DejaVu Serif for replay text and captions.")

    results = {}
    with tempfile.TemporaryDirectory(prefix="second-brain-video-check-") as temporary:
        directory = Path(temporary)
        Image.new("RGB", (384, 216), "#302b46").save(directory / "00000.png")
        audio = directory / "speech.wav"
        with wave.open(str(audio), "wb") as file:
            file.setparams((1, 2, voice.rate, 0, "NONE", "not compressed"))
            file.writeframes(narration)

        if "webm" in formats:
            try:
                target = directory / "check.webm"
                encode(directory, audio, target, 1, True)
                if target.stat().st_size <= 0:
                    raise OSError("Empty video")
                results["webm"] = None
            except (OSError, subprocess.CalledProcessError):
                results["webm"] = "Install GStreamer with the VP9, Vorbis, WebM, and PNG plugins for browser video."
        if "mp4" in formats:
            ffmpeg = shutil.which("ffmpeg")
            if not ffmpeg:
                results["mp4"] = "Install FFmpeg to export a phone replay."
            else:
                try:
                    target = directory / "check.mp4"
                    encode_mp4(ffmpeg, directory, audio, target, 1)
                    if target.stat().st_size <= 0:
                        raise OSError("Empty video")
                    results["mp4"] = None
                except (OSError, subprocess.CalledProcessError):
                    results["mp4"] = "Install an FFmpeg build with H.264 (libx264) and AAC for phone export."
    return results


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--format", choices=("webm", "mp4"))
    args = parser.parse_args()
    print(json.dumps(check([args.format] if args.format else ["webm", "mp4"])))
