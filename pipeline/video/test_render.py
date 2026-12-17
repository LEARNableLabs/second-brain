import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
import wave
from unittest.mock import patch

from PIL import Image, ImageColor, ImageDraw, ImageFont

from check import check
import render


SAMPLE_STORYBOARD = Path(__file__).resolve().parents[2] / "shared/src/demo/sample-storyboard.json"


class ReplayVideoTest(unittest.TestCase):
    def test_sample_leaves_time_to_explain_the_gap_before_revealing_the_answer(self):
        story = json.loads(SAMPLE_STORYBOARD.read_text(encoding="utf-8"))
        recall_index = next(index for index, scene in enumerate(story["scenes"])
                            if scene.get("timer") == "Explain the gap")
        with TemporaryDirectory() as directory:
            path = Path(directory)
            marks, cues = render.make_timeline(story, path / "audio.wav", path / "captions.vtt", mobile=True)
        self.assertEqual(marks[-1][2], 300)
        start, end, _ = next(cue for cue in cues if cue[2] == "[Explain the gap]")
        self.assertAlmostEqual(start, marks[recall_index][1])
        self.assertAlmostEqual(end - start, 18)
        self.assertGreaterEqual(marks[recall_index + 1][0], end)

    def test_sample_separates_the_surface_gap_from_missing_air_readings(self):
        story = json.loads(SAMPLE_STORYBOARD.read_text(encoding="utf-8"))
        scene = next(scene for scene in story["scenes"] if scene.get("diagram") == "surface_gap")
        start = render.artwork(scene, 3, 8, 1, 0, None, 0)
        readings = render.artwork(scene, 3, 8, 1, 1, None, 0)
        surface_gap = render.artwork(scene, 3, 8, 2, 1, None, 0)
        air_readings = render.artwork(scene, 3, 8, 3, 1, None, 0)
        self.assertNotEqual(start.getpixel((350, 225)), readings.getpixel((350, 225)))
        self.assertEqual(readings.getpixel((350, 225)), ImageColor.getrgb(render.WARM))
        self.assertEqual(readings.getpixel((350, 275)), ImageColor.getrgb(render.COOL))
        self.assertNotEqual(readings.getpixel((650, 354)), surface_gap.getpixel((650, 354)))
        self.assertEqual(surface_gap.getpixel((650, 354)), ImageColor.getrgb(render.WHITE))
        self.assertNotEqual(surface_gap.getpixel((600, 420)), air_readings.getpixel((600, 420)))
        timed = render.artwork({**scene, "timer": "Explain the example"}, 3, 8, 3, 1, 14, 18)
        chart = (53, 166, 908, 480)
        timer = (540, 29, 909, 65)
        self.assertEqual(timed.crop(chart).tobytes(), air_readings.crop(chart).tobytes())
        self.assertNotEqual(timed.crop(timer).tobytes(), air_readings.crop(timer).tobytes())

    def test_day_examples_reveal_in_order_and_give_way_to_the_focus(self):
        opening = {
            "label": "DAILY REPLAY", "title": "Revisit one thing", "diagram": "day_overview",
            "panels": [{"label": "CAPTURED SOURCES", "text": "3"},
                       {"label": "museum.example", "text": "An art exhibit"},
                       {"label": "tools.example", "text": "A tool library"},
                       {"label": "TODAY’S FOCUS", "text": "Compare the air"}],
            "panelCues": [0, 1, 2, 3],
        }
        with TemporaryDirectory() as directory:
            path = Path(directory)
            render.render_frames({"scenes": [opening]}, [(0, 4, 5, [0, 1, 2, 3], 0)], path, preview=False)
            with (Image.open(path / "00000.png") as count, Image.open(path / "00008.png") as first,
                  Image.open(path / "00016.png") as second, Image.open(path / "00024.png") as focus,
                  Image.open(path / "00032.png") as settled):
                background = ImageColor.getrgb("#1b192f")
                panel = ImageColor.getrgb("#302b46")
                self.assertEqual(count.getpixel((300, 278)), panel)
                self.assertEqual(count.getpixel((850, 245)), background)
                self.assertEqual(first.getpixel((850, 245)), panel)
                self.assertEqual(first.getpixel((850, 320)), background)
                self.assertEqual(second.getpixel((850, 320)), panel)
                self.assertEqual(second.getpixel((332, 320)), background)
                self.assertEqual(focus.getpixel((332, 320)), panel)
                self.assertEqual(focus.getpixel((430, 333)), panel)
                self.assertEqual(settled.getpixel((430, 333)), ImageColor.getrgb(render.WARM))

    def test_caption_band_leaves_lesson_art_untouched(self):
        art = Image.new("RGB", (render.WIDTH, render.HEIGHT), "#302b46")
        frame = render.add_caption_band(art, "Compare the air and surface temperatures.")
        self.assertEqual(frame.size, (render.WIDTH, render.HEIGHT + render.CAPTION_HEIGHT))
        self.assertEqual(frame.crop((0, 0, render.WIDTH, render.HEIGHT)).tobytes(), art.tobytes())
        self.assertGreater(frame.crop((0, render.HEIGHT, *frame.size)).getextrema()[0][1], 100)

    def test_long_phone_captions_keep_all_words_and_the_original_scene_cues(self):
        line = ("Use matching thermometers to compare shade fairly. " * 7
                + "Record the time and the sensor height.").strip()
        next_line = "Check the result."
        story = {"scenes": [{"speech": [line, next_line]}]}
        with TemporaryDirectory() as directory:
            path = Path(directory)
            marks, captions = render.make_timeline(story, path / "audio.wav", path / "captions.vtt", mobile=True)
        self.assertGreater(len(captions), 2)
        self.assertEqual(captions[-1][2], next_line)
        self.assertEqual(" ".join(caption[2] for caption in captions[:-1]), line)
        self.assertEqual(marks[0][3], [captions[0][0], captions[-1][0]])
        for left, right in zip(captions, captions[1:-1]):
            self.assertEqual(left[1], right[0])
            self.assertGreater(left[1], left[0])
        draw = ImageDraw.Draw(Image.new("RGB", (1, 1)))
        for _, _, text in captions:
            _, visible = render.fit_text(draw, text, render.SANS, render.CAPTION_MAX_SIZE, render.CAPTION_MIN_SIZE,
                                         render.CAPTION_WIDTH, render.CAPTION_TEXT_HEIGHT)
            self.assertEqual(" ".join(visible.split()), text)

    def test_phone_captions_preserve_the_letters_of_a_wide_unbroken_identifier(self):
        draw = ImageDraw.Draw(Image.new("RGB", (1, 1)))
        face = ImageFont.truetype(render.SANS, render.CAPTION_MIN_SIZE)
        identifier = "WideIdentifier" * 19
        parts = render.mobile_caption_parts(identifier, draw, face)
        self.assertGreater(len(parts), 1)
        self.assertEqual("".join(parts), identifier)
        for part in parts:
            _, visible = render.fit_text(draw, part, render.SANS, render.CAPTION_MAX_SIZE, render.CAPTION_MIN_SIZE,
                                         render.CAPTION_WIDTH, render.CAPTION_TEXT_HEIGHT)
            self.assertEqual(visible, part)

    def test_phone_captions_keep_a_short_tail_with_its_phrase(self):
        draw = ImageDraw.Draw(Image.new("RGB", (1, 1)))
        face = ImageFont.truetype(render.SANS, render.CAPTION_MIN_SIZE)
        with_clause = ("To find the difference in air temperature, you’d need comparable air measurements at both locations, "
                       "taken at the same time and height.")
        without_clause = ("To find the difference in air temperature you need comparable air measurements at both locations "
                          "taken at the same time and height.")
        for text, ending in [(with_clause, "taken at the same time and height."),
                             (without_clause, "the same time and height.")]:
            with self.subTest(text=text):
                parts = render.mobile_caption_parts(text, draw, face)
                self.assertEqual(" ".join(parts), text)
                self.assertEqual(parts[-1], ending)
                for part in parts:
                    _, visible = render.fit_text(draw, part, render.SANS, render.CAPTION_MAX_SIZE,
                                                 render.CAPTION_MIN_SIZE, render.CAPTION_WIDTH, render.CAPTION_TEXT_HEIGHT)
                    self.assertEqual(" ".join(visible.split()), part)

    def test_worked_steps_animate_only_when_the_next_narration_cue_begins(self):
        example = {
            "label": "WORKED EXAMPLE", "title": "See the idea in action", "diagram": "worked_steps",
            "panels": [{"label": "STEP 1 OF 2", "text": "Compare two parks."},
                       {"label": "STEP 2 OF 2", "text": "Use matching, shielded instruments."}],
            "panelCues": [0, 2], "timer": "Explain the example",
        }
        with TemporaryDirectory() as directory:
            path = Path(directory)
            render.render_frames({"scenes": [example]}, [(0, 3, 4, [0, 1, 2], 1)], path, preview=False)
            with (Image.open(path / "00015.png") as before,
                  Image.open(path / "00016.png") as next_step,
                  Image.open(path / "00021.png") as connected):
                self.assertEqual(before.getpixel((94, 172)), ImageColor.getrgb(render.WARM))
                self.assertEqual(next_step.getpixel((896, 172)), ImageColor.getrgb(render.WARM))
                self.assertNotEqual(before.crop((77, 268, 883, 380)).tobytes(),
                                    next_step.crop((77, 268, 883, 380)).tobytes())
                self.assertEqual(before.getpixel((480, 172)), next_step.getpixel((480, 172)))
                self.assertEqual(connected.getpixel((480, 172)), ImageColor.getrgb(render.COOL))

    def test_quoted_ratio_replaces_the_worked_steps_when_its_calculation_is_narrated(self):
        example = {
            "label": "WORKED EXAMPLE", "title": "See the idea in action", "diagram": "worked_steps",
            "panels": [{"label": "SCOPE", "text": "Include only seats in the main hall."},
                       {"label": "EXAMPLE", "text": "15 out of 20 seats are occupied."}],
            "panelCues": [0, 2], "timer": "Explain the example",
            "countRatio": {"part": 15, "whole": 20, "percent": 75, "partLabel": "occupied seats",
                           "wholeLabel": "available seats", "cue": 2},
        }
        with TemporaryDirectory() as directory:
            path = Path(directory)
            render.render_frames({"scenes": [example]}, [(0, 4, 5, [0, 1, 2], 1)], path, preview=False)
            with (Image.open(path / "00015.png") as scope, Image.open(path / "00016.png") as empty,
                  Image.open(path / "00032.png") as full):
                unfilled = ImageColor.getrgb("#524765")
                self.assertNotEqual(scope.getpixel((275, 274)), unfilled)
                self.assertEqual(empty.getpixel((275, 274)), unfilled)
                self.assertEqual(full.getpixel((275, 274)), ImageColor.getrgb(render.COOL))
                self.assertEqual(full.getpixel((814, 274)), unfilled)

    def test_prompt_card_wraps_an_identifier_and_holds_the_question_during_the_timer(self):
        identifier = "Northbound_Riverside_Stadium_Connector_WheelchairAccessible_PlatformLevel_Transfer_WeekendReplacement_2026"
        draw = ImageDraw.Draw(Image.new("RGB", (1, 1)))
        _, visible = render.fit_text(draw, identifier, render.SANS, 36, 22, 806, 114, break_words=True)
        self.assertGreater(len(visible.splitlines()), 1)
        self.assertEqual("".join(visible.splitlines()), identifier)
        prompt = {
            "label": "PRACTICE", "title": "Try it", "diagram": "worked_steps",
            "panels": [{"label": "EXERCISE 1 OF 2", "text": identifier},
                       {"label": "EXERCISE 2 OF 2", "text": "Where would you add extra time?"}],
            "panelCues": [0, 2], "timer": "Try the exercise",
        }
        with TemporaryDirectory() as directory:
            path = Path(directory)
            render.render_frames({"scenes": [prompt]}, [(0, 3, 5, [0, 1, 2], 2)], path, preview=False)
            with (Image.open(path / "00000.png") as setup,
                  Image.open(path / "00016.png") as question,
                  Image.open(path / "00036.png") as countdown):
                card = (53, 219, 907, 398)
                self.assertNotEqual(setup.crop(card).tobytes(), question.crop(card).tobytes())
                self.assertEqual(countdown.crop(card).tobytes(), question.crop(card).tobytes())

    def test_full_prompt_appears_with_the_last_cue_and_stays_through_countdown(self):
        context = ("A commuter is comparing two unfamiliar stations with complicated pedestrian connections "
                   "and intermittent escalator closures. The express bus leaves from a separate building "
                   "during renovation, so a transfer that looks simple on the map can take longer in practice.")
        question = "Which part of the transfer would you time before recommending the connection? Explain your choice."
        panel = {"label": "QUESTION", "text": f"{context} {question}"}
        scene = {
            "label": "FROM MEMORY", "title": "Check your understanding", "diagram": "worked_steps",
            "panels": [{"label": "QUESTION 1 OF 2", "text": context},
                       {"label": "QUESTION 2 OF 2", "text": question}],
            "pausePanel": panel, "timer": "Recall before the answer",
        }
        with TemporaryDirectory() as directory, patch("render.fit_text", wraps=render.fit_text) as fit:
            path = Path(directory)
            render.render_frames({"scenes": [scene]}, [(0, 3, 6, [0, 2], 2)], path, preview=False)
            with (Image.open(path / "00015.png") as setup,
                  Image.open(path / "00016.png") as question,
                  Image.open(path / "00025.png") as countdown,
                  Image.open(path / "00040.png") as after_countdown):
                card = (53, 164, 907, 405)
                prompt_image = question.crop(card).tobytes()
                self.assertNotEqual(setup.crop(card).tobytes(), prompt_image)
                self.assertEqual(countdown.crop(card).tobytes(), prompt_image)
                self.assertEqual(after_countdown.crop(card).tobytes(), prompt_image)
            body_fit = next(call for call in fit.call_args_list if call.args[1] == panel["text"])
        _, visible = render.fit_text(*body_fit.args, **body_fit.kwargs)
        self.assertEqual(" ".join(visible.split()), panel["text"])
        previous = render.artwork({**scene, "pausePanel": None}, 0, 1, 2, 1, 17, 18)
        oversized = render.artwork({**scene, "pausePanel": {**panel, "text": "W" * 400}}, 0, 1, 2, 1, 17, 18)
        self.assertEqual(oversized.tobytes(), previous.tobytes())

    def test_target_time_extends_activities_instead_of_static_slides(self):
        story = {
            "minimumDuration": 45,
            "scenes": [
                {"speech": ["Start by recalling one idea."]},
                {"speech": ["Write a sentence."], "pause": 3, "timer": "Recall"},
                {"speech": ["Check your answer."], "pause": 3, "timer": "Reflect"},
            ],
        }
        with TemporaryDirectory() as directory:
            path = Path(directory)
            marks, cues = render.make_timeline(story, path / "audio.wav", path / "captions.vtt")
        self.assertEqual(marks[-1][2], 45)
        self.assertLess(marks[0][2] - marks[0][1], 3)
        for index, label in ((1, "[Recall]"), (2, "[Reflect]")):
            _, speech_end, end, _, pause = marks[index]
            self.assertGreater(pause, 3)
            self.assertLess(end - speech_end - pause, 3)
            start, stop, _ = next(cue for cue in cues if cue[2] == label)
            self.assertAlmostEqual(start, speech_end)
            self.assertAlmostEqual(stop - start, pause)

    def test_reports_a_missing_phone_encoder_without_running_the_browser_encoder(self):
        with patch("check.shutil.which", return_value=None), patch("render.encode") as webm:
            result = check(["mp4"])
        self.assertEqual(result, {"mp4": "Install FFmpeg to export a phone replay."})
        webm.assert_not_called()

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg and FFprobe required")
    def test_mp4_chapter_has_a_keyframe_even_when_the_image_does_not_change(self):
        fps = 8
        cut = 11 / fps
        with TemporaryDirectory() as directory:
            path = Path(directory)
            image = path / "still.png"
            Image.new("RGB", (32, 32), "#292436").save(image)
            for frame in range(3 * fps):
                (path / f"{frame:05}.png").hardlink_to(image)
            audio = path / "audio.wav"
            with wave.open(str(audio), "wb") as silence:
                silence.setparams((1, 2, 8000, 0, "NONE", "not compressed"))
                silence.writeframes(bytes(3 * 8000 * 2))
            chapters = path / "chapters.txt"
            render.write_mp4_chapters(chapters, [{"title": "Read"}, {"title": "Recall"}],
                                      [(0, 0, cut, [], 0), (cut, cut, 3, [], 0)], fps)
            output = path / "replay.mp4"
            render.encode_mp4(shutil.which("ffmpeg"), path, audio, output, fps, chapters)
            result = subprocess.run([
                "ffprobe", "-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey",
                "-show_entries", "frame=best_effort_timestamp_time:chapter=start_time",
                "-show_chapters", "-of", "json", str(output),
            ], check=True, capture_output=True, text=True)
            media = json.loads(result.stdout)
            starts = [float(chapter["start_time"]) for chapter in media["chapters"]]
            keyframes = {float(frame["best_effort_timestamp_time"]) for frame in media["frames"]}
            self.assertEqual(starts, [0, cut])
            self.assertTrue(set(starts) <= keyframes, (starts, keyframes))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg and FFprobe required")
    def test_mp4_encoder_produces_seekable_h264_and_narration_tracks(self):
        storyboard = {
            "scenes": [{
                "label": "PHONE VIDEO CHECK",
                "title": "Two measurements",
                "panels": [{"label": "TRY IT", "text": "Compare air and surface."}],
                "speech": ["What exactly did the map measure?"],
                "pause": 2,
                "timer": True,
            }, {
                "label": "RECALL",
                "title": "Recall & compare <two things> --> examples = two; #practice",
                "panels": [{"label": "QUESTION", "text": "Where would you measure the air?"}],
                "speech": ["How would you compare the air?"],
            }]
        }
        with TemporaryDirectory() as directory:
            output = Path(directory) / "replay.mp4"
            source = Path(directory) / "story.json"
            source.write_text(json.dumps(storyboard), encoding="utf-8")
            subprocess.run([sys.executable, str(Path(render.__file__)), str(source), str(output), "--preview"], check=True)
            result = subprocess.run([
                "ffprobe", "-v", "error", "-show_chapters", "-show_entries", "stream=codec_type,codec_name:format=duration",
                "-of", "json", str(output),
            ], check=True, capture_output=True, text=True)
            media = json.loads(result.stdout)
            codecs = {stream["codec_type"]: stream["codec_name"] for stream in media["streams"]
                      if stream["codec_type"] in {"video", "audio"}}
            self.assertEqual(codecs, {"video": "h264", "audio": "aac"})
            chapters = media["chapters"]
            self.assertEqual([chapter["tags"]["title"] for chapter in chapters],
                             [scene["title"] for scene in storyboard["scenes"]])
            self.assertEqual(float(chapters[0]["start_time"]), 0)
            self.assertGreater(float(chapters[1]["start_time"]), 2)
            self.assertGreater(float(media["format"]["duration"]), 2)
            data = output.read_bytes()
            self.assertEqual(data[4:8], b"ftyp")
            self.assertGreater(data.find(b"moov"), 0)
            self.assertGreater(data.find(b"mdat"), data.find(b"moov"))
            captions = output.with_suffix(".vtt").read_text(encoding="utf-8")
            self.assertIn("[Practice time]", captions)
            note = captions.split("NOTE Second Brain chapters\n", 1)[1]
            self.assertNotIn("-->", note)
            self.assertEqual(json.loads(note)[1]["title"], storyboard["scenes"][1]["title"])


if __name__ == "__main__":
    unittest.main()
