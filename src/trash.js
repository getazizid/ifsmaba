import { rows, transaction } from './db.js';
import { UserError } from './domain.js';
import { checkComponentRules } from './grade-rules.js';

export const trashKinds = {
  assignment: { label: 'Tugas', table: 'assignments', key: 'assignment_id' },
  student: { label: 'Siswa', table: 'students', key: 'student_id' },
  submission: { label: 'Pengumpulan', table: 'submissions', key: 'id' },
  journal: { label: 'Jurnal pembelajaran', table: 'learning_journals', key: 'id' },
  component: { label: 'Komponen nilai', table: 'grade_components', key: 'component_id' },
  score: { label: 'Nilai', table: 'scores', key: 'student_id' }
};

const restoreColumns = {
  students: ['id', 'nisn', 'name', 'class_name', 'gender', 'active', 'password_hash'],
  assignments: ['id', 'title', 'description', 'class_name', 'due_at', 'submission_mode', 'published'],
  learning_journals: ['id', 'lesson_date', 'class_name', 'topic', 'activities', 'follow_up', 'attendance'],
  grade_components: ['id', 'name', 'class_name', 'weight', 'assignment_id'],
  submissions: ['id', 'assignment_id', 'student_id', 'note', 'drive_id', 'image_type', 'submitted_at'],
  submission_images: ['id', 'submission_id', 'drive_id', 'image_type', 'sort_order'],
  scores: ['student_id', 'component_id', 'score', 'note']
};

export async function ensureTrashTable(db) {
  try {
    await rows(db, 'SELECT id FROM trash_items LIMIT 0');
  } catch (error) {
    if (error.code !== 'ER_NO_SUCH_TABLE') throw error;
    await rows(db, `CREATE TABLE IF NOT EXISTS trash_items (
      id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      kind VARCHAR(20) NOT NULL,
      label VARCHAR(180) NOT NULL,
      detail VARCHAR(260) NOT NULL,
      submission_count INT UNSIGNED NOT NULL,
      score_count INT UNSIGNED NOT NULL,
      payload LONGTEXT NOT NULL,
      deleted_at DATETIME NOT NULL,
      INDEX trash_kind_id (kind, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`);
  }
}

function snapshotRows(conn, table, field, id) {
  return rows(conn, `SELECT * FROM ${table} WHERE ${field} = ? FOR UPDATE`, [id]);
}

async function archiveSubmissionRows(conn, payload, key, id) {
  payload.submissions = await rows(conn, `SELECT s.*, a.class_name AS saved_assignment_class, st.class_name AS saved_student_class
    FROM submissions s JOIN assignments a ON a.id = s.assignment_id JOIN students st ON st.id = s.student_id
    WHERE s.${key} = ? FOR UPDATE`, [id]);
  payload.submission_images = await rows(conn, `SELECT si.* FROM submission_images si
    JOIN submissions s ON s.id = si.submission_id WHERE s.${key} = ? FOR UPDATE`, [id]);
}

async function trashDescription(conn, kind, record) {
  if (kind === 'assignment') return [record.title, record.class_name || 'Semua kelas'];
  if (kind === 'journal') return [record.topic, record.class_name];
  if (kind === 'student' || kind === 'component') return [record.name, record.class_name || 'Semua kelas'];
  const [student] = await rows(conn, 'SELECT name, class_name FROM students WHERE id = ?', [record.student_id]);
  const [related] = kind === 'submission'
    ? await rows(conn, 'SELECT title AS name FROM assignments WHERE id = ?', [record.assignment_id])
    : await rows(conn, 'SELECT name FROM grade_components WHERE id = ?', [record.component_id]);
  return [student.name, `${student.class_name} · ${related.name}`];
}

// Call inside the transaction that removes the live records.
export async function moveToTrash(conn, kind, id, { allowGlobalAssignment = false, componentId, beforeDeadline = false } = {}) {
  const { table, key, label } = trashKinds[kind];
  const [record] = kind === 'score'
    ? await rows(conn, 'SELECT * FROM scores WHERE student_id = ? AND component_id = ? FOR UPDATE', [id, componentId])
    : await snapshotRows(conn, table, 'id', id);
  if (!record) throw new UserError(`${label} tidak ditemukan.`);
  if (kind === 'assignment' && record.class_name === null && !allowGlobalAssignment) {
    throw new UserError('Tugas ini berlaku untuk semua kelas. Buka filter Semua kelas untuk menghapusnya.');
  }

  const payload = { [table]: [record] };
  if (kind === 'assignment' || kind === 'student' || kind === 'submission') {
    await archiveSubmissionRows(conn, payload, key, id);
  }
  if (kind === 'student' || kind === 'component') payload.scores = await snapshotRows(conn, 'scores', key, id);
  if (kind === 'assignment') {
    const links = await rows(conn, 'SELECT id FROM grade_components WHERE assignment_id = ? FOR UPDATE', [id]);
    payload.linkedComponents = links.map(item => item.id);
  }
  const [name, detail] = await trashDescription(conn, kind, record);
  await rows(conn, `INSERT INTO trash_items (kind, label, detail, submission_count, score_count, payload, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP())`,
  [kind, name, detail, payload.submissions?.length ?? 0, payload.scores?.length ?? 0, JSON.stringify(payload)]);

  if (kind === 'score') {
    await rows(conn, 'DELETE FROM scores WHERE student_id = ? AND component_id = ?', [id, componentId]);
  } else if (kind === 'submission' && beforeDeadline) {
    const result = await rows(conn, `DELETE FROM submissions WHERE id = ? AND EXISTS
      (SELECT 1 FROM assignments WHERE id = ? AND (due_at IS NULL OR due_at > UTC_TIMESTAMP()))`, [id, record.assignment_id]);
    if (!result.affectedRows) throw new UserError('Tenggat sudah lewat. Jawaban tidak bisa dihapus.');
  } else {
    if (kind === 'assignment' || kind === 'student') await rows(conn, `DELETE FROM submissions WHERE ${key} = ?`, [id]);
    if (kind === 'student' || kind === 'component') await rows(conn, `DELETE FROM scores WHERE ${key} = ?`, [id]);
    if (payload.linkedComponents?.length) await rows(conn, 'UPDATE grade_components SET assignment_id = NULL WHERE assignment_id = ?', [id]);
    await rows(conn, `DELETE FROM ${table} WHERE id = ?`, [id]);
  }
  return `${label} dipindahkan ke Sampah.`;
}

async function insertArchivedRows(conn, table, records) {
  const columns = restoreColumns[table];
  for (let offset = 0; offset < records.length; offset += 100) {
    const batch = records.slice(offset, offset + 100);
    const group = '(' + columns.map(() => '?').join(', ') + ')';
    const values = batch.flatMap(record => columns.map(column => {
      const value = record[column] ?? null;
      if (value && column === 'lesson_date') return value.slice(0, 10);
      return value && (column === 'due_at' || column === 'submitted_at') ? new Date(value) : value;
    }));
    await rows(conn, `INSERT INTO ${table} (${columns.join(', ')}) VALUES ${batch.map(() => group).join(', ')}`, values);
  }
}

async function checkSubmissionScopes(conn, submissions) {
  const ids = [...new Set(submissions.map(record => record.assignment_id))];
  if (!ids.length) return;
  const assignments = await rows(conn, `SELECT id, class_name FROM assignments WHERE id IN (${ids.map(() => '?').join(', ')}) LOCK IN SHARE MODE`, ids);
  const current = new Map(assignments.map(item => [item.id, item.class_name]));
  for (const record of submissions) {
    const className = current.get(record.assignment_id);
    if (className && className !== record.saved_assignment_class && className !== record.saved_student_class) {
      throw new UserError('Kelas tujuan tugas telah berubah. Periksa cakupan tugas sebelum memulihkan pengumpulannya.');
    }
  }
}

export async function restoreFromTrash(db, id) {
  try {
    return await transaction(db, async conn => {
      await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
      const [item] = await rows(conn, 'SELECT kind, payload FROM trash_items WHERE id = ? FOR UPDATE', [id]);
      if (!item) throw new UserError('Data ini sudah dipulihkan atau tidak ditemukan di Sampah.');
      const payload = JSON.parse(item.payload);
      for (const component of payload.grade_components ?? []) {
        await checkComponentRules(conn, { className: component.class_name, weight: component.weight, assignment: component.assignment_id });
      }
      for (const table of Object.keys(restoreColumns)) {
        if (table === 'submissions') await checkSubmissionScopes(conn, payload.submissions ?? []);
        await insertArchivedRows(conn, table, payload[table] ?? []);
      }
      if (payload.linkedComponents?.length) {
        const ids = payload.linkedComponents;
        const result = await rows(conn, `UPDATE grade_components SET assignment_id = ?
          WHERE assignment_id IS NULL AND id IN (${ids.map(() => '?').join(', ')})`, [payload.assignments[0].id, ...ids]);
        if (result.affectedRows !== ids.length) {
          throw new UserError('Pulihkan komponen nilai terkait atau periksa tautan tugasnya sebelum memulihkan tugas ini.');
        }
      }
      await rows(conn, 'DELETE FROM trash_items WHERE id = ?', [id]);
      return `${trashKinds[item.kind].label} dipulihkan.`;
    });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      throw new UserError('Data aktif yang sama sudah ada. Periksa data tersebut sebelum memulihkan agar data terbaru tetap tersimpan.');
    }
    if (error.code === 'ER_NO_REFERENCED_ROW_2') {
      throw new UserError('Pulihkan dulu data terkait, seperti siswa, tugas, atau komponen nilai.');
    }
    throw error;
  }
}
