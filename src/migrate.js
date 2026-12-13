import { rows } from './db.js';

export async function ensureLearningJournals(db) {
  try {
    await rows(db, 'SELECT attendance FROM learning_journals LIMIT 0');
  } catch (error) {
    if (error.code === 'ER_BAD_FIELD_ERROR') {
      try {
        await rows(db, 'ALTER TABLE learning_journals ADD COLUMN attendance LONGTEXT NULL');
      } catch (alterError) {
        if (alterError.code !== 'ER_DUP_FIELDNAME') throw alterError;
      }
      return;
    }
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
    await rows(db, `CREATE TABLE IF NOT EXISTS learning_journals (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      lesson_date DATE NOT NULL,
      class_name VARCHAR(60) NOT NULL,
      topic VARCHAR(150) NOT NULL,
      activities TEXT NOT NULL,
      follow_up TEXT NOT NULL,
      attendance LONGTEXT NULL,
      INDEX journal_class_date (class_name, lesson_date, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  }
}

export async function migrateStudentPasswords(connection) {
  const [columns] = await connection.query("SHOW COLUMNS FROM students LIKE 'password_hash'");
  if (!columns.length) await connection.query('ALTER TABLE students ADD password_hash VARCHAR(255) DEFAULT NULL');
}

export async function migrateStudentGender(connection) {
  const [columns] = await connection.query("SHOW COLUMNS FROM students LIKE 'gender'");
  if (!columns.length) await connection.query('ALTER TABLE students ADD gender CHAR(1) DEFAULT NULL');
}

export async function migrateScoreNotes(connection) {
  const [columns] = await connection.query("SHOW COLUMNS FROM scores LIKE 'note'");
  if (!columns.length) await connection.query("ALTER TABLE scores ADD note VARCHAR(500) NOT NULL DEFAULT ''");
}

export async function migrateAssignmentSubmissionMode(connection) {
  const [columns] = await connection.query("SHOW COLUMNS FROM assignments LIKE 'submission_mode'");
  if (!columns.length) {
    await connection.query("ALTER TABLE assignments ADD submission_mode VARCHAR(20) NOT NULL DEFAULT 'image_or_note'");
  }
}

export async function migrateSubmissionImages(connection) {
  await connection.query(`CREATE TABLE IF NOT EXISTS submission_images (
    id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    submission_id INT UNSIGNED NOT NULL,
    drive_id VARCHAR(200) NOT NULL,
    image_type VARCHAR(30) NOT NULL,
    sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
    INDEX submission_order_idx (submission_id, sort_order, id),
    CONSTRAINT submission_images_submission FOREIGN KEY (submission_id) REFERENCES submissions (id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  await connection.query(`INSERT INTO submission_images (submission_id, drive_id, image_type, sort_order)
    SELECT s.id, s.drive_id, s.image_type, 0 FROM submissions s
    WHERE s.drive_id IS NOT NULL AND s.image_type IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM submission_images si WHERE si.submission_id = s.id)`);
}

export async function migrateGradeClasses(connection) {
  const [columns] = await connection.query("SHOW COLUMNS FROM grade_components LIKE 'class_name'");
  if (!columns.length) await connection.query("ALTER TABLE grade_components ADD class_name VARCHAR(60) NOT NULL DEFAULT ''");
  const [indexes] = await connection.query('SHOW INDEX FROM grade_components');
  const names = new Set(indexes.map(index => index.Key_name));
  for (const [index, columns] of [
    ['component_name_class', 'class_name, name'],
    ['component_assignment_class', 'assignment_id, class_name']
  ]) {
    if (!names.has(index)) await connection.query(`ALTER TABLE grade_components ADD UNIQUE KEY ${index} (${columns})`);
  }
  for (const index of ['name', 'assignment_id']) {
    if (names.has(index)) await connection.query(`ALTER TABLE grade_components DROP INDEX ${index}`);
  }
}
