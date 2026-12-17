"""Render the fictional occupancy replay from a packaged local companion."""

import argparse
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import runpy
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("companion", type=Path, help="Extracted second-brain-companion directory")
    parser.add_argument("output", type=Path, help="Directory for the replay ZIP and checksum")
    args = parser.parse_args()
    companion = args.companion.resolve()
    node = companion / "runtime/node"
    root = Path(__file__).resolve().parents[2]
    fixtures = runpy.run_path(str(root / "eval/review-lessons.py"))
    date = "2026-12-15"
    start = int(datetime(2026, 12, 15, 17, tzinfo=timezone.utc).timestamp()) * 1000
    visits = []
    for index, name in enumerate(("festival", "ferry", "archive", "survey", "occupancy")):
        title, text = fixtures["PASSAGES"][name]
        timestamp = start + index * 60_000
        visits.append({"url": f"https://example.org/{name}", "title": title, "domain": "example.org",
                       "timestamp": timestamp, "source": "manual", "passage": {"text": text, "savedAt": timestamp}})

    with tempfile.TemporaryDirectory(prefix="second-brain-occupancy-demo-") as temporary:
        library = Path(temporary)
        notes = library / "notes"
        (library / "config.json").write_text(json.dumps({"outputDir": str(notes)}), encoding="utf-8")
        env = dict(os.environ, SECOND_BRAIN_DATA_DIR=str(library), LOG_LEVEL="error", TZ="UTC")
        send = fixtures["send"]
        saved = send(companion, env, action="syncCaptures", captures={date: visits}, exportedAt=start + len(visits) * 60_000)
        if not saved.get("passagesSupported") or saved.get("received") != len(visits):
            raise RuntimeError("The companion did not accept the fictional day.")
        replay = send(companion, env, action="getReplay", date=date)["replay"]
        lesson = replay.get("lesson", {})
        captured_urls = [capture["url"] for capture in replay["captures"]]
        if lesson.get("sourceUrl") != visits[-1]["url"] or captured_urls != [visit["url"] for visit in visits]:
            raise RuntimeError("The demo must retain all five visits and focus on occupancy.")
        for field in ("example", "answer"):
            if not all(phrase in lesson.get(field, "") for phrase in ("seats closed for repair", "main hall", "75 percent")):
                raise RuntimeError(f"The demo {field} must retain the example and its two exclusions.")

        subprocess.run([node, companion / "pipeline/bin/second-brain.js", "recap", "--date", date, "--standalone"],
                       env=env, check=True, timeout=260)
        recaps = notes / "recaps"
        movie, = (recaps / f"{date}-mobile-video").glob("*/replay.mp4")
        duration = float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                                                 "-of", "csv=p=0", movie], text=True).strip())
        if not 299.5 < duration < 300.5:
            raise RuntimeError(f"The occupancy replay must run for five minutes, got {duration} seconds.")
        subprocess.run([node, root / "scripts/release/package.mjs", "demo", "--demo-html", recaps / f"{date}-standalone.html",
                        "--out", args.output.resolve()], check=True, timeout=60)


if __name__ == "__main__":
    main()
