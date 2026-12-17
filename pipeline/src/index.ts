import { Command, Option } from 'commander';
import { backupCommand, restoreBackupCommand } from './commands/backup.js';
import { exportCommand } from './commands/export.js';
import { generateCommand } from './commands/generate.js';
import { fetchCommand } from './commands/fetch.js';
import { curateCommand } from './commands/curate.js';
import { captureConversationCommand } from './commands/capture-conversation.js';
import { emailCommand } from './commands/email.js';
import { searchCommand } from './commands/search.js';
import { recapCommand } from './commands/recap.js';
import { videoDoctor } from './replay/video-tools.js';
import { removeDay } from './privacy/remove-day.js';

const program = new Command();

program
  .name('second-brain')
  .description('Second Brain CLI - automated knowledge capture pipeline')
  .version('0.1.0');

program
  .command('export')
  .description('Import a legacy export.json snapshot (browser captures sync automatically)')
  .option('--dry-run', 'Show what would be exported without writing to database')
  .option('--dry', 'Alias for --dry-run')
  .action((options) => exportCommand({ dryRun: options.dryRun || options.dry }));

program
  .command('import <file>')
  .description('Restore a browser capture backup into the local database')
  .option('--dry', 'Preview the capture count without importing')
  .action((file, options) => exportCommand({ file, dryRun: options.dry }));

program
  .command('backup <directory>')
  .description('Save the desktop database, generated notes, and replays to a new local directory')
  .action(backupCommand);

program
  .command('restore-backup <backup-directory> <new-data-directory>')
  .description('Restore a desktop backup into a new local Second Brain profile')
  .action(restoreBackupCommand);

program
  .command('generate')
  .description('Generate daily notes from captured browsing data')
  .option('--date <YYYY-MM-DD>', 'Generate note for specific date (defaults to today)')
  .option('--dry', 'Preview generated markdown without writing files')
  .option('--local-only', 'Write the note without running Git hooks')
  .action(generateCommand);

program
  .command('fetch')
  .description('Fetch full page content for captured URLs')
  .option('--date <YYYY-MM-DD>', 'Fetch content for specific date (defaults to today)')
  .option('--dry', 'Show what would be fetched without fetching')
  .action(fetchCommand);

program
  .command('curate')
  .description('Generate AI-curated summary for daily note')
  .option('--date <YYYY-MM-DD>', 'Curate for specific date (defaults to today)')
  .option('--dry', 'Preview the note without writing files. Uses the configured AI provider')
  .option('--eod', 'Generate a finished end-of-day summary')
  .option('--local-only', 'Use Ollama on this computer with its cloud features disabled')
  .addOption(new Option('--scheduled', 'Use local curation and skip unchanged inputs').conflicts('dry'))
  .action(async (options) => { await curateCommand(options); });

program
  .command('capture-conversation')
  .description('Capture an AI conversation topic to the daily note')
  .requiredOption('--topic <topic>', 'Conversation topic')
  .option('--summary <summary>', 'Brief summary of the conversation')
  .action(captureConversationCommand);

program
  .command('email')
  .description('Send morning email digest of yesterday\'s highlights')
  .option('--date <YYYY-MM-DD>', 'Send digest for specific date (defaults to yesterday)')
  .option('--dry', 'Preview the digest without sending email')
  .option('--to <email>', 'Recipient (defaults to configured recipient or signed-in Gmail user)')
  .action(emailCommand);

program
  .command('doctor')
  .description('Check the local tools needed for browser video and phone replays')
  .action(videoDoctor);

program
  .command('recap')
  .description('Create an offline Daily Replay slideshow')
  .option('--date <YYYY-MM-DD>', 'Replay date (defaults to yesterday)')
  .option('--dry', 'Print the replay without writing it')
  .addOption(new Option('--bundle', 'Write a portable JSON replay for offline transfer').conflicts(['video', 'mp4']))
  .option('--video', 'Render a local narrated video, or embed the bundled sample with --demo')
  .addOption(new Option('--mp4', 'Save a captioned MP4 with the lesson and sources for phone import').conflicts('video'))
  .addOption(new Option('--standalone', 'Save one offline HTML file with the video, sources, and recall')
    .conflicts(['bundle', 'video', 'mp4', 'scheduled', 'demo']))
  .addOption(new Option('--scheduled', 'Refresh the local lesson and render video if enabled')
    .conflicts(['bundle', 'video', 'mp4', 'dry', 'ifMissing']))
  .addOption(new Option('--demo', 'Print a sample replay, or a phone-importable sample with --mp4').conflicts(['date', 'ifMissing', 'bundle', 'scheduled']))
  .addOption(new Option('--generated', 'Render the sample using the daily video layout').conflicts('dry'))
  .addOption(new Option('--if-missing', 'Skip dates that already have a replay').conflicts('dry'))
  .action(recapCommand);

program
  .command('search <query>')
  .description('Search captured pages and daily notes')
  .option('--from <YYYY-MM-DD>', 'Only results from this date onward')
  .option('--to <YYYY-MM-DD>', 'Only results up to this date')
  .option('--domain <domain>', 'Filter to specific domain')
  .option('--limit <n>', 'Max results per source (default 20)')
  .option('--notes-only', 'Search only daily note files')
  .option('--db-only', 'Search only the captures database')
  .action(searchCommand);

program
  .command('remove-day')
  .description('Remove a day from the desktop database and the configured replay folder')
  .requiredOption('--date <YYYY-MM-DD>', 'Day to remove')
  .requiredOption('--confirm <YYYY-MM-DD>', 'Repeat the date to confirm removal')
  .action(async ({ date, confirm }) => {
    if (date !== confirm) throw new Error('Confirmation must match the date to remove');
    await removeDay(date);
    console.error(`Removed desktop data for ${date}`);
  });

program.parseAsync().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
