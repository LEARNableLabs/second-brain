#!/usr/bin/env python3
"""Render a narrated storyboard to WebM or MP4 with WebVTT captions."""

import argparse
import ctypes
from ctypes.util import find_library
import html
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
from tempfile import TemporaryDirectory
import wave

from PIL import Image, ImageDraw, ImageFont


WIDTH, HEIGHT = 960, 540
CAPTION_HEIGHT = 96
CAPTION_WIDTH = WIDTH - 92
CAPTION_TEXT_HEIGHT = CAPTION_HEIGHT - 22
CAPTION_MAX_SIZE = 32
CAPTION_MIN_SIZE = 26
LINE_SPACING = 5
CLAUSE_BREAK = re.compile(r"(?<=[.!?,;:…]) ")
WHITE, MUTED = "#fff4e8", "#cbbcd7"
WARM, COOL = "#ffc488", "#8edcd1"
SANS = "DejaVuSans.ttf"
BOLD = "DejaVuSans-Bold.ttf"
SERIF = "DejaVuSerif.ttf"


class Narrator:
    """Use eSpeak NG's synchronous PCM output, with no network service."""

    def __init__(self):
        library = os.environ.get("SECOND_BRAIN_ESPEAK_LIBRARY") or find_library("espeak-ng")
        if not library:
            raise RuntimeError("Install libespeak-ng and its voice data to render narration.")
        self.library = ctypes.CDLL(library)
        self.rate = self.library.espeak_Initialize(2, 0, None, 0)
        if self.rate <= 0 or self.library.espeak_SetVoiceByName(b"en-us"):
            raise RuntimeError("Could not initialize the eSpeak NG English voice.")
        self.samples = []

        @ctypes.CFUNCTYPE(ctypes.c_int, ctypes.POINTER(ctypes.c_short), ctypes.c_int, ctypes.c_void_p)
        def collect(samples, count, _):
            if samples and count:
                self.samples.append(ctypes.string_at(samples, 2 * count))
            return 0

        self.callback = collect
        self.library.espeak_SetSynthCallback(self.callback)
        self.library.espeak_Synth.argtypes = [
            ctypes.c_char_p, ctypes.c_size_t, ctypes.c_uint, ctypes.c_int,
            ctypes.c_uint, ctypes.c_uint, ctypes.c_void_p, ctypes.c_void_p,
        ]

    def speak(self, text):
        self.samples.clear()
        data = text.encode()
        if self.library.espeak_Synth(data, len(data) + 1, 0, 1, 0, 1, None, None):
            raise RuntimeError("eSpeak NG could not synthesize narration.")
        return b"".join(self.samples)


def timestamp(seconds):
    mins, ms = divmod(round(seconds * 1000), 60_000)
    hours, mins = divmod(mins, 60)
    return f"{hours:02}:{mins:02}:{ms // 1000:02}.{ms % 1000:03}"


def make_timeline(story, audio_path, captions_path, mobile=False):
    voice = Narrator()
    scenes = story["scenes"]
    speech = [[[line] for line in scene["speech"]] for scene in scenes]
    if mobile:
        draw = ImageDraw.Draw(Image.new("RGB", (1, 1)))
        face = ImageFont.truetype(SANS, CAPTION_MIN_SIZE)
        speech = [[mobile_caption_parts(line, draw, face) for line in scene["speech"]] for scene in scenes]
    target_duration = story.get("duration")
    pauses = [int(scene.get("pause", 0) * voice.rate) for scene in scenes]
    pause_samples = sum(pauses)
    sentence_gap = int(.24 * voice.rate)

    for words_per_minute in range(145, 201, 5):
        voice.library.espeak_SetParameter(1, words_per_minute, 0)
        narration = [[[(line, voice.speak(line)) for line in sentence] for sentence in scene] for scene in speech]
        spoken = sum(sum(len(pcm) // 2 for _, pcm in sentence) + sentence_gap
                     for scene in narration for sentence in scene)
        natural = math.ceil((spoken + pause_samples) / voice.rate + 1.75 * len(scenes)) * voice.rate
        total = (target_duration * voice.rate if target_duration is not None else
                 max(natural, story.get("minimumDuration", 0) * voice.rate))
        spare = total - spoken - pause_samples
        if spare >= len(scenes) * voice.rate:
            break
    else:
        raise ValueError("Narration and practice pauses exceed the requested video duration.")
    if total > 600 * voice.rate:
        raise ValueError("A video storyboard cannot run longer than ten minutes.")

    # Any time added to reach the minimum belongs to the learner's activities.
    activities = [index for index, scene in enumerate(scenes) if scene.get("timer")]
    if target_duration is None and total > natural and activities:
        extra, extra_samples = divmod(total - natural, len(activities))
        for turn, index in enumerate(activities):
            pauses[index] += extra + (1 if turn < extra_samples else 0)
        spare = natural - spoken - pause_samples
    hold, remainder = divmod(spare, len(scenes))
    marks, cues_with_text, captions, cursor = [], [], ["WEBVTT", ""], 0

    def add_caption(start, end, line):
        text = " ".join(line.split())
        cues_with_text.append((start / voice.rate, end / voice.rate, text))
        captions.extend([
            f"{timestamp(start / voice.rate)} --> {timestamp(end / voice.rate)}",
            html.escape(text, quote=False), "",
        ])

    with wave.open(str(audio_path), "wb") as audio:
        audio.setparams((1, 2, voice.rate, 0, "NONE", "not compressed"))
        for index, (scene, group) in enumerate(zip(scenes, narration)):
            start, cues = cursor, []
            for sentence in group:
                # Artwork keeps one cue per original line when a phone caption needs several parts.
                cues.append(cursor / voice.rate)
                for line, pcm in sentence:
                    audio.writeframes(pcm)
                    end = cursor + len(pcm) // 2
                    add_caption(cursor, end, line)
                    cursor = end
                audio.writeframes(b"\0" * (2 * sentence_gap))
                cursor += sentence_gap
            speech_end = cursor
            pause = pauses[index]
            silence = pause + hold + (1 if index < remainder else 0)
            timer = scene.get("timer")
            if timer and pause:
                label = timer if isinstance(timer, str) else "Practice time"
                add_caption(cursor, cursor + pause, f"[{label}]")
            audio.writeframes(b"\0" * (2 * silence))
            cursor += silence
            marks.append((start / voice.rate, speech_end / voice.rate, cursor / voice.rate, cues, pause / voice.rate))
    chapters = [
        {"start": round(mark[0], 3), "title": " ".join(scene.get("title", "").split())[:140]}
        for scene, mark in zip(scenes, marks)
    ]
    if len(chapters) > 1 and all(chapter["title"] for chapter in chapters):
        # Keep this a valid WebVTT comment, even for user-supplied chapter titles.
        metadata = json.dumps(chapters).replace("&", "\\u0026").replace("<", "\\u003c").replace(">", "\\u003e")
        captions.extend(["", "NOTE Second Brain chapters", metadata, ""])
    captions_path.write_text("\n".join(captions), encoding="utf-8")
    return marks, cues_with_text


def wrap(draw, words, face, width, break_words=False):
    rows = [""]
    for word in words.split():
        if break_words and draw.textlength(word, font=face) > width:
            if rows[-1]:
                rows.append("")
            for character in word:
                candidate = rows[-1] + character
                if rows[-1] and draw.textlength(candidate, font=face) > width:
                    rows.append(character)
                else:
                    rows[-1] = candidate
            continue
        candidate = f"{rows[-1]} {word}".strip()
        if rows[-1] and draw.textlength(candidate, font=face) > width:
            rows.append(word)
        else:
            rows[-1] = candidate
    return "\n".join(rows)


def mobile_caption_parts(text, draw, face):
    def fits(caption):
        lines = wrap(draw, caption, face, CAPTION_WIDTH)
        left, _, right, bottom = draw.multiline_textbbox((0, 0), lines, font=face, spacing=LINE_SPACING)
        return right - left <= CAPTION_WIDTH and bottom <= CAPTION_TEXT_HEIGHT

    remaining = " ".join(text.split())
    parts = []
    while remaining:
        low, high = 1, len(remaining)
        while low < high:
            middle = (low + high + 1) // 2
            if fits(remaining[:middle]):
                low = middle
            else:
                high = middle - 1
        end = low
        if end < len(remaining) and remaining[end] != " ":
            last_space = remaining.rfind(" ", 0, end)
            if last_space > 0:
                end = last_space
        if end < len(remaining) and remaining[end] == " ":
            tail = remaining[end:].split(maxsplit=2)
            if len(tail) < 3:
                # Move a short tail to a clause break, or give it enough words to be read in context.
                balanced = len(remaining[:end].rsplit(" ", 5 - len(tail))[0])
                if balanced >= end // 2 and balanced > 0:
                    clauses = list(CLAUSE_BREAK.finditer(remaining, end // 2, balanced + 1))
                    for boundary in [*(match.start() for match in reversed(clauses)), balanced]:
                        if fits(remaining[boundary + 1:]):
                            end = boundary
                            break
        parts.append(remaining[:end].rstrip())
        remaining = remaining[end:].lstrip()
    return parts


def fit_text(draw, text, font, max_size, min_size, width, height, break_words=False):
    text = " ".join(text.split())
    for size in range(max_size, min_size - 1, -2):
        face = ImageFont.truetype(font, size)
        lines = wrap(draw, text, face, width, break_words)
        left, _, right, bottom = draw.multiline_textbbox((0, 0), lines, font=face, spacing=LINE_SPACING)
        if right - left <= width and bottom <= height:
            return face, lines

    def fits(count):
        short = wrap(draw, text[:count].rstrip() + "…", face, width, break_words)
        left, _, right, bottom = draw.multiline_textbbox((0, 0), short, font=face, spacing=LINE_SPACING)
        return short if right - left <= width and bottom <= height else None

    # Keep the card readable when narration contains more text than can fit.
    low, high = 0, len(text)
    result = "…"
    while low <= high:
        middle = (low + high) // 2
        candidate = fits(middle)
        if candidate is None:
            high = middle - 1
        else:
            result = candidate
            low = middle + 1
    return face, result


def route(draw, points, progress, color):
    lengths = [math.dist(start, end) for start, end in zip(points, points[1:])]
    remaining = sum(lengths) * progress
    for length, start, end in zip(lengths, points, points[1:]):
        fraction = min(1, remaining / length)
        next_point = tuple(a + (b - a) * fraction for a, b in zip(start, end))
        draw.line([start, next_point], fill=color, width=7)
        remaining -= length
        if remaining <= 0:
            break


def surface_gap(draw, values, stage, progress):
    heading = ImageFont.truetype(BOLD, 19)
    label = ImageFont.truetype(SANS, 19)
    number = ImageFont.truetype(BOLD, 24)
    x0, x1 = 300, 790
    maximum = 50
    draw.rounded_rectangle((53, 166, 907, 373), radius=20, fill="#302b46")
    draw.text((74, 182), "SURFACE TEMPERATURE", fill=WARM, font=heading)
    draw.text((884, 182), "Illustrative values", fill=MUTED, font=label, anchor="rt")
    for name, value, y, color in zip(("Parking lot", "Park"), values, (225, 275), (WARM, COOL)):
        draw.text((74, y), name, fill=WHITE, font=label, anchor="lm")
        draw.rounded_rectangle((x0, y - 9, x1, y + 9), radius=8, fill="#524765")
        end = x0 + (x1 - x0) * value * progress / maximum
        if end > x0:
            draw.rounded_rectangle((x0, y - 9, end, y + 9), radius=8, fill=color)
        if progress == 1:
            draw.text((end + 10, y), f"{value}°C", fill=WHITE, font=number, anchor="lm")

    draw.line((x0, 307, x1, 307), fill=MUTED, width=1)
    for value in range(0, maximum + 1, 10):
        x = x0 + (x1 - x0) * value / maximum
        draw.line((x, 307, x, 312), fill=MUTED, width=1)
        draw.text((x, 315), str(value), fill=MUTED, font=label, anchor="mt")
    if stage >= 2:
        left, right = sorted(x0 + (x1 - x0) * value / maximum for value in values)
        draw.line((left, 347, left, 354, right, 354, right, 347), fill=WHITE, width=2)
        draw.text((right + 10, 354), f"{abs(values[0] - values[1])}°C gap", fill=WHITE, font=heading, anchor="lm")

    if stage >= 3:
        draw.rounded_rectangle((53, 383, 907, 479), radius=20, fill="#302b46")
        draw.text((74, 397), "AIR TEMPERATURE", fill=COOL, font=heading)
        draw.text((884, 397), "Needs separate readings", fill=MUTED, font=label, anchor="rt")
        for x, name in ((74, "Parking lot"), (489, "Park")):
            draw.rounded_rectangle((x, 429, x + 395, 465), radius=8, fill="#1b192f")
            draw.text((x + 14, 447), name, fill=WHITE, font=label, anchor="lm")
            draw.text((x + 378, 447), "?", fill=COOL, font=number, anchor="rm")


def worked_steps(draw, panels, shown, progress):
    top, bottom, track_y = 219, 398, 172
    left, right = 79, 881
    positions = [left + (right - left) * index / (len(panels) - 1) for index in range(len(panels))]
    draw.line((left, track_y, right, track_y), fill="#524765", width=4)
    active = shown - 1
    if active > 0:
        start, end = positions[active - 1:active + 1]
        # Reveal the connection from the previous step while the next line begins.
        endpoint = start + (end - start) * (1 - (1 - progress) ** 2)
        draw.line((left, track_y, endpoint, track_y), fill=COOL, width=4)
    number_font = ImageFont.truetype(BOLD, 17)
    for index, x in enumerate(positions):
        selected = index == active
        reached = index <= active
        color, ink = (WARM, "#1b192f") if selected else ("#302b46", COOL if reached else MUTED)
        draw.ellipse((x - 16, track_y - 16, x + 16, track_y + 16), fill=color,
                     outline=WARM if selected else COOL if reached else "#635672", width=2)
        draw.text((x, track_y), str(index + 1), fill=ink, font=number_font, anchor="mm")
    if not shown:
        return
    panel = panels[active]
    draw.rounded_rectangle((53, top, 907, bottom), radius=20, fill="#302b46")
    draw.text((77, top + 19), panel["label"], fill=WARM, font=ImageFont.truetype(BOLD, 20))
    face, body = fit_text(draw, panel["text"], SANS, 36, 22, 806, bottom - top - 65, break_words=True)
    draw.multiline_text((77, top + 49), body, fill=WHITE, font=face, spacing=5)


def count_ratio(draw, ratio, progress):
    part = ratio["part"]
    whole = ratio["whole"]
    equation = ImageFont.truetype(BOLD, 43)
    draw.rounded_rectangle((53, 169, 907, 399), radius=20, fill="#302b46")
    part_face, part_text = fit_text(draw, f'{part:,} {ratio["partLabel"]}', BOLD, 25, 16, 380, 48)
    whole_face, whole_text = fit_text(draw, f'{whole:,} {ratio["wholeLabel"]}', BOLD, 25, 16, 380, 48)
    draw.multiline_text((78, 219), part_text, fill=COOL, font=part_face, anchor="lm")
    draw.multiline_text((882, 219), whole_text, fill=WHITE, font=whole_face, anchor="rm", align="right")
    left, right = 78, 882
    draw.rounded_rectangle((left, 262, right, 286), radius=10, fill="#524765")
    filled = round((right - left) * part / whole * progress)
    if filled:
        draw.rounded_rectangle((left, 262, left + filled, 286), radius=10, fill=COOL)
    if progress == 1:
        percent = ratio["percent"]
        draw.text((480, 338), f"{part:,} ÷ {whole:,} = {percent:g}%", fill=WHITE, font=equation, anchor="mm")


def day_overview(draw, panels, shown, progress):
    if not shown:
        return
    if shown == len(panels):
        focus = panels[-1]
        draw.rounded_rectangle((53, 187, 907, 350), radius=20, fill="#302b46")
        if progress > 0:
            draw.line((77, 333, 77 + round(806 * progress), 333), fill=WARM, width=4)
        draw.text((77, 207), focus["label"], fill=WARM, font=ImageFont.truetype(BOLD, 20))
        face, title = fit_text(draw, focus["text"], SERIF, 44, 24, 806, 84, break_words=True)
        draw.multiline_text((77, 238), title, fill=WHITE, font=face, spacing=5)
        return

    count = panels[0]
    right_edge = 321 if len(panels) > 2 else 907
    draw.rounded_rectangle((53, 187, right_edge, 350), radius=20, fill="#302b46")
    face, number = fit_text(draw, count["text"], BOLD, 100, 42, right_edge - 48, 100)
    draw.text((77, 196), number, fill=WARM, font=face)
    draw.text((77, 310), count["label"], fill=WHITE, font=ImageFont.truetype(BOLD, 18))

    for index, example in enumerate(panels[1:shown]):
        top = 187 + index * 84
        draw.rounded_rectangle((339, top, 907, top + 79), radius=16, fill="#302b46")
        draw.line((354, top + 16, 354, top + 61), fill=COOL, width=3)
        face, domain = fit_text(draw, example["label"], BOLD, 17, 15, 518, 20, break_words=True)
        draw.multiline_text((366, top + 10), domain, fill=COOL, font=face, spacing=4)
        face, title = fit_text(draw, example["text"], SANS, 25, 18, 518, 45, break_words=True)
        draw.multiline_text((366, top + 31), title, fill=WHITE, font=face, spacing=4)


def artwork(scene, index, total, panels, progress, remaining, pause, ratio_progress=None):
    canvas = Image.new("RGB", (WIDTH, HEIGHT), "#1b192f")
    draw = ImageDraw.Draw(canvas)
    label_font = ImageFont.truetype(BOLD, 21)
    title_font, title = fit_text(draw, scene["title"], SERIF, 58, 32, 854, 106)
    draw.text((53, 36), scene["label"], fill=MUTED, font=label_font)
    draw.multiline_text((50, 72), title, fill=WHITE, font=title_font, spacing=5)
    diagram = scene.get("diagram")
    prompt_panel = scene.get("pausePanel") if panels == len(scene["panels"]) else None
    prompt_text = None
    prompt_top, prompt_bottom = 164, 405
    if prompt_panel:
        prompt_text = fit_text(draw, prompt_panel["text"], SANS, 32, 22, 814, prompt_bottom - prompt_top - 72,
                               break_words=True)
        if "".join(prompt_text[1].split()) != "".join(prompt_panel["text"].split()):
            prompt_panel = None
            prompt_text = None
    visible_panels = [prompt_panel] if prompt_panel else scene["panels"]
    cards = visible_panels[:panels] if prompt_panel or diagram not in ("surface_gap", "worked_steps", "day_overview") else []
    top = 190
    width, bottom = (854, 396) if len(visible_panels) == 1 else (408, 350)
    if prompt_panel:
        top, bottom = prompt_top, prompt_bottom
    for panel_index, panel in enumerate(cards):
        x = 53 + 446 * panel_index
        accent = (WARM, COOL)[panel_index]
        draw.rounded_rectangle((x, top, x + width, bottom), radius=20, fill="#302b46")
        face, label = fit_text(draw, panel["label"], BOLD, 21, 17, width - 40, 30)
        draw.text((x + 20, top + 20), label, fill=accent, font=face)
        if "items" in panel:
            for item_index, item in enumerate(panel["items"]):
                y = 244 + 46 * item_index
                draw.ellipse((x + 20, y + 8, x + 26, y + 14), fill=accent)
                face, body = fit_text(draw, item, SANS, 24, 18, width - 55, 42)
                draw.multiline_text((x + 35, y), body, fill=WHITE, font=face, spacing=4)
        else:
            face, body = prompt_text or fit_text(draw, panel["text"], SANS, 32, 22, width - 40, bottom - top - 72)
            draw.multiline_text((x + 20, top + 54), body, fill=WHITE, font=face, spacing=5)

    if diagram == "surface_gap":
        surface_gap(draw, scene["surface"], panels, progress)
    if diagram == "worked_steps" and prompt_panel is None:
        if ratio_progress is None:
            worked_steps(draw, scene["panels"], panels, progress)
        else:
            count_ratio(draw, scene["countRatio"], ratio_progress)
    if diagram == "day_overview":
        day_overview(draw, scene["panels"], panels, progress)

    if diagram == "routes":
        route(draw, [(96, 425), (340, 393), (870, 425)], progress, WARM)
        route(draw, [(96, 425), (322, 468), (655, 468), (870, 425)], progress, COOL)
        for x in (96, 870):
            draw.ellipse((x - 7, 418, x + 7, 432), fill=WHITE)

    if diagram == "measurements":
        draw.line((85, 454, 875, 454), fill=MUTED, width=2)
        if panels >= 1:
            draw.line((128, 454, 402, 454), fill=WARM, width=8)
            draw.ellipse((241, 442, 265, 466), fill=WARM)
        if panels >= 2:
            draw.line((706, 454, 706, 407), fill=COOL, width=2)
            draw.ellipse((694, 395, 718, 419), fill=COOL)

    timer = scene.get("timer")
    timer_label = timer if isinstance(timer, str) else "Practice time"
    footer = scene.get("note", "") if remaining is None else f"{timer_label}  ·  {remaining} s"
    footer_y = 416 if len(scene["panels"]) == 1 or diagram == "worked_steps" else 365
    if diagram == "surface_gap":
        if remaining is not None:
            draw.text((907, 36), footer, fill=MUTED, font=label_font, anchor="ra")
    else:
        draw.text((53, footer_y), footer, fill=MUTED, font=label_font)
    if remaining is not None and isinstance(timer, str) and diagram != "surface_gap":
        width = 854 * min(1, remaining / pause)
        draw.rounded_rectangle((53, footer_y + 36, 907, footer_y + 44), radius=4, fill="#524765")
        draw.rounded_rectangle((53, footer_y + 36, 53 + width, footer_y + 44), radius=4, fill=WARM)
    draw.line((53, 501, 907, 501), fill="#524765", width=3)
    draw.line((53, 501, 53 + 854 * (index + 1) / total, 501), fill=COOL, width=3)
    return canvas


def add_caption_band(frame, caption):
    canvas = Image.new("RGB", (WIDTH, HEIGHT + CAPTION_HEIGHT), "#111019")
    canvas.paste(frame, (0, 0))
    if caption:
        draw = ImageDraw.Draw(canvas)
        face, text = fit_text(draw, caption, SANS, CAPTION_MAX_SIZE, CAPTION_MIN_SIZE, CAPTION_WIDTH, CAPTION_TEXT_HEIGHT)
        draw.multiline_text((WIDTH / 2, HEIGHT + 9), text, fill=WHITE, font=face, spacing=LINE_SPACING,
                            anchor="ma", align="center")
    return canvas


def render_frames(story, marks, directory, preview, burned_cues=None):
    fps = 1 if preview else 8
    frame = 0
    active_cue = 0
    scenes = story["scenes"]
    for index, (scene, (start, speech_end, end, cues, pause)) in enumerate(zip(scenes, marks)):
        stills = {}
        diagram = scene.get("diagram")
        ratio = scene.get("countRatio")
        ratio_start = cues[ratio["cue"]] if ratio else None
        cue_limit = 3 if diagram == "surface_gap" else 2
        panel_cues = [cues[cue] for cue in scene["panelCues"]] if "panelCues" in scene else cues[:cue_limit]
        animated = diagram in ("routes", "surface_gap")
        while frame < round(end * fps):
            now = frame / fps
            panels = sum(now >= cue for cue in panel_cues)
            animation = min(16, max(0, round((now - start) * 8))) if animated else 16
            if diagram == "worked_steps" and panels > 1:
                animation = min(16, max(0, round((now - panel_cues[panels - 1]) * 24)))
            if diagram == "day_overview" and panels == len(scene["panels"]):
                animation = min(16, max(0, round((now - panel_cues[-1]) * 16)))
            remaining = math.ceil(speech_end + pause - now) if scene.get("timer") and speech_end <= now < speech_end + pause else None
            ratio_progress = min(16, round((now - ratio_start) * 12)) if ratio_start is not None and now >= ratio_start else None
            caption = None
            if burned_cues is not None:
                while active_cue < len(burned_cues) and burned_cues[active_cue][1] <= now:
                    active_cue += 1
                if active_cue < len(burned_cues) and burned_cues[active_cue][0] <= now:
                    caption = burned_cues[active_cue][2]
            key = panels, animation, remaining, caption, ratio_progress
            if key not in stills:
                canvas = artwork(scene, index, len(scenes), panels, animation / 16, remaining, pause,
                                 ratio_progress / 16 if ratio_progress is not None else None)
                if burned_cues is not None:
                    canvas = add_caption_band(canvas, caption)
                if preview:
                    size = (384, 254) if burned_cues is not None else (384, 216)
                    canvas = canvas.resize(size, Image.Resampling.LANCZOS)
                still_path = directory / f"still-{index}-{len(stills)}.png"
                canvas.save(still_path)
                stills[key] = still_path
            os.link(stills[key], directory / f"{frame:05}.png")
            frame += 1
    return fps


def encode(frames, audio_path, destination, fps, preview):
    video_flags = [
        "vp9enc", "deadline=1", "cpu-used=7", "end-usage=cq",
        f"cq-level={47 if preview else 24}", f"keyframe-max-dist={fps * 30}",
    ]
    # The GStreamer Opus stream starts before zero, which prevents Chrome from seeking in local WebM files.
    audio_flags = ["vorbisenc", f"quality={0.1 if preview else 0.3}"]
    subprocess.run([
        "gst-launch-1.0", "-q", "webmmux", "name=mux", "!", "filesink", f"location={destination}",
        "multifilesrc", f"location={frames}/%05d.png", f"caps=image/png,framerate={fps}/1",
        "!", "pngdec", "!", "videoconvert", "!", "video/x-raw,format=I420", "!", *video_flags,
        "!", "queue", "!", "mux.",
        "filesrc", f"location={audio_path}", "!", "wavparse", "!", "audioconvert", "!",
        "audioresample", "!", *audio_flags, "!", "queue", "!", "mux.",
    ], check=True)


def write_mp4_chapters(file, scenes, marks, fps):
    lines = [";FFMETADATA1"]
    for scene, (start, _, end, _, _) in zip(scenes, marks):
        title = " ".join(scene["title"].split())[:140]
        for character in "\\=;#":
            title = title.replace(character, "\\" + character)
        # Match the cuts in the actual frame sequence.
        first = round(round(start * fps) * 1000 / fps)
        last = round(round(end * fps) * 1000 / fps)
        lines.extend(("[CHAPTER]", "TIMEBASE=1/1000", f"START={first}", f"END={last}", "title=" + title))
    file.write_text("\n".join(lines) + "\n", encoding="utf-8")


def encode_mp4(ffmpeg, frames, audio_path, destination, fps, chapters=None):
    chapter_input = ["-f", "ffmetadata", "-i", str(chapters), "-map_chapters", "2"] if chapters else []
    chapter_keyframes = ["-force_key_frames", "chapters"] if chapters else []
    subprocess.run([
        ffmpeg, "-nostdin", "-n", "-hide_banner", "-loglevel", "error",
        "-framerate", str(fps), "-i", str(frames / "%05d.png"), "-i", str(audio_path), *chapter_input,
        "-map", "0:v:0", "-map", "1:a:0",
        "-c:v", "libx264", "-profile:v", "main", "-pix_fmt", "yuv420p", "-preset", "fast",
        "-crf", "20", "-maxrate", "520k", "-bufsize", "1040k", *chapter_keyframes,
        "-c:a", "aac", "-b:a", "64k", "-ac", "1", "-ar", "48000",
        "-movflags", "+faststart", str(destination),
    ], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("storyboard", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--preview", action="store_true", help="Render a compact version for chat.")
    parser.add_argument("--managed-workdir", action="store_true", help="Keep scratch files beside the staged output.")
    args = parser.parse_args()
    mobile = args.output.suffix.lower() == ".mp4"
    ffmpeg = shutil.which("ffmpeg") if mobile else None
    if mobile and not ffmpeg:
        parser.error("MP4 export requires FFmpeg with libx264 and AAC on PATH.")
    story = json.loads(args.storyboard.read_text(encoding="utf-8"))
    if not args.managed_workdir:
        args.output.parent.mkdir(parents=True, exist_ok=True)
    # The companion can delete the staging directory while this process is running.
    with TemporaryDirectory(prefix="daily-replay-", dir=args.output.parent if args.managed_workdir else None) as workspace:
        frames = Path(workspace)
        audio_path = frames / "narration.wav"
        marks, cues = make_timeline(story, audio_path, args.output.with_suffix(".vtt"), mobile=mobile)
        fps = render_frames(story, marks, frames, args.preview, burned_cues=cues if mobile else None)
        if mobile:
            chapters = frames / "chapters.txt"
            write_mp4_chapters(chapters, story["scenes"], marks, fps)
            encode_mp4(ffmpeg, frames, audio_path, args.output.resolve(), fps, chapters)
        else:
            encode(frames, audio_path, args.output.resolve(), fps, args.preview)
    for scene, (start, _, _, _, _) in zip(story["scenes"], marks):
        print(timestamp(start)[:8], scene["title"])


if __name__ == "__main__":
    main()
