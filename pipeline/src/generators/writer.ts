import writeFileAtomic from 'write-file-atomic';
import { renameSync, promises as fs } from 'fs';
import path from 'path';
import { publishForDay, type DayPublishCheck } from '../privacy/publish-day.js';

export async function saveNote(filepath: string, content: string): Promise<void> {
  // Ensure directory exists
  await fs.mkdir(path.dirname(filepath), { recursive: true });
  // Atomic write via temp-file-then-rename (D-09)
  await writeFileAtomic(filepath, content, { encoding: 'utf8' });
}

export async function saveDayNote(date: string, filepath: string, content: string, isCurrent?: DayPublishCheck): Promise<boolean> {
  const directory = path.dirname(filepath);
  await fs.mkdir(directory, { recursive: true });
  const staging = await fs.mkdtemp(path.join(directory, '.second-brain-note-'));
  try {
    const temporary = path.join(staging, 'note');
    await saveNote(temporary, content);
    return publishForDay(date, () => renameSync(temporary, filepath), isCurrent);
  } finally {
    await fs.rm(staging, { recursive: true, force: true });
  }
}
