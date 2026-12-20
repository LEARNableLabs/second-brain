"""Run the packaged app's offline smoke test on a clean Android emulator."""

import argparse
from datetime import date, timedelta
import hashlib
import json
from pathlib import Path
import re
import shutil
import struct
import subprocess
import tempfile
import time
from xml.etree import ElementTree


PACKAGE = 'org.learnablelabs.secondbrain'
MAIN = f'{PACKAGE}/.MainActivity'
SHARE = f'{PACKAGE}/.ShareActivity'
PICKER_PACKAGE = re.compile(r'com\.(?:android|google\.android)\.documentsui')
PLAYER = f'{PACKAGE}/.ReplayPlayerActivity'
WINDOW_XML = '/data/local/tmp/second-brain-test-window.xml'
SAMPLE_REPLAY = Path(__file__).resolve().parents[2] / 'shared/src/demo/sample-replay.json'
REVIEW_BUTTON = re.compile(r'\d{4}-\d{2}-\d{2} · 1 saved link')
TWO_LINK_REVIEW = re.compile(r'\d{4}-\d{2}-\d{2} · 2 saved links')
REFLECTION = 'Measure shade at noon'
PASSAGE = 'Compare readings at the same height'
SAMPLE_SHARE = ('-a', 'android.intent.action.SEND', '-t', 'text/plain', '-p', PACKAGE,
                '--es', 'android.intent.extra.TEXT', 'https://example.org/shade',
                '--es', 'android.intent.extra.SUBJECT', 'Shade-notes')


def adb(*args, check=True, binary=False, timeout=30):
    command = ['adb', *map(str, args)]
    result = subprocess.run(command, capture_output=True, timeout=timeout, text=not binary)
    if check and result.returncode != 0:
        raise RuntimeError(f'{command!r} failed: {result.stdout!r} {result.stderr!r}')
    return result.stdout


def wait_for(probe, description, seconds=20):
    end = time.monotonic() + seconds
    while True:
        value = probe()
        if value is not None and value is not False:
            return value
        if time.monotonic() >= end:
            raise AssertionError(f'Timed out waiting for {description}')
        time.sleep(0.3)


def has_no_default_network():
    report = adb('shell', 'dumpsys', 'connectivity')
    return any(line.strip() in ('Active default network: none', 'Active default network: null')
               for line in report.splitlines())


def screen():
    try:
        dump = adb('shell', 'uiautomator', 'dump', WINDOW_XML, check=False, timeout=12)
        if 'dumped to:' not in dump:
            return None
        xml = adb('exec-out', 'cat', WINDOW_XML, timeout=5)
    except subprocess.TimeoutExpired:
        return None
    return ElementTree.fromstring(xml)


def find_node(tree, attribute, pattern, package=PACKAGE):
    if tree is None:
        return None
    for node in tree.iter('node'):
        value = node.get(attribute, '')
        matches = value == pattern if isinstance(pattern, str) else pattern.fullmatch(value) is not None
        owner = node.get('package', '')
        from_package = owner == package if isinstance(package, str) else package.fullmatch(owner) is not None
        if matches and from_package and node.get('bounds') != '[0,0][0,0]':
            return node
    return None


def find_text(text):
    return wait_for(lambda: find_node(screen(), 'text', text), f'text {text!r}')


def bounds(node):
    return tuple(map(int, re.fullmatch(r'\[(\d+),(\d+)\]\[(\d+),(\d+)\]', node.attrib['bounds']).groups()))


def tap(node, *, timeout=30):
    left, top, right, bottom = bounds(node)
    adb('shell', 'input', 'tap', (left + right) // 2, (top + bottom) // 2, timeout=timeout)


def tap_text(text, scroll=False):
    tap(scroll_to_text(text) if scroll else find_text(text))


def keyboard_shown():
    return 'mInputShown=true' in adb('shell', 'dumpsys', 'input_method')


def hide_keyboard():
    if keyboard_shown():
        adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
        wait_for(lambda: not keyboard_shown(), 'the keyboard to close')


def verify_recall_draft_after_relaunch(entry, answer, response):
    field = wait_for(lambda: find_node(screen(), 'content-desc', 'Your answer (optional)'), 'recall answer field')
    tap(field)
    adb('shell', 'input', 'text', response.replace(' ', '%s'))
    find_text(response)
    if 'mInputShown=true' in adb('shell', 'dumpsys', 'input_method'):
        adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap_text('Back to lesson', scroll=True)
    scroll_to_text('Start recall')
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text(entry, scroll=True)
    tap_text('Start recall', scroll=True)
    find_text(response)
    scroll_to_text('Reveal answer')
    assert find_node(wait_for(screen, 'the reopened recall screen'), 'text', answer) is None


def capture_screenshot(directory, name):
    if directory is None:
        return
    image = adb('exec-out', 'screencap', '-p', binary=True)
    assert image.startswith(b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR'), 'Android screenshot has no PNG header'
    assert image.endswith(b'\x00\x00\x00\x00IEND\xaeB\x60\x82'), 'Android screenshot is incomplete'
    width, height = struct.unpack_from('>II', image, 16)
    assert 0 < width < height, f'Expected a portrait screenshot, received {width} × {height}'
    directory.mkdir(parents=True, exist_ok=True)
    (directory / name).write_bytes(image)


def scroll_to_text(text, attribute='text', *, backwards=False):
    def scrollable_screen():
        tree = screen()
        node = find_node(tree, attribute, text)
        scroll_view = find_node(tree, 'class', 'android.widget.ScrollView')
        if scroll_view is None:
            scroll_view = find_node(tree, 'class', 'android.widget.ListView')
        return (node, scroll_view) if node is not None or scroll_view is not None else None

    def stationary_node():
        nonlocal previous_bounds
        node = find_node(screen(), attribute, text)
        current_bounds = bounds(node) if node is not None else None
        stationary = current_bounds is not None and current_bounds == previous_bounds
        previous_bounds = current_bounds
        return node if stationary else None

    max_swipes = 5
    for swipe in range(max_swipes + 1):
        node, scroll_view = wait_for(scrollable_screen, f'{text!r} or a scroll view')
        if node is not None:
            # The keyboard or a collapsing passage can move the target even without a swipe.
            previous_bounds = bounds(node)
            return wait_for(stationary_node, f'{text!r} to settle after scrolling')
        if swipe == max_swipes:
            break
        left, top, right, bottom = bounds(scroll_view)
        x = (left + right) // 2
        height = bottom - top
        start, end = top + height * 4 // 5, top + height // 5
        if backwards:
            start, end = end, start
        adb('shell', 'input', 'swipe', x, start, x, end, 350)
    raise AssertionError(f'Could not find {text!r} after scrolling')


def focused(activity):
    report = adb('shell', 'dumpsys', 'activity', 'activities')
    return any('resumedactivity' in line.lower() and activity in line for line in report.splitlines())


def start_activity(*intent):
    command = intent or ('-n', MAIN)
    result = adb('shell', 'am', 'start', '-W', *command, timeout=120)
    if not intent and 'Status: timeout' in result:
        wait_for(lambda: focused(MAIN), 'the library activity after Android’s launch wait', seconds=60)
        return
    if 'Status: ok' not in result:
        raise AssertionError(result)


def rotate(rotation):
    adb('shell', 'wm', 'user-rotation', 'lock', rotation)
    wait_for(lambda: (tree := screen()) is not None and tree.get('rotation') == str(rotation),
             f'Android screen rotation {rotation}')


def stage_import_file(fixture, filename):
    destination = f'/sdcard/Download/{filename}'
    adb('shell', 'mkdir', '-p', '/sdcard/Download')
    adb('push', fixture, destination)
    adb('shell', 'am', 'broadcast', '-a', 'android.intent.action.MEDIA_SCANNER_SCAN_FILE',
        '-d', 'file://' + destination, check=False)
    return destination


def find_picker_file(tree, filename):
    label = find_node(tree, 'text', filename, PICKER_PACKAGE)
    if label is None:
        return None
    parents = {child: parent for parent in tree.iter() for child in parent}
    node = label
    while node in parents:
        node = parents[node]
        if node.get('resource-id', '').endswith(':id/item_root'):
            # Files can show a tile whose filename sits underneath the transparent system bar.
            return node
    return label


def select_import_file(name, extension='mp4'):
    wait_for(lambda: find_node(screen(), 'package', PICKER_PACKAGE, PICKER_PACKAGE),
             'Android file picker')
    filename = re.compile(re.escape(name) + r'(?:\.second-brain)?(?:\.' + re.escape(extension) + r')?')
    file = find_picker_file(screen(), filename)
    if file is None:
        menu = re.compile('Show roots|Open navigation drawer|Navigate up', re.IGNORECASE)
        tap(wait_for(lambda: find_node(screen(), 'content-desc', menu, PICKER_PACKAGE), 'file picker roots'))
        tap(wait_for(lambda: find_node(screen(), 'text', 'Downloads', PICKER_PACKAGE), 'Downloads location'))
        file = wait_for(lambda: find_picker_file(screen(), filename), 'staged import file')
    tap(file)
    wait_for(lambda: focused(MAIN), 'return from file picker')


def different_replay(fixture):
    movie = fixture.read_bytes()
    size, marker = struct.unpack('>I8s', movie[-12:])
    assert marker == b'SBMP4V01'
    offset = len(movie) - size - 36
    lesson = json.loads(movie[offset + 24:-12])
    lesson['lesson']['topic'] = 'Another replay from the same day'
    data = json.dumps(lesson, ensure_ascii=False).encode()
    return (movie[:offset] + struct.pack('>I4sI', 8, b'free', len(data) + 36) + movie[offset + 4:offset + 24]
            + data + struct.pack('>I8s', len(data), marker))


def phone_replay_contents(movie):
    size, marker = struct.unpack('>I8s', movie[-12:])
    assert marker == b'SBMP4V01'
    offset = len(movie) - size - 36
    assert struct.unpack('>I4s', movie[offset:offset + 8]) == (size + 36, b'uuid')
    assert movie[offset + 8:offset + 24].hex() == '8d6ee87dd43645b1aca8138a04e6992d'
    return movie[:offset], json.loads(movie[offset + 24:-12])


def reordered_replay(movie):
    video, lesson = phone_replay_contents(movie)
    # Change the movie without moving its tracks or obscuring the trailing transcript.
    end = len(video)
    if video.endswith(b'SBTXTV01'):
        transcript_size, = struct.unpack('>I', video[-12:-8])
        end -= transcript_size + 36
    video = video[:end] + struct.pack('>I4s', 8, b'free') + video[end:]
    lesson.setdefault('focusUrl', None)
    data = json.dumps(lesson, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()
    header = struct.pack('>I4s16s', len(data) + 36, b'uuid', bytes.fromhex('8d6ee87dd43645b1aca8138a04e6992d'))
    return video + header + data + struct.pack('>I8s', len(data), b'SBMP4V01')


def private_movies(directory):
    entries = adb('shell', 'run-as', PACKAGE, 'ls', '-1i', directory)
    return {name: inode for inode, name in (line.split(maxsplit=1) for line in entries.splitlines() if line.strip())
            if re.fullmatch(r'[a-f0-9]{64}\.mp4', name)}


def verify_replay_export(video, lesson):
    tap_text('Export lesson and video', scroll=True)
    save = re.compile('Save', re.IGNORECASE)
    tap(wait_for(lambda: find_node(screen(), 'text', save, PICKER_PACKAGE), 'save phone replay in Downloads'))
    exported = f"/sdcard/Download/{lesson['date']}.second-brain.mp4"

    def exported_data():
        movie = adb('exec-out', 'cat', exported, check=False, binary=True)
        return movie if movie.endswith(b'SBMP4V01') else None

    movie = wait_for(exported_data, 'exported phone replay')
    assert phone_replay_contents(movie) == (video, lesson)
    adb('shell', 'rm', exported)


def verify_replay_transcript(video):
    if not video.endswith(b'SBTXTV01'):
        return []
    size, = struct.unpack('>I', video[-12:-8])
    transcript = json.loads(video[-12 - size:-12])
    tap_text('Read the video transcript', scroll=True)
    find_text('Video transcript')
    find_text(transcript[0]['title'])
    find_text(transcript[0]['speech'][0])
    tap_text(re.compile('Done', re.IGNORECASE))
    return transcript


def import_phone_replay(fixture):
    original = fixture.read_bytes()
    original_video, sample = phone_replay_contents(original)
    recall_title = 'Can you explain the gap?'
    entry = sample['date'] + ' · ' + sample['lesson']['topic']
    name = 'second-brain-five-minute-recap'
    destination = stage_import_file(fixture, f'{name}.mp4')
    tap_text('Import replay')
    select_import_file(name)
    tap_text(entry, scroll=True)
    find_text('Watch replay video')
    transcript = verify_replay_transcript(original_video)
    recall_title = next((scene['title'] for scene in transcript
                         if sample['lesson']['question'] in scene['speech']), recall_title)

    video_directory = 'no_backup/replay-videos'
    before = private_movies(video_directory)
    assert len(before) == 1, 'Expected exactly one stored video after the first import'
    replacement = reordered_replay(original)
    replacement_video, _ = phone_replay_contents(replacement)
    with tempfile.TemporaryDirectory() as temporary:
        reordered = Path(temporary) / 'reordered.second-brain.mp4'
        reordered.write_bytes(replacement)
        staged_reordered = stage_import_file(reordered, reordered.name)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap_text('Import replay')
    select_import_file('reordered')
    def reimported_movies():
        movies = private_movies(video_directory)
        return movies if movies != before else None
    after = wait_for(reimported_movies, 'the reordered replay video to finish importing')
    assert after.keys() == before.keys(), 'Reordering JSON keys created a second replay video'
    adb('shell', 'rm', staged_reordered)
    tap_text(entry, scroll=True)
    find_text('Watch replay video')

    with tempfile.TemporaryDirectory() as temporary:
        mismatch = Path(temporary) / 'different.second-brain.mp4'
        mismatch.write_bytes(different_replay(fixture))
        staged = stage_import_file(mismatch, mismatch.name)
    tap_text('Replace video', scroll=True)
    select_import_file('different')
    find_text('Video belongs to another replay')
    tap_text(re.compile('OK', re.IGNORECASE))
    adb('shell', 'rm', staged)

    verify_replay_export(replacement_video, sample)
    print('PASS replaced the movie under the same replay and exported the replacement with its transcript', flush=True)

    # Confirm the imported movie plays from the private library after a restart.
    adb('shell', 'rm', destination)
    interrupted = '.import-12345.mp4'
    adb('shell', 'run-as', PACKAGE, 'touch', f'{video_directory}/{interrupted}')
    previous = adb('shell', 'run-as', PACKAGE, 'ls', '-a', video_directory).splitlines()
    assert interrupted in previous
    saved_movies = [name for name in previous if re.fullmatch(r'[a-f0-9]{64}\.mp4', name)]
    assert saved_movies, 'Expected a complete video before relaunch'
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    current = adb('shell', 'run-as', PACKAGE, 'ls', '-a', video_directory).splitlines()
    assert interrupted not in current, 'An interrupted video import remained after restart'
    assert len(saved_movies) == 1 and saved_movies[0] in current, 'Expected one completed video after recovery'
    stored_video = f'{video_directory}/{saved_movies[0]}'
    assert adb('exec-out', 'run-as', PACKAGE, 'cat', stored_video, binary=True) == replacement_video
    tap_text(entry, scroll=True)
    tap_text('Watch replay video')
    wait_for(lambda: focused(PLAYER), 'imported video activity')
    time.sleep(3)
    assert focused(PLAYER), 'The imported video activity exited during startup'
    wait_for(lambda: find_node(screen(), 'content-desc', 'Daily Replay video'), 'imported video surface')
    tap_text('Chapters')
    chapter_pattern = re.compile(r'(\d+):([0-5]\d) · ' + re.escape(recall_title))
    chapter = find_text(chapter_pattern)
    minutes, seconds = map(int, chapter_pattern.fullmatch(chapter.attrib['text']).groups())
    chapter_start = (minutes * 60 + seconds) * 1_000
    tap(chapter)
    wait_for(lambda: focused(PLAYER), 'return to the imported video from the chapter menu')
    try:
        rotate(1)
        wait_for(lambda: focused(PLAYER), 'imported video activity after rotation')
        wait_for(lambda: find_node(screen(), 'content-desc', 'Daily Replay video'), 'restored imported video surface')
        find_text('Chapters')
    finally:
        rotate(0)
    wait_for(lambda: focused(PLAYER), 'return to the imported video in portrait')
    tap_text('Start recall')
    find_text(sample['lesson']['question'])
    bookmark_path = f'{stored_video}.position'
    bookmark = adb('exec-out', 'run-as', PACKAGE, 'cat', bookmark_path, binary=True)
    _, _, position = struct.unpack('>qqi', bookmark)
    assert chapter_start - 2_000 <= position < chapter_start + 35_000, (chapter_start, position)
    response = 'Measure the air separately'
    verify_recall_draft_after_relaunch(entry, sample['lesson']['answer'], response)
    print('PASS reopened an unsaved recall draft after relaunch with the answer still hidden', flush=True)
    tap_text('Reveal answer', scroll=True)
    scroll_to_text(sample['lesson']['answer'])
    tap_text('Save answer to reflection', scroll=True)
    find_text('Answer saved to your reflection.')
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    find_text('Try the five-minute sample')
    tap_text(entry, scroll=True)
    tap_text('Your reflection', scroll=True)
    find_text(response)
    tap(scroll_to_text('Back to library', backwards=True))
    print('PASS imported a desktop phone replay, reopened its video offline through rotation, and kept the recall response after restart', flush=True)


def enter_recall_text(description, response):
    field = wait_for(lambda: find_node(screen(), 'content-desc', description), 'the recall input field')
    tap(field)
    adb('shell', 'input', 'text', response.replace(' ', '%s'), timeout=60)
    if 'mInputShown=true' in adb('shell', 'dumpsys', 'input_method'):
        adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    find_text(response)


def open_replay_visit(title, *, query=None):
    tap_text(re.compile(r'Browse \d+ captured items?'), scroll=True)
    if query:
        search = wait_for(lambda: find_node(screen(), 'content-desc', 'Search titles and sites'), 'capture search field')
        tap(search)
        adb('shell', 'input', 'text', query.replace(' ', '%s'))
        find_text(query)
    tap_text(re.compile(re.escape(title) + r'(?:\s+[^\n]+)?'), scroll=True)
    find_text('Source review')
    find_text(title)


def save_visit_takeaway(title, response, *, query=None):
    open_replay_visit(title, query=query)
    enter_recall_text('Your takeaway', response)
    tap_text('Save takeaway to reflection', scroll=True)
    find_text('Answer saved to your reflection.')


def verify_visit_takeaways(entry, topic):
    first_visit = 'Europa Clipper'
    second_visit = 'Streams API concepts'
    first_answer = 'Check the ice'
    second_answer = 'Read in chunks'
    followup = 'Compare the probes'
    first_question = f'What did you learn from “{first_visit}”?'
    second_question = f'What did you learn from “{second_visit}”?'

    save_visit_takeaway(first_visit, first_answer, query='EUROPA')
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    find_text(topic)
    save_visit_takeaway(second_visit, second_answer)
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text(entry, scroll=True)
    save_visit_takeaway(first_visit, followup)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    find_text(topic)
    tap_text('Your reflection', scroll=True)
    find_text(first_question)
    lines = [first_answer, second_question, second_answer, first_question, followup]
    find_text(re.compile(r'\s+'.join(map(re.escape, lines))))
    print('PASS reopened the app offline and kept the question with each saved visit takeaway', flush=True)


def verify_guided_video_recall(fixture):
    original_video, replay = phone_replay_contents(fixture.read_bytes())
    assert 'lesson' not in replay, 'Expected a guided replay without an authored lesson'
    source = next(capture for capture in replay['captures'] if capture['url'] == replay['focusUrl'])
    entry = f"{replay['date']} · Source review"
    title = source['title'].strip() or source['domain'] or source['url']
    question = f'What did you learn from “{title}”?'
    answer = 'Check the source'
    passage = 'Compare the reading with the saved source.'
    name = 'second-brain-guided-recap'

    destination = stage_import_file(fixture, f'{name}.mp4')
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    captured = {**source, 'source': 'manual', 'timestamp': 1, 'passage': {'text': passage, 'savedAt': 2}}
    backup = {
        'format': 'second-brain-browser-backup', 'version': 1, 'exportedAt': 3,
        'captures': {replay['date']: [captured]}, 'reflections': {}, 'removedDates': [],
    }
    with tempfile.TemporaryDirectory() as temporary:
        backup_file = Path(temporary) / 'guided-library.second-brain.json'
        backup_file.write_text(json.dumps(backup), encoding='utf-8')
        backup_path = stage_import_file(backup_file, backup_file.name)
        tap_text('Restore library backup', scroll=True)
        select_import_file('guided-library', 'json')
        # The restore runs in the background, so stopping the app before it finishes would lose the passage.
        scroll_to_text(replay['date'] + ' · 1 saved link', backwards=True)
        adb('shell', 'rm', backup_path)
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text('Import replay')
    select_import_file(name)
    scroll_to_text(entry)
    adb('shell', 'rm', destination)
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text(entry, scroll=True)
    tap_text('Watch replay video')
    wait_for(lambda: focused(PLAYER), 'the guided video activity')
    tap_text('Chapters')
    tap_text(re.compile(r'\d+:\d{2} · Check your reasoning'))
    tap(find_text('Start recall'), timeout=60)
    find_text(question)
    recall = wait_for(screen, 'the guided recall screen')
    assert find_node(recall, 'text', 'Reveal answer') is None
    assert find_node(recall, 'text', passage) is None
    print('PASS the imported guided video opened offline recall for its selected source', flush=True)

    enter_recall_text('Your answer (optional)', answer)
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(passage)
    scroll_to_text(answer, backwards=True)
    tap_text('Save answer to reflection', scroll=True)
    find_text('Answer saved to your reflection.')
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text(entry, scroll=True)
    tap_text('Your reflection', scroll=True)
    find_text(question)
    find_text(answer)
    tap_text('Back to library')
    tap_text(entry, scroll=True)
    verify_replay_export(original_video, replay)
    print('PASS playback opened guided recall offline, restored the source reflection after restart, and preserved the original video', flush=True)


def verify_installed_apks(apks, bundletool, device_spec=None):
    adb_path = Path(shutil.which('adb')).resolve()
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        expected = root / 'expected-apks'
        if device_spec is None:
            device_spec = root / 'device.json'
            subprocess.run(['java', '-jar', str(bundletool), 'get-device-spec', f'--adb={adb_path}', f'--output={device_spec}'],
                           check=True, timeout=60)
        subprocess.run(['java', '-jar', str(bundletool), 'extract-apks', f'--apks={apks}',
                        f'--device-spec={device_spec}', f'--output-dir={expected}'], check=True, timeout=60)
        expected_digests = sorted(hashlib.sha256(apk.read_bytes()).hexdigest() for apk in expected.rglob('*.apk'))
    installed = [line.removeprefix('package:') for line in adb('shell', 'pm', 'path', PACKAGE).splitlines()
                 if line.startswith('package:')]
    installed_digests = sorted(hashlib.sha256(adb('exec-out', 'cat', path, binary=True)).hexdigest() for path in installed)
    assert expected_digests and installed_digests == expected_digests, 'Installed APKs differ from the selected bundle APKs'


def run_release(apks, bundletool, replay, guided_replay=None, *, device_spec=None):
    adb_path = Path(shutil.which('adb')).resolve()
    subprocess.run(['java', '-jar', str(bundletool), 'install-apks', f'--apks={apks}', f'--adb={adb_path}'],
                   check=True, timeout=120)
    verify_installed_apks(apks, bundletool, device_spec)
    run_as = subprocess.run(['adb', 'shell', 'run-as', PACKAGE, 'id'], capture_output=True, text=True, timeout=30)
    assert run_as.returncode != 0 and 'not debuggable' in run_as.stdout + run_as.stderr, run_as
    wait_for(has_no_default_network, 'the offline Android emulator')
    print('PASS installed the exact non-debuggable APK set on an offline emulator', flush=True)

    original_video, sample = phone_replay_contents(replay.read_bytes())
    lesson = sample['lesson']
    entry = f"{sample['date']} · {lesson['topic']}"
    name = 'second-brain-release-recap'
    destination = stage_import_file(replay, f'{name}.mp4')
    start_activity()
    tap_text('Import replay')
    select_import_file(name)
    find_text(entry)
    print('PASS imported the release phone replay through Android Files', flush=True)
    adb('shell', 'rm', destination)
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text(entry, scroll=True)
    if verify_replay_transcript(original_video):
        print('PASS reopened the embedded narration transcript from the release APK', flush=True)
    verify_visit_takeaways(entry, lesson['topic'])
    tap_text('Back to library')
    tap_text(entry, scroll=True)
    tap_text('Watch replay video')
    wait_for(lambda: focused(PLAYER), 'the release video activity')
    tap_text('Chapters')  # Visible only after Android has prepared the video.
    tap_text(re.compile(r'\d+:\d{2} · Check your understanding'))
    find_text('Chapters')
    tap(find_text('Start recall'), timeout=60)
    find_text(lesson['question'])
    reveal = scroll_to_text('Reveal answer')
    assert find_node(wait_for(screen, 'the release recall screen'), 'text', lesson['answer']) is None
    tap(reveal)
    scroll_to_text(lesson['answer'])
    tap_text('Back to lesson', scroll=True)
    verify_replay_export(original_video, sample)
    print('PASS reopened the offline replay from the release APK, revealed the answer on request, '
          'and exported the original lesson and video', flush=True)
    if guided_replay:
        verify_guided_video_recall(guided_replay)


def review_imported_source_offline():
    today = date.fromisoformat(adb('shell', 'date', '+%Y-%m-%d').strip())
    day = (today - timedelta(days=1)).isoformat()
    source = 'https://example.org/planters'
    passage = 'Both pots must start with similar moisture'
    replay = {
        'format': 'second-brain-replay', 'version': 1, 'date': day, 'focusUrl': source,
        'captures': [{'url': source, 'title': 'Comparing two planters', 'domain': 'example.org', 'source': 'manual'}],
    }
    with tempfile.TemporaryDirectory() as temporary:
        fixture = Path(temporary) / 'guided.json'
        fixture.write_text(json.dumps(replay), encoding='utf-8')
        staged = stage_import_file(fixture, 'guided.second-brain.json')
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text('Import replay')
    select_import_file('guided', 'json')
    find_text('Review yesterday')
    find_text('Review today')
    tap_text('Review yesterday')
    tap_text('Add saved passage', scroll=True)
    field = wait_for(lambda: find_node(screen(), 'class', 'android.widget.EditText'), 'imported replay passage field')
    tap(field)
    adb('shell', 'input', 'text', passage.replace(' ', '%s'))
    tap_text(re.compile('Save passage', re.IGNORECASE))
    wait_for(lambda: 'mInputShown=true' not in adb('shell', 'dumpsys', 'input_method'),
             'the passage editor keyboard to close')
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(passage)
    adb('shell', 'rm', staged)
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text(day + ' · 1 saved link', scroll=True)
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(passage)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap_text('Review yesterday')
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(passage)
    print('PASS reopened a locally saved passage from both an imported guided replay and its original date', flush=True)


def restore_browser_backup_offline():
    day = '2026-04-10'
    removed_day = '2026-04-09'
    passage = 'Read both thermometers from the same height.'
    page = {
        'url': 'https://example.org/shade', 'title': 'Shade field guide', 'domain': 'example.org',
        'source': 'manual', 'timestamp': 1, 'passage': {'text': passage, 'savedAt': 2},
    }
    conversation = {
        'url': 'claude-code://conversation/compare%20measurements', 'title': 'Compare measurements',
        'domain': 'claude-code', 'source': 'manual', 'timestamp': 2,
    }
    reflection = {'prompt': 'How would you compare the air?', 'text': 'Keep the thermometers at the same height.'}
    browser_backup = {
        'format': 'second-brain-browser-backup', 'version': 1, 'exportedAt': 3,
        'captures': {day: [page, conversation]}, 'reflections': {day: reflection},
        'removedDates': [removed_day],
    }
    older_backup = {
        **browser_backup, 'captures': {removed_day: [page]}, 'reflections': {removed_day: reflection},
        'removedDates': [],
    }
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    staged = {}
    with tempfile.TemporaryDirectory() as temporary:
        for name, contents in [('browser-library', browser_backup), ('older-browser-library', older_backup)]:
            fixture = Path(temporary) / f'{name}.json'
            fixture.write_text(json.dumps(contents), encoding='utf-8')
            staged[name] = stage_import_file(fixture, f'{name}.second-brain.json')
    tap_text('Restore library backup', scroll=True)
    select_import_file('browser-library', 'json')
    scroll_to_text(day + ' · 2 saved links', backwards=True)
    adb('shell', 'rm', staged['browser-library'])

    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text(day + ' · 2 saved links', scroll=True)
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(passage)
    tap_text('Your reflection', scroll=True)
    find_text(reflection['prompt'])
    find_text(reflection['text'])
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    tap_text(conversation['title'] + ' · ' + day, scroll=True)
    find_text(conversation['title'])
    find_text('Recall one detail you want to remember. Where could you use it this week?')
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')

    tap_text('Restore library backup', scroll=True)
    select_import_file('older-browser-library', 'json')
    # Android returns to the same scroll position. The app queues export after the restore.
    tap_text('Export library backup', scroll=True)
    save = re.compile('Save', re.IGNORECASE)
    tap(wait_for(lambda: find_node(screen(), 'text', save, PICKER_PACKAGE), 'save the library backup in Downloads'))
    exported = '/sdcard/Download/second-brain-library-backup.json'

    def exported_backup():
        try:
            return json.loads(adb('exec-out', 'cat', exported, check=False))
        except json.JSONDecodeError:
            return None

    archive = wait_for(exported_backup, 'the exported library backup')
    restored = {capture['url']: capture for capture in archive['captures'][day]}
    assert restored[page['url']]['passage'] == page['passage']
    assert restored[conversation['url']]['title'] == conversation['title']
    assert archive['reflections'][day] == reflection
    assert removed_day in archive['removedDates']
    assert removed_day not in archive['captures'] and removed_day not in archive['reflections']
    adb('shell', 'rm', staged['older-browser-library'], exported)
    print('PASS restored a browser backup, reopened its review offline, and re-exported the mixed library', flush=True)


def go_offline():
    adb('shell', 'svc', 'wifi', 'disable')
    adb('shell', 'cmd', 'connectivity', 'airplane-mode', 'enable')
    wait_for(lambda: adb('shell', 'settings', 'get', 'global', 'airplane_mode_on').strip() == '1'
             and adb('shell', 'settings', 'get', 'global', 'wifi_on').strip() == '0'
             and has_no_default_network(), 'airplane mode with Wi-Fi off and no active network')


def run_upgrade(previous_apk, apk, phone_replay):
    assert 'Success' in adb('install', previous_apk, timeout=120)
    go_offline()
    start_activity()
    day = '2026-05-05'
    passage = 'Use matching instruments at both measurement sites.'
    question = 'What should you check before comparing the two readings?'
    response = 'Check the measurement height and the time.'
    capture = {'url': 'https://example.org/upgrade', 'title': 'An earlier field guide', 'domain': 'example.org',
               'source': 'manual', 'timestamp': 1, 'passage': {'text': passage, 'savedAt': 2}}
    with tempfile.TemporaryDirectory() as temporary:
        backup = Path(temporary) / 'upgrade-library.json'
        backup.write_text(json.dumps({
            'format': 'second-brain-library-backup', 'version': 1, 'exportedAt': 3,
            'captures': {day: [capture]}, 'reflections': {day: {'prompt': question, 'text': response}},
            'removedDates': [],
        }), encoding='utf-8')
        planted_backup = stage_import_file(backup, 'upgrade-library.second-brain.json')
    tap_text('Restore library backup', scroll=True)
    select_import_file('upgrade-library', 'json')
    tap_text(day + ' · 1 saved link', scroll=True)
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(passage)
    tap_text('Your reflection', scroll=True)
    find_text(question)
    find_text(response)
    tap_text('Back to library')

    source_media, replay = phone_replay_contents(phone_replay.read_bytes())
    name = 'upgrade-phone-replay'
    planted_movie = stage_import_file(phone_replay, f'{name}.second-brain.mp4')
    tap_text('Import replay', scroll=True)
    select_import_file(name)
    entry = replay['date'] + ' · ' + replay['lesson']['topic']
    tap_text(entry, scroll=True)
    find_text('Watch replay video')
    video_directory = 'no_backup/replay-videos'
    movies = private_movies(video_directory)
    assert len(movies) == 1, 'Expected one movie in the original private library'
    video_path = f'{video_directory}/{next(iter(movies))}'
    original_media = adb('exec-out', 'run-as', PACKAGE, 'cat', video_path, binary=True)
    assert original_media == source_media

    adb('shell', 'am', 'force-stop', PACKAGE)
    assert 'Success' in adb('install', '-r', apk, timeout=120)
    start_activity()
    assert adb('exec-out', 'run-as', PACKAGE, 'cat', video_path, binary=True) == original_media
    tap_text(day + ' · 1 saved link', scroll=True)
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(passage)
    tap_text('Your reflection', scroll=True)
    find_text(question)
    find_text(response)
    tap_text('Back to library')
    tap_text(entry, scroll=True)
    tap_text('Watch replay video')
    wait_for(lambda: focused(PLAYER), 'the private movie player after the update')
    wait_for(lambda: find_node(screen(), 'content-desc', 'Daily Replay video'), 'the restored video surface')
    find_text('Chapters')
    tap_text('Start recall')
    wait_for(lambda: not focused(PLAYER), 'recall after closing the restored video')
    verify_recall_draft_after_relaunch(entry, replay['lesson']['answer'], 'Compare both routes')
    adb('shell', 'rm', planted_backup, planted_movie)
    print('PASS preserved the offline library on APK upgrade and recovered a draft from the restored replay', flush=True)


def open_sample():
    def lesson(tree):
        return find_node(tree, 'text', 'Sample day · Fictional activity')

    def button_or_lesson():
        tree = screen()
        button = find_node(tree, 'text', 'Try the five-minute sample')
        return button if button is not None else lesson(tree)

    # A tap can be dropped while a slow emulator is still settling after launch.
    for attempt in range(3):
        target = wait_for(button_or_lesson, 'the sample button or lesson')
        if target.get('text') != 'Try the five-minute sample':
            return target
        tap(target)
        try:
            return wait_for(lambda: lesson(screen()), 'the sample lesson')
        except AssertionError:
            if attempt == 2:
                raise


def run_sample(listing_screenshots=None, *, verify_rotation=True):
    open_sample()
    sample = json.loads(SAMPLE_REPLAY.read_text(encoding='utf-8'))
    sample_lesson = sample['lesson']
    if verify_rotation:
        try:
            rotate(1)
            find_text('Sample day · Fictional activity')
        finally:
            rotate(0)
    find_text(sample_lesson['topic'])
    capture_screenshot(listing_screenshots, '01-daily-replay.png')
    scroll_to_text(f"Browse {len(sample['captures'])} captured items")
    open_replay_visit('Europa Clipper', query='NASA.GOV')
    tap_text('Back to replay')
    find_text(sample_lesson['topic'])
    print('PASS reopened the offline sample lesson after reviewing a captured visit', flush=True)
    tap_text('Read the video transcript', scroll=True)
    find_text('Video transcript')
    find_text('Nine captures. One question.')
    tap_text(re.compile('Done', re.IGNORECASE))
    find_text(sample_lesson['topic'])
    print('PASS opened the offline sample transcript', flush=True)
    tap_text('Watch the five-minute sample')
    wait_for(lambda: focused(PLAYER), 'the bundled video activity')
    tap_text('Chapters')
    tap_text(re.compile(r'\d+:\d{2} · A fifteen-degree gap'))
    find_text('Chapters')
    print('PASS opened the offline player and selected the worked-example chapter', flush=True)
    tap_text('Start recall')
    wait_for(lambda: not focused(PLAYER), 'return from the video to recall')
    find_text(sample_lesson['question'])
    reveal = scroll_to_text('Reveal answer')
    assert find_node(wait_for(screen, 'the recall screen'), 'text', sample_lesson['answer']) is None
    capture_screenshot(listing_screenshots, '02-recall.png')
    tap(reveal)
    scroll_to_text(sample_lesson['answer'])
    tap_text('Back to lesson', scroll=True)
    find_text(sample_lesson['topic'])
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    find_text('Try the five-minute sample')
    print('PASS entered recall from the video and checked the answer before and after reveal', flush=True)


def run_minimum(apk):
    assert adb('shell', 'getprop', 'ro.build.version.sdk').strip() == '26', 'Expected Android API 26'
    assert 'Success' in adb('install', apk, timeout=120)
    # Android 8's Wi-Fi service does not grant the shell user permission to switch networks.
    adb('root')
    adb('wait-for-device', timeout=60)
    wait_for(lambda: adb('shell', 'id', '-u', check=False).strip() == '0',
             'root ADB on the debuggable Android 8 system image', seconds=60)
    adb('shell', 'svc', 'wifi', 'disable')
    adb('shell', 'svc', 'data', 'disable')
    wait_for(has_no_default_network, 'Android 8 to disconnect from the network')
    start_activity(*SAMPLE_SHARE)
    wait_for(lambda: focused(SHARE), 'the share confirmation activity')
    find_text('Save this link?')
    field = wait_for(lambda: find_node(screen(), 'class', 'android.widget.EditText'), 'share passage field')
    tap(field)
    wait_for(lambda: (field if (field := find_node(screen(), 'class', 'android.widget.EditText')) is not None
                      and field.get('focused') == 'true' else None), 'the focused share passage field')
    entered = ''
    for word in PASSAGE.split():
        adb('shell', 'input', 'text', ('%s' if entered else '') + word)
        entered = (entered + ' ' + word).strip()
        find_text(entered)
    tap_text(re.compile('Save', re.IGNORECASE))
    wait_for(lambda: not focused(SHARE), 'the saved share to return')
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    tap_text('Review today')
    find_text('Shade-notes')
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(PASSAGE)
    print('PASS Android 8 reopened a shared source and its passage offline after relaunch', flush=True)
    tap(scroll_to_text('Back to library', backwards=True))
    run_sample(verify_rotation=False)

    date = '2024-04-10'
    with tempfile.TemporaryDirectory() as temporary:
        fixture = Path(temporary) / 'minimum-library.second-brain.json'
        fixture.write_text(json.dumps({'captures': {date: [{
            'url': 'https://example.org/route-notebook', 'title': 'Route notebook', 'timestamp': 1,
        }]}, 'exportedAt': 2}), encoding='utf-8')
        staged = stage_import_file(fixture, fixture.name)
    tap_text('Restore library backup', scroll=True)
    select_import_file('minimum-library', 'json')
    tap_text(f'{date} · 1 saved link', scroll=True)
    find_text('Route notebook')
    adb('shell', 'rm', staged)
    print('PASS Android 8 restored a JSON backup through its file picker offline', flush=True)
    restore_browser_backup_offline()


def run(apk, phone_replay, listing_screenshots=None):
    assert 'Success' in adb('install', apk, timeout=120)
    go_offline()
    start_activity()
    run_sample(listing_screenshots)
    if phone_replay:
        import_phone_replay(phone_replay)

    start_activity(*SAMPLE_SHARE)
    wait_for(lambda: focused(SHARE), 'the share confirmation activity')
    find_text('Save this link?')
    tap_text(re.compile('Cancel', re.IGNORECASE))
    wait_for(lambda: not focused(SHARE), 'the canceled share to return')
    start_activity()
    library = wait_for(lambda: tree if find_node(tree := screen(), 'text', 'Save a link') is not None else None,
                       'the library after canceling a share')
    assert find_node(library, 'text', REVIEW_BUTTON) is None, 'Cancel saved the link'

    start_activity(*SAMPLE_SHARE)
    find_text('Save this link?')
    try:
        rotate(1)
        find_text('https://example.org/shade')
        tap_text(re.compile('Save', re.IGNORECASE))
        wait_for(lambda: not focused(SHARE), 'the saved share to return')
    finally:
        rotate(0)
    start_activity()
    review = find_text(REVIEW_BUTTON)
    print('PASS canceled an offline share and saved a second share after rotation', flush=True)
    day = review.attrib['text'].split(' · ')[0]
    tap_text('Review today')
    find_text('Shade-notes')
    tap_text('Add saved passage', scroll=True)
    field = wait_for(lambda: find_node(screen(), 'class', 'android.widget.EditText'), 'saved passage field')
    tap(field)
    adb('shell', 'input', 'text', PASSAGE.replace(' ', '%s'))
    tap_text(re.compile('Save passage', re.IGNORECASE))
    wait_for(lambda: 'mInputShown=true' not in adb('shell', 'dumpsys', 'input_method'),
             'the passage editor keyboard to close')
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(PASSAGE)
    tap_text('Hide saved passage', scroll=True)
    tap_text('Your reflection', scroll=True)
    prompt = 'What will you remember or try after revisiting “Shade-notes”?'
    find_text(prompt)
    field = wait_for(lambda: find_node(screen(), 'class', 'android.widget.EditText'), 'reflection field')
    tap(field)
    adb('shell', 'input', 'text', REFLECTION.replace(' ', '%s'))
    try:
        rotate(1)
        find_text(REFLECTION)
    finally:
        rotate(0)
    find_text(REFLECTION)
    tap_text('Save reflection', scroll=True)
    find_text(REFLECTION)

    start_activity('-a', 'android.intent.action.SEND', '-t', 'text/plain', '-p', PACKAGE,
                   '--es', 'android.intent.extra.TEXT', 'https://example.org/more-recent',
                   '--es', 'android.intent.extra.SUBJECT', 'Newer-link')
    find_text('Save this link?')
    tap_text(re.compile('Save', re.IGNORECASE))
    wait_for(lambda: not focused(SHARE), 'the newer link to save')
    adb('shell', 'am', 'force-stop', PACKAGE)
    start_activity()
    find_text(TWO_LINK_REVIEW)
    tap_text('Review today')
    find_text('2 saved links')
    tap_text('Choose a source')
    tap_text('Newer-link')
    find_text('Newer-link')
    tap_text('Choose a source')
    tap_text('Shade-notes')
    tap_text('Show saved passage', scroll=True)
    scroll_to_text(PASSAGE)
    adb('shell', 'input', 'keyevent', 'KEYCODE_BACK')
    find_text(TWO_LINK_REVIEW)
    tap(scroll_to_text('Search saved reflections', attribute='content-desc'))
    adb('shell', 'input', 'text', 'SHADE%snoon')
    scroll_to_text('1 reflection found.')
    # The result can be listed while it is still behind the keyboard, where a tap would type a letter.
    hide_keyboard()
    tap_text(day, scroll=True)
    find_text(prompt)
    find_text(REFLECTION)
    print('PASS resolved a share intent, saved a link, and found its reflection by searching offline', flush=True)
    review_imported_source_offline()
    restore_browser_backup_offline()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path, help='APK or bundletool .apks file')
    parser.add_argument('--phone-replay', type=Path)
    parser.add_argument('--guided-phone-replay', type=Path, help='Also exercise offline recall in an imported guided video')
    parser.add_argument('--bundletool', type=Path, help='Install a non-debuggable .apks set on an offline emulator')
    parser.add_argument('--bundle-device-spec', type=Path, help='Use the device spec that was used to build the APK set')
    parser.add_argument('--upgrade-from', type=Path, help='Exercise an in-place update from an earlier compatible debug APK instead of a fresh install')
    parser.add_argument('--diagnostics', type=Path, required=True)
    parser.add_argument('--listing-screenshots', type=Path, help='Save portrait screenshots of the bundled lesson and recall prompt')
    parser.add_argument('--minimum-sdk', action='store_true', help='Check the offline sample, sharing, and backup restore on Android API 26')
    options = parser.parse_args()
    if options.bundletool and (
        not options.phone_replay or options.upgrade_from or options.minimum_sdk or options.listing_screenshots
    ):
        parser.error('--bundletool requires --phone-replay and runs the release bundle checks only')
    if options.guided_phone_replay and not options.bundletool:
        parser.error('--guided-phone-replay requires --bundletool')
    if options.bundle_device_spec and not options.bundletool:
        parser.error('--bundle-device-spec requires --bundletool')
    if options.upgrade_from and not options.phone_replay:
        parser.error('--upgrade-from requires --phone-replay')
    if options.upgrade_from and options.listing_screenshots:
        parser.error('--listing-screenshots requires a fresh install')
    if options.minimum_sdk and (options.upgrade_from or options.phone_replay or options.listing_screenshots):
        parser.error('--minimum-sdk runs the offline sample, share, and backup restore checks only')
    emulator = adb('shell', 'getprop', 'ro.boot.qemu').strip() or adb('shell', 'getprop', 'ro.kernel.qemu').strip()
    if emulator != '1' or adb('shell', 'pm', 'path', PACKAGE, check=False).startswith('package:'):
        parser.error('Use an Android emulator without an existing Second Brain installation')
    try:
        if options.bundletool:
            run_release(options.package, options.bundletool, options.phone_replay, options.guided_phone_replay,
                        device_spec=options.bundle_device_spec)
        elif options.upgrade_from:
            run_upgrade(options.upgrade_from, options.package, options.phone_replay)
        elif options.minimum_sdk:
            run_minimum(options.package)
        else:
            run(options.package, options.phone_replay, options.listing_screenshots)
        assert has_no_default_network(), 'The emulator reconnected during the offline smoke run'
    except (RuntimeError, AssertionError, subprocess.SubprocessError, ElementTree.ParseError):
        options.diagnostics.mkdir(parents=True, exist_ok=True)
        for filename, args in (
            ('screen.png', ('exec-out', 'screencap', '-p')),
            ('activity.txt', ('shell', 'dumpsys', 'activity', 'activities')),
            ('crash.txt', ('logcat', '-d', '-b', 'crash')),
            ('app-errors.txt', ('logcat', '-d', '-b', 'events', '-s', 'am_anr', 'am_crash')),
        ):
            try:
                (options.diagnostics / filename).write_bytes(adb(*args, check=False, binary=True))
            except subprocess.TimeoutExpired:
                pass
        raise
