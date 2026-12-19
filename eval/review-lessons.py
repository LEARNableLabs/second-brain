"""Print focused replay lessons from a packaged companion for human review."""

import argparse
import json
import os
from pathlib import Path
import struct
import subprocess
import tempfile
import time
from urllib.parse import urlsplit


PASSAGES = {
    "shade": (
        "Compare tree shade and open air",
        "A thermometer in direct sunlight absorbs radiation, so it can report a higher temperature "
        "than the surrounding air. To compare air temperature under a tree and in an open courtyard, "
        "use matching shielded thermometers. Place both sensors at the same height and read them at "
        "the same time. That way differences in sunlight on the instrument, height, or timing are less "
        "likely to distort the air temperature comparison. A surface thermometer answers a different "
        "question about the pavement itself.",
    ),
    "paint": (
        "Testing painted samples",
        "To compare two paint colors fairly, paint equal-sized samples on the same material using the "
        "same number of coats. Let both samples dry completely. View both samples side by side under "
        "the lighting in which they will be used. Changing several conditions at once makes it harder "
        "to tell whether the color or the conditions caused a difference.",
    ),
    "photo": (
        "When to use a shorter shutter time",
        "A shorter shutter time records less subject movement during the exposure, so it can make a "
        "moving subject look sharper. It also lets less light reach the sensor, so the image may be "
        "darker if the other settings stay the same. If you want motion to appear as a streak, a "
        "longer exposure can preserve that effect.",
    ),
    "archive": (
        "An entry in an exhibition archive",
        "The exhibition opened in May. The main hall displayed photographs and the upstairs room "
        "displayed prints. A closing reception was held on a Sunday.",
    ),
    "charts": (
        "Reading a chart with a cropped axis",
        "📊 Two bars show a survey score of 48 and 52. If the vertical axis starts at 45, the taller bar "
        "can look much larger even though the scores are close. To compare bar lengths, start the axis "
        "at zero. If you need to show a small change in values, show the values directly or use a clearly "
        "labelled line chart for changes over time.",
    ),
    "audio": (
        "Archiving an edited recording",
        "Keep a lossless copy of a recording if you expect to edit it again. A lossy export discards "
        "some information to make the file smaller. Converting that export to a lossless format does "
        "not recover the discarded information. Export a separate compressed copy when the listener "
        "needs a smaller download.",
    ),
    "soil": (
        "Comparing drainage in two planter boxes",
        "To compare how quickly water drains from two planters, use pots of the same size with the "
        "same number of drainage holes. Add the same volume of water and measure at the same time "
        "after pouring. Only compare the soil mixes if both pots started with similar moisture. If one "
        "pot was already wet, let it dry to the same starting condition and repeat.",
    ),
    "library-audio": (
        "Recording a reading in two rooms",
        "To record voices in two rooms, use the same microphone and keep the distance to the speaker fixed. "
        "If the microphone has an automatic gain option, switch it off before the comparison. "
        "Otherwise, leave the gain knob in the same position for both rooms. "
        "Music recordings may use a different microphone.",
    ),
    "garden-water": (
        "Measure water collected during rainfall",
        "To measure the rain from a storm, use a straight-sided container. "
        "If the container already holds water, mark the starting level and subtract it from the final level. "
        "Otherwise, read the depth directly after the storm. "
        "A weather station can publish rainfall for a larger area.",
    ),
    "archive-prints": (
        "Archive catalogue for the print room",
        "The collection lists ten prints. The first room has five of them. "
        "The opening date was a Friday, and the catalogue has a blue cover.",
    ),
    "festival": (
        "Saturday cycling workshop",
        "The workshop starts at ten. Volunteers meet at the west gate. "
        "Spare helmets are stored in the blue box. The lunch break is at noon.",
    ),
    "ferry": (
        "Ferry timetable notice",
        "The first ferry leaves at 7:30 on weekdays. On Saturdays the first departure is at 9:00. "
        "Bicycles are accepted on the upper deck. The last ferry returns at 18:20.",
    ),
    "print": (
        "Making two ink colours comparable",
        "To compare two ink colours, use the same paper, printer and print settings. Keep the prints under the same light. "
        "If the ink is still wet, wait until both prints dry. Otherwise, compare the prints side by side. "
        "A screen preview may show different colours.",
    ),
    "survey": (
        "Reading a survey from a single trail",
        "Readers were asked to answer a survey at the busiest trail entrance. People who entered elsewhere were not asked. "
        "The results describe that entrance sample. They cannot establish how often the entire trail network is used.",
    ),
    "occupancy": (
        "Measuring seat occupancy at a concert",
        "To calculate the seat occupancy rate, divide occupied seats by available seats. "
        "Do not count seats closed for repair as available seats. Include only seats in the main hall. "
        "For example, 15 occupied seats out of 20 available seats give an occupancy rate of 75 percent. "
        "Do not count ticket stubs from previous concerts.",
    ),
    "flour": (
        "How spooning and packing affect a cup of flour",
        "When measuring flour by volume, spoon it loosely into the cup and level the top. "
        "Pressing the flour down fits more flour into the same volume. Weighing the flour gives a mass measurement "
        "that does not depend on how tightly the cup was packed.",
    ),
}


def send(companion, env, **message):
    body = json.dumps(message).encode()
    completed = subprocess.run(
        [companion / "runtime" / "node", companion / "pipeline" / "bin" / "native-host.js"],
        input=struct.pack("<I", len(body)) + body,
        capture_output=True, env=env, timeout=320,
    )
    if completed.returncode or len(completed.stdout) < 4:
        raise RuntimeError(completed.stderr.decode(errors="replace"))
    length, = struct.unpack("<I", completed.stdout[:4])
    if len(completed.stdout) != length + 4:
        raise RuntimeError("Expected one native messaging response")
    return json.loads(completed.stdout[4:])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("companion", type=Path, help="Directory extracted from the companion archive")
    parser.add_argument("--ollama-url", default="http://127.0.0.1:11434")
    parser.add_argument("--model", required=True, help="Model already downloaded in local Ollama")
    parser.add_argument("--case", action="append", choices=PASSAGES, help="Repeat to select multiple passages")
    args = parser.parse_args()
    endpoint = urlsplit(args.ollama_url)
    if endpoint.scheme != "http" or endpoint.hostname not in ("localhost", "127.0.0.1", "::1"):
        parser.error("Use a local Ollama URL")

    with tempfile.TemporaryDirectory(prefix="second-brain-lesson-eval-") as temp_dir:
        root = Path(temp_dir)
        config = {"outputDir": str(root / "notes"), "llm": {
            "provider": "ollama", "model": args.model, "ollamaUrl": args.ollama_url,
        }}
        (root / "config.json").write_text(json.dumps(config))
        env = dict(os.environ, SECOND_BRAIN_DATA_DIR=str(root), LOG_LEVEL="error")
        day = "2026-10-14"
        now = time.time_ns() // 1_000_000
        for name in args.case or PASSAGES:
            title, text = PASSAGES[name]
            url = f"https://example.org/{name}"
            capture = {"url": url, "title": title, "domain": "example.org", "timestamp": now,
                       "source": "manual", "passage": {"text": text, "savedAt": now}}
            synced = send(args.companion, env, action="syncCaptures", captures={day: [capture]}, exportedAt=now)
            if synced.get("passagesSupported") is not True:
                raise RuntimeError(synced)
            request = dict(action="getSourceReview", date=day, sourceUrl=url)
            start = time.monotonic()
            result = send(args.companion, env, **request, prepare=True)
            elapsed = round(time.monotonic() - start, 1)
            reopened = send(args.companion, env, **request)
            if reopened["passage"]["text"] != text:
                raise RuntimeError(f"Saved passage changed for {name}")
            if "lesson" in result:
                evidence = result["evidence"]
                # The browser and native host index strings in UTF-16 code units.
                source_units = text.encode("utf-16-le")
                start_byte, end_byte = evidence["start"] * 2, evidence["end"] * 2
                if not 0 <= start_byte < end_byte <= len(source_units):
                    raise RuntimeError(f"Evidence points outside the saved passage for {name}")
                excerpt = source_units[start_byte:end_byte].decode("utf-16-le")
                quote = " ".join(excerpt.split())
                lesson = result["lesson"]
                if lesson["idea"] != f"“{quote}”" or lesson["answer"] != f"“{quote}”" or reopened != result:
                    raise RuntimeError(f"Prepared lesson or evidence changed for {name}")
            print(json.dumps({"case": name, "model": args.model, "seconds": elapsed,
                              "source": text, "result": result}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
