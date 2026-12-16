import { loadConfig } from './config.js';
import { restoreBackup } from './backup.js';

// Usage (stop the application first): node dist/cli.js restore <backup-file>
function main(args: string[]): number {
  const [command, backupFile] = args;
  if (command !== 'restore' || !backupFile) {
    console.error('Usage: node dist/cli.js restore <backup-file>');
    return 1;
  }
  const { databasePath } = loadConfig();
  if (databasePath === ':memory:') {
    console.error('DATABASE_PATH must point to a database file.');
    return 1;
  }
  const { safetyCopy } = restoreBackup(backupFile, databasePath);
  console.log(`Restored ${backupFile} to ${databasePath}.`);
  if (safetyCopy) console.log(`The previous database was saved as ${safetyCopy}.`);
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
