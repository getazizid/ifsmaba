import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { makePool, rows } from './db.js';
import { makeDrive } from './drive.js';
import { driveCleanup } from './drive-cleanup.js';
import { ensureTrashTable } from './trash.js';
import { ensureLearningJournals } from './migrate.js';

const config = loadConfig();
const drive = makeDrive(config.driveUrl, config.driveSecret);
const db = makePool();

try {
  await Promise.all([
    rows(db, 'SELECT 1 FROM web_sessions LIMIT 1'),
    rows(db, 'SELECT 1 FROM drive_cleanup LIMIT 1'),
    rows(db, 'SELECT password_hash, gender FROM students LIMIT 1'),
    rows(db, 'SELECT note FROM scores LIMIT 1'),
    rows(db, 'SELECT submission_mode FROM assignments LIMIT 1'),
    rows(db, 'SELECT 1 FROM submission_images LIMIT 1'),
    ensureTrashTable(db),
    ensureLearningJournals(db)
  ]);
  const cleanup = driveCleanup(db, drive);
  const timer = setInterval(cleanup, 60_000);
  timer.unref();
  void cleanup();
  const app = createApp(config, db, drive, cleanup);
  const server = app.listen(config.port, config.host, () => {
    console.log(`${config.appName} berjalan di http://${config.host}:${config.port}`);
  });
  server.on('error', async error => {
    clearInterval(timer);
    console.error('Server gagal berjalan:', error.code || error.name);
    await db.end();
    process.exitCode = 1;
  });
  const stop = () => {
    clearInterval(timer);
    app.locals.live.close();
    server.close(() => db.end().catch(() => { process.exitCode = 1; }));
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
} catch (error) {
  console.error('MySQL tidak siap:', error.code || error.name);
  await db.end();
  process.exitCode = 1;
}
