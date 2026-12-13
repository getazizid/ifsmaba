import { readFile } from 'node:fs/promises';
import mysql from 'mysql2/promise';
import { databaseConfig } from '../src/config.js';
import { ensureLearningJournals, migrateAssignmentSubmissionMode, migrateGradeClasses, migrateScoreNotes,
  migrateStudentGender, migrateStudentPasswords, migrateSubmissionImages } from '../src/migrate.js';
import { ensureTrashTable } from '../src/trash.js';

let connection;
try {
  connection = await mysql.createConnection({ ...databaseConfig(), multipleStatements: true });
  const schema = await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8');
  await connection.query(schema);
  await migrateStudentPasswords(connection);
  await migrateStudentGender(connection);
  await migrateGradeClasses(connection);
  await migrateScoreNotes(connection);
  await migrateAssignmentSubmissionMode(connection);
  await migrateSubmissionImages(connection);
  await ensureTrashTable(connection);
  await ensureLearningJournals(connection);
  console.log('Skema MySQL siap.');
} catch (error) {
  console.error('Inisialisasi MySQL gagal:', error.code || error.message);
  process.exitCode = 1;
} finally {
  await connection?.end();
}
