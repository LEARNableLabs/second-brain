"""Exercise an extracted companion archive in an isolated home directory."""

from base64 import b64decode
from datetime import date as calendar_date, timedelta
import json
import os
from pathlib import Path
import plistlib
import re
import shlex
import sqlite3
import struct
import subprocess
import sys
import tempfile


bundle = Path(sys.argv[1]).resolve()
embedded_id_file = bundle / "extension-id.txt"
embedded_id = embedded_id_file.read_text(encoding="utf-8").strip() if embedded_id_file.is_file() else None
extension_id = embedded_id if embedded_id is not None else "abcdefghijklmnopabcdefghijklmnop"
assert re.fullmatch(r"[a-p]{32}", extension_id), "The bundled extension ID is invalid"
host_json = "NativeMessagingHosts/com.second_brain.export_host.json"

assert {path.name for path in (bundle / "pipeline/video").iterdir()} == {"check.py", "render.py"}

with tempfile.TemporaryDirectory(prefix="second-brain-install-") as temporary:
    home = Path(temporary) / "A home with 'quotes' & spaces %i ${HOME}"
    home.mkdir()
    config = home / "browser config"
    env = {**os.environ, "HOME": str(home), "XDG_CONFIG_HOME": str(config),
           "PATH": "/usr/bin:/bin"}
    for variable in ("SECOND_BRAIN_DATA_DIR", "NODE_OPTIONS", "NODE_PATH"):
        env.pop(variable, None)
    if sys.platform == "darwin":
        support = home / "Library/Application Support"
        manifests = (support / "Google/Chrome" / host_json, support / "Chromium" / host_json,
                     support / "Google/ChromeForTesting" / host_json, support / "Microsoft Edge" / host_json)
    else:
        manifests = (config / "google-chrome" / host_json, config / "chromium" / host_json,
                     config / "google-chrome-for-testing" / host_json, config / "microsoft-edge" / host_json)

    def run(*args, environment=env, **kwargs):
        return subprocess.run(args, cwd=temporary, env=environment, check=True, timeout=40, **kwargs)

    def message(payload, executable, environment=env):
        encoded = json.dumps(payload).encode()
        completed = run(executable, environment=environment, input=struct.pack("<I", len(encoded)) + encoded,
                        stdout=subprocess.PIPE)
        length, = struct.unpack("<I", completed.stdout[:4])
        assert length == len(completed.stdout[4:]), completed.stdout
        return json.loads(completed.stdout[4:])

    install = [bundle / "install.sh", "--browser", "chrome", "--browser", "chromium",
               "--browser", "chrome-for-testing", "--browser", "edge"]
    incomplete = Path(temporary) / "Incomplete companion's archive"
    incomplete.mkdir()
    copied_installer = incomplete / "install.sh"
    copied_installer.write_bytes(install[0].read_bytes())
    copied_installer.chmod(0o700)
    failed = subprocess.run([copied_installer], cwd=temporary, env=env, capture_output=True, timeout=40)
    assert failed.returncode != 0 and b"Extract the complete Second Brain companion archive" in failed.stderr

    failed_node = incomplete / "runtime/node"
    failed_node.parent.mkdir()
    failed_node.write_text("#!/bin/sh\nprintf 'Wrong processor fixture\\n' >&2\nexit 126\n", encoding="utf-8")
    failed_node.chmod(0o700)
    (incomplete / "install.mjs").touch()
    failed = subprocess.run([copied_installer], cwd=temporary, env=env, capture_output=True, timeout=40)
    assert failed.returncode != 0 and b"The bundled Node runtime failed to start" in failed.stderr
    assert b"Wrong processor fixture" in failed.stderr

    invalid = subprocess.run([*install, "--extension-id", "invalid"], cwd=temporary,
                             env=env, capture_output=True, timeout=40)
    assert invalid.returncode != 0
    assert not (home / ".second-brain").exists()
    first_install = [install[0]] if embedded_id is not None else [*install, "--extension-id", extension_id]
    install_output = run(*first_install, stdout=subprocess.PIPE, text=True).stdout.splitlines()
    scheduler_hint = install_output.index("To enable hourly recaps, run this command.")
    platform_scheduler = "launchd" if sys.platform == "darwin" else "systemd"
    scheduler_path = home / ".second-brain/companion/current/pipeline" / platform_scheduler / "install.sh"
    assert shlex.split(install_output[scheduler_hint + 1]) == [str(scheduler_path)]
    launcher = home / ".second-brain/native-host.sh"
    cli = home / ".second-brain/bin/second-brain"
    assert launcher.stat().st_mode & 0o777 == 0o700
    def assert_registration(manifest_file):
        assert manifest_file.stat().st_mode & 0o777 == 0o600
        manifest = json.loads(manifest_file.read_text())
        assert manifest["path"] == str(launcher)
        assert manifest["allowed_origins"] == [f"chrome-extension://{extension_id}/"]

    if embedded_id is not None:
        assert_registration(manifests[0])
        assert not any(manifest_file.exists() for manifest_file in manifests[1:])
        assert message({"action": "ping"}, launcher) == {"pong": True}
        run(*install, stdout=subprocess.PIPE)

    for manifest_file in manifests:
        assert_registration(manifest_file)
    assert b"second-brain" in run(cli, "--help", stdout=subprocess.PIPE).stdout
    assert message({"action": "ping"}, launcher) == {"pong": True}
    demo = run(cli, "recap", "--demo", "--video", stdout=subprocess.PIPE).stdout
    embedded = re.search(rb'data:video/mp4;base64,([^\"]+)', demo)
    assert embedded, "The installed CLI must embed the sample video"
    assert b64decode(embedded.group(1), validate=True) == (bundle / "mobile/demo/res/raw/sample_replay_video.mp4").read_bytes()
    assert b"Read the video transcript" in demo
    assert b"<h3>A fifteen-degree gap</h3>" in demo
    assert b'<textarea id="recall-response"' in demo

    date = (calendar_date.today() - timedelta(days=3)).isoformat()
    page = "https://example.org/archived-source"
    synced = message({"action": "syncCaptures", "captures": {date: [{
        "url": page, "title": "A local source", "domain": "example.org",
        "timestamp": 1775822400000, "source": "manual",
    }]}, "exportedAt": 1775822400000}, launcher)
    assert synced["success"] is True, synced
    database = home / ".second-brain/data.db"
    assert database.stat().st_mode & 0o777 == 0o600
    notes = home / "Packaged Replay Notes"
    (home / ".second-brain/config.json").write_text(json.dumps({"outputDir": str(notes)}))
    run(cli, "recap", "--scheduled")
    dated_recap = notes / "recaps" / f"{date}.html"
    assert "A local source" in dated_recap.read_text(), "The installed scheduler missed an older captured day"
    first_replay = dated_recap.stat().st_mtime_ns
    run(cli, "recap", "--scheduled")
    assert dated_recap.stat().st_mtime_ns == first_replay
    with sqlite3.connect(database) as db:
        revision, completed = db.execute("SELECT revision, completed FROM recap_revisions WHERE date = ?", (date,)).fetchone()
        assert revision == completed

    runner = home / ".second-brain/companion/current/pipeline/launchd/run-pipeline.sh"
    snapshot = home / ".second-brain/export.json"
    snapshot.write_text("{")
    failed_hour = subprocess.run(["bash", runner], cwd=temporary, env=env, capture_output=True, text=True, timeout=40)
    assert failed_hour.returncode == 1, failed_hour.stdout
    assert "Snapshot import failed" in failed_hour.stdout, failed_hour.stdout
    assert "Generating daily note" in failed_hour.stdout, failed_hour.stdout
    assert "Pipeline run finished with errors" in failed_hour.stdout
    snapshot.unlink()
    assert "Pipeline run complete" in run("bash", runner, stdout=subprocess.PIPE, text=True).stdout

    original_quote = "Measure both samples at the same height."
    edited_quote = "Measure both samples at the same time of day."

    def sync_passage(text, saved_at):
        return message({"action": "syncCaptures", "captures": {date: [{
            "url": page, "title": "A local source", "domain": "example.org", "source": "manual",
            "timestamp": 1775822400000, "passage": {"text": text, "savedAt": saved_at},
        }]}, "exportedAt": saved_at}, launcher)

    assert sync_passage(original_quote, 1775822400001)["success"] is True
    (notes / f"{date}.md").write_text("\n".join([
        "## Highlights", f"<!-- second-brain:curation {'0' * 64} -->", "### Deep Dive",
        "- Topic: Comparing two samples", f"- Source: {page}", "- Why: Control the setup.",
        f"- Idea: “{original_quote}”", "- Exercise: Compare two samples.",
        "- Question: What should you hold constant?", f"- Answer: “{original_quote}”",
    ]), encoding="utf-8")
    assert message({"action": "getReplay", "date": date}, launcher)["replay"]["lesson"]["answer"] == f"“{original_quote}”"
    assert sync_passage(edited_quote, 1775822400002)["success"] is True
    replay = message({"action": "getReplay", "date": date}, launcher)
    assert "lesson" not in replay["replay"] and replay["replay"]["focusUrl"] == page
    assert replay["passage"]["text"] == edited_quote
    run(cli, "recap", "--date", date, "--bundle")
    exported = (notes / "recaps" / f"{date}.second-brain.json").read_text(encoding="utf-8")
    assert original_quote not in exported and "lesson" not in json.loads(exported)

    retired = (calendar_date.today() - timedelta(days=5)).isoformat()
    portable = Path(temporary) / "phone-backup.json"
    portable.write_text(json.dumps({"format": "second-brain-library-backup", "version": 1, "exportedAt": 1,
                                    "captures": {}, "reflections": {}, "removedDates": [retired, date]}))
    run(cli, "import", portable)
    portable.write_text(json.dumps({"captures": {retired: [{"url": "https://example.org/stale-source",
        "title": "Stale source", "domain": "example.org", "timestamp": 1775822400000, "source": "manual"}]}}))
    run(cli, "import", portable)
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT date FROM removed_days").fetchall() == [(retired,)]
        assert db.execute("SELECT date, url FROM captures").fetchall() == [(date, page)]

    current = home / ".second-brain/companion/current"
    backup = home / "Desktop Backup"
    run(cli, "backup", backup)
    manifest = json.loads((backup / "manifest.json").read_text())
    assert manifest["format"] == "second-brain-desktop-backup"
    with sqlite3.connect(backup / manifest["database"]) as db:
        assert db.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        assert db.execute("SELECT url FROM captures").fetchall() == [(page,)]
    new_home = Path(temporary) / "New computer"
    new_home.mkdir()
    restored = new_home / ".second-brain"
    run(cli, "restore-backup", backup, restored)
    assert json.loads((restored / "config.json").read_text()) == {"outputDir": str(restored / "notes")}
    restored_env = {**env, "HOME": str(new_home), "XDG_CONFIG_HOME": str(new_home / "browser config")}
    run(*install, "--extension-id", extension_id, environment=restored_env)
    recovered = message({"action": "syncCaptures", "captures": {}, "exportedAt": 1775822400000},
                        restored / "native-host.sh", restored_env)
    assert recovered["success"] is True, recovered
    with sqlite3.connect(restored / "data.db") as db:
        assert db.execute("SELECT date, url FROM captures").fetchall() == [(date, page)]
        assert db.execute("SELECT date FROM removed_days").fetchall() == [(retired,)]
    first_build = current.resolve()
    with sqlite3.connect(database) as db:
        db.execute("CREATE TABLE installer_probe (message TEXT)")
        db.execute("INSERT INTO installer_probe VALUES ('preserve local data')")

    launch_agents = home / "Library/LaunchAgents"
    agent = launch_agents / "com.secondbrain.hourly.plist"
    assert not agent.exists(), "Installing the companion must leave scheduling opt-in"
    bin_dir = home / "test-bin"
    bin_dir.mkdir()
    launchctl = bin_dir / "launchctl"
    launchctl.write_text('#!/bin/sh\nif [ "$1" = list ]; then\n'
                         '  if [ -f "$LAUNCHD_AGENT" ]; then printf "123 0 com.secondbrain.hourly\\n"; fi\n'
                         'else\n  printf "%s\\n" "$*" >> "$LAUNCHCTL_CALLS"\nfi\n')
    launchctl.chmod(0o700)
    launchctl_calls = home / "launchctl-calls.txt"
    test_path = str(bin_dir) + ":" + env["PATH"]
    launchd_env = {**env, "PATH": test_path, "LAUNCHCTL_CALLS": str(launchctl_calls), "LAUNCHD_AGENT": str(agent)}
    run(current / "pipeline/launchd/install.sh", environment=launchd_env)
    hourly_runner = current / "pipeline/launchd/run-pipeline.sh"
    with agent.open("rb") as file:
        schedule = plistlib.load(file)
    assert schedule["StartCalendarInterval"] == {"Minute": 0}
    assert "StartInterval" not in schedule and schedule["RunAtLoad"] is True
    assert schedule["ProgramArguments"] == [str(hourly_runner)]
    assert schedule["StandardOutPath"] == schedule["StandardErrorPath"] == str(home / ".second-brain/logs/second-brain.log")
    assert launchctl_calls.read_text().splitlines() == ["load " + str(agent)]
    assert agent.stat().st_mode & 0o777 == 0o600

    legacy_schedule = {**schedule, "StartInterval": 3600}
    del legacy_schedule["StartCalendarInterval"]
    agent.write_bytes(plistlib.dumps(legacy_schedule))
    run(current / "pipeline/launchd/install.sh", environment=launchd_env)
    assert plistlib.loads(agent.read_bytes()) == schedule
    assert launchctl_calls.read_text().splitlines() == ["load " + str(agent), "unload " + str(agent), "load " + str(agent)]

    if sys.platform == "linux":
        units = config / "systemd/user"
        assert not units.exists(), "Installing the companion must leave scheduling opt-in"
        commands = home / "systemctl-calls.txt"
        systemctl = bin_dir / "systemctl"
        systemctl.write_text('#!/bin/sh\nprintf "%s\\n" "$*" >> "$SYSTEMCTL_CALLS"\n'
                             'if [ "$2" = "${SYSTEMCTL_FAIL_COMMAND:-}" ]; then exit 1; fi\n')
        systemctl.chmod(0o700)
        scheduler_env = {**env, "PATH": test_path, "SYSTEMCTL_CALLS": str(commands)}
        run(current / "pipeline/systemd/install.sh", environment=scheduler_env)
        assert commands.read_text().splitlines() == [
            "--user show-environment", "--user daemon-reload", "--user enable --now second-brain.timer",
        ]
        service = units / "second-brain.service"
        timer = units / "second-brain.timer"
        command = "ExecStart=:/bin/bash " + json.dumps(str(hourly_runner).replace("%", "%%"))
        assert command in service.read_text().splitlines()
        assert "OnCalendar=hourly" in timer.read_text().splitlines()
        assert "Persistent=true" in timer.read_text().splitlines()
        assert service.stat().st_mode & 0o777 == 0o600
        assert timer.stat().st_mode & 0o777 == 0o600
        verified = subprocess.run(["systemd-analyze", "verify", "--man=no", service, timer],
                                  cwd=temporary, env=env, capture_output=True, text=True, timeout=40)
        assert verified.returncode == 0, verified.stderr

    run(*install, "--extension-id", extension_id)
    assert first_build != current.resolve()
    assert Path(schedule["ProgramArguments"][0]).resolve().is_relative_to(current.resolve())
    if sys.platform == "linux":
        assert command in service.read_text().splitlines()
        assert hourly_runner.is_file()
        assert hourly_runner.resolve().is_relative_to(current.resolve())
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT message FROM installer_probe").fetchone() == ("preserve local data",)
    assert message({"action": "ping"}, launcher) == {"pong": True}

    unrelated_manifest = manifests[1]
    unrelated_manifest.write_text(json.dumps({"name": "com.second_brain.export_host", "type": "stdio",
                                              "path": str(home / "Source checkout host")}))
    unrelated_build = current.parent / "builds/personal-files"
    unrelated_build.mkdir()
    (unrelated_build / "keep.txt").write_text("user file")
    library_config = database.parent / "config.json"
    notes = home / "My generated notes"
    notes.mkdir()
    saved_note = notes / f"{date}.md"
    saved_note.write_text("<!-- second-brain:daily-note -->\nMy replay notes.\n")
    config_json = json.dumps({"outputDir": str(notes)})
    library_config.write_text(config_json)
    installed_path = current.resolve()

    if sys.platform == "darwin":
        commands = launchctl_calls
        scheduler_env = launchd_env
    commands.write_text("")

    with sqlite3.connect(database.parent / "companion-install.db") as lock:
        lock.execute("BEGIN IMMEDIATE")
        blocked = subprocess.run([bundle / "install.sh", "--uninstall"], cwd=temporary,
                                 env=scheduler_env, capture_output=True, timeout=15)
        assert blocked.returncode != 0 and b"database is locked" in blocked.stderr
        assert current.resolve() == installed_path and not commands.read_text()
    if sys.platform == "linux":
        failure = subprocess.run([bundle / "install.sh", "--uninstall"], cwd=temporary, capture_output=True,
                                 env={**scheduler_env, "SYSTEMCTL_FAIL_COMMAND": "stop"}, timeout=40)
        assert failure.returncode != 0
        assert current.is_symlink() and launcher.exists() and manifests[0].exists()
        assert timer.exists() and service.exists()
        commands.write_text("")

    run(bundle / "install.sh", "--uninstall", environment=scheduler_env)
    if sys.platform == "linux":
        assert commands.read_text().splitlines() == ["--user disable --now second-brain.timer",
                                                    "--user stop second-brain.service", "--user daemon-reload"]
        assert not service.exists() and not timer.exists()
    else:
        assert commands.read_text().splitlines() == ["unload " + str(agent)]
        assert not agent.exists()
    assert not first_build.exists() and not installed_path.exists() and not current.is_symlink()
    assert not launcher.exists() and not cli.exists()
    assert not manifests[0].exists() and not manifests[2].exists()
    assert unrelated_manifest.exists()
    assert (unrelated_build / "keep.txt").read_text() == "user file"
    assert library_config.read_text() == config_json
    assert saved_note.read_text() == "<!-- second-brain:daily-note -->\nMy replay notes.\n"
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT url FROM captures WHERE date = ?", (date,)).fetchall() == [(page,)]
    run(bundle / "install.sh", "--uninstall", environment=scheduler_env)
    run(bundle / "install.sh", "--extension-id", extension_id)
    assert message({"action": "ping"}, launcher) == {"pong": True}
    with sqlite3.connect(database) as db:
        assert db.execute("SELECT url FROM captures WHERE date = ?", (date,)).fetchall() == [(page,)]
