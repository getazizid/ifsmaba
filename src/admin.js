import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { csrf, failForm, findId, flash, loginLimit, requireRole, signIn } from './app.js';
import { rows, transaction } from './db.js';
import { dateInput, formatDate, formatNumber, genderValue, gradeSummary, hashPassword, hundredths, idValue, mark, nisnValue, parseDate,
  submissionModeValue, textValue, UserError, verifyPassword } from './domain.js';
import { imageExtensions, imageType, uploadImageForm } from './drive.js';
import { queueDriveRemoval } from './drive-cleanup.js';
import { importStudents, readStudentWorkbook, studentTemplate, uploadStudentWorkbook, xlsxMime } from './student-workbook.js';
import { gradeTemplateFor, importGrades, readGradeWorkbook, uploadGradeWorkbook } from './grade-workbook.js';

const missing = res => res.status(404).render('error', {
  title: 'Data tidak ditemukan', message: 'Data tersebut tidak tersedia.'
});

function form(back, operation, errorBack = back) {
  return async (req, res) => {
    const location = typeof back === 'function' ? back(req) : back;
    try {
      const message = await operation(req);
      req.app.locals.live.publish();
      flash(req, 'success', message);
      res.redirect(303, location);
    } catch (error) {
      failForm(req, res, error, typeof errorBack === 'function' ? errorBack(req) : errorBack);
    }
  };
}

function filter(req) {
  return typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
}

const pageSize = 30;

function pageOffset(page) {
  return (page - 1) * pageSize;
}

function pageNumber(req) {
  return Math.min(idValue(req.query.page) || 1, 100000);
}

function pageResult(items, page) {
  return { items: items.slice(0, pageSize), page, nextPage: items.length > pageSize };
}

async function listStudents(db, req, grades = false) {
  const q = filter(req);
  const page = pageNumber(req);
  const studentQuery = `SELECT st.id, st.nisn, st.name, st.class_name, st.gender, st.active,
     (st.password_hash IS NOT NULL) AS has_password ${grades ? `,
     (SELECT COALESCE(SUM(sc.score * c.weight / 100), 0) FROM scores sc
      JOIN grade_components c ON c.id = sc.component_id WHERE sc.student_id = st.id
        AND (c.class_name = '' OR c.class_name = st.class_name)) AS total,
     (SELECT COALESCE(SUM(c.weight), 0) FROM scores sc
      JOIN grade_components c ON c.id = sc.component_id WHERE sc.student_id = st.id
        AND (c.class_name = '' OR c.class_name = st.class_name)) AS assessed` : ''}
     FROM students st WHERE (? = '' OR st.class_name = ?)
     AND (? = '' OR LOCATE(?, st.name) OR LOCATE(?, st.nisn) OR LOCATE(?, st.class_name))
     ORDER BY st.class_name, st.name, st.id LIMIT ${pageSize + 1} OFFSET ?`;
  const students = await rows(db, studentQuery, [req.selectedClass, req.selectedClass, q, q, q, q, pageOffset(page)]);
  const { items, nextPage } = pageResult(students, page);
  return { students: items, page, nextPage, q };
}

function studentValues(body) {
  return [nisnValue(body.nisn), textValue(body.name, 120, 'Nama siswa'),
    textValue(body.class_name, 60, 'Kelas'), genderValue(body.gender), Number(body.active === 'on')];
}

function adminStudentPassword(raw, required = false) {
  const value = typeof raw === 'string' ? raw : '';
  if (!value) {
    if (required) throw new UserError('Kata sandi siswa harus berisi 6–200 karakter.');
    return null;
  }
  if (value.length < 6 || value.length > 200 || !value.trim()) {
    throw new UserError('Kata sandi siswa harus berisi 6–200 karakter.');
  }
  return value;
}

function assignmentValues(body) {
  return [textValue(body.title, 150, 'Judul'), textValue(body.description, 8000, 'Instruksi'),
    parseDate(body.due_at), submissionModeValue(body.submission_mode), Number(body.published === 'on')];
}

function chooseClasses(body, allowMultiple = true) {
  const selected = body.class_name;
  const choices = Array.isArray(selected) ? selected : [selected ?? ''];
  const classNames = [...new Set(choices.map(value => textValue(value, 60, 'Kelas', false)))];
  if (!classNames.length || (selected === undefined && body.class_checklist === '1')) {
    throw new UserError('Centang minimal satu kelas atau pilih Semua kelas.');
  }
  if (classNames.length > 1 && (!allowMultiple || classNames.includes(''))) {
    throw new UserError(!allowMultiple ? 'Pilih satu kelas.' : 'Pilih Semua kelas atau centang kelas yang diinginkan.');
  }
  return classNames;
}

const assignmentGroupKey = `CASE WHEN a.class_name IS NULL THEN CAST(a.id AS CHAR)
  ELSE SHA2(JSON_ARRAY(a.title, a.description, a.due_at, a.submission_mode, a.published), 256) END`;

async function assignmentEditTargets(db, id, group, lock = false) {
  const columns = `SELECT a.*, ${assignmentGroupKey} AS group_key FROM assignments a`;
  const locking = lock ? ' FOR UPDATE' : '';
  const [task] = await rows(db, `${columns} WHERE a.id = ?${locking}`, [id]);
  if (!task) return [];
  if (!group || task.class_name === null) return [task];
  return rows(db, `${columns} WHERE a.class_name IS NOT NULL AND ${assignmentGroupKey} = ? ORDER BY a.id${locking}`, [task.group_key]);
}

function assignmentEditVersion(targets) {
  const records = targets.map(({ id, title, description, class_name, due_at, submission_mode, published }) =>
    [id, title, description, class_name, due_at, submission_mode, published]);
  return createHash('sha256').update(JSON.stringify(records)).digest('hex');
}

async function assignmentClasses(db, body, current = []) {
  const classes = chooseClasses(body);
  const checklist = body.class_checklist === '1';
  if (classes[0] === '' && current.some(task => task.class_name === null)) return [null];
  if (!checklist && classes.length === 1) {
    return [classes[0] || current[0]?.class_name || null];
  }

  const known = new Set((await rows(db, 'SELECT DISTINCT class_name FROM students')).map(item => item.class_name));
  const retained = new Set(current.map(task => task.class_name));
  if (classes[0] === '') {
    if (!known.size) throw new UserError('Tambahkan data siswa sebelum memilih semua kelas saat ini.');
    return [...new Set([...known, ...retained])];
  }
  for (const className of classes) {
    if (!known.has(className) && !retained.has(className)) throw new UserError(`Kelas ${className} tidak ditemukan di data siswa.`);
  }
  return classes;
}

function insertAssignments(db, values, classes) {
  const placeholders = classes.map(() => '(?, ?, ?, ?, ?, ?)').join(', ');
  return rows(db, `INSERT INTO assignments (title, description, due_at, submission_mode, published, class_name)
    VALUES ${placeholders}`, classes.flatMap(className => [...values, className]));
}

async function splitGlobalAssignment(db, task, values, classes) {
  const submissions = await rows(db, `SELECT st.class_name FROM submissions s JOIN students st ON st.id = s.student_id
    WHERE s.assignment_id = ? FOR UPDATE`, [task.id]);
  const components = await rows(db, 'SELECT class_name FROM grade_components WHERE assignment_id = ?', [task.id]);
  for (const { class_name } of [...submissions, ...components]) {
    if (!class_name) throw new UserError('Komponen nilai umum masih terhubung. Lepas tautannya sebelum mengubah kelas tugas.');
    if (!classes.includes(class_name)) {
      throw new UserError(`Tetap pilih kelas ${class_name} karena sudah memiliki jawaban atau komponen nilai terkait.`);
    }
  }
  const [first, ...otherClasses] = classes;
  for (const className of otherClasses) {
    const { insertId } = await insertAssignments(db, values, [className]);
    await rows(db, `UPDATE submissions s JOIN students st ON st.id = s.student_id SET s.assignment_id = ?
      WHERE s.assignment_id = ? AND st.class_name = ?`, [insertId, task.id, className]);
    await rows(db, 'UPDATE grade_components SET assignment_id = ? WHERE assignment_id = ? AND class_name = ?',
      [insertId, task.id, className]);
  }
  await rows(db, `UPDATE assignments SET title = ?, description = ?, due_at = ?, submission_mode = ?, published = ?, class_name = ?
    WHERE id = ?`, [...values, first, task.id]);
}

async function saveAssignmentEdit(db, req) {
  const values = assignmentValues(req.body);
  return transaction(db, async conn => {
    await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
    const targets = await assignmentEditTargets(conn, req.recordId, req.query.grup === '1', true);
    if (!targets.length) throw new UserError('Tugas tidak ditemukan.');
    if (req.body.edit_version && req.body.edit_version !== assignmentEditVersion(targets)) {
      throw new UserError('Tugas sudah berubah. Periksa lagi pilihan kelas sebelum menyimpan.');
    }
    const classes = await assignmentClasses(conn, req.body, targets);
    const [task] = targets;
    if (task.class_name === null && classes[0] !== null) {
      await splitGlobalAssignment(conn, task, values, classes);
      return 'Tugas diperbarui.';
    }

    const selected = new Set(classes);
    const existing = new Set(targets.map(item => item.class_name));
    const added = classes.filter(className => !existing.has(className));
    if (task.class_name !== null && req.query.grup !== '1' && added.length) {
      const siblings = await assignmentEditTargets(conn, task.id, true, true);
      if (siblings.some(item => added.includes(item.class_name))) {
        throw new UserError('Kelas yang dipilih sudah punya tugas ini. Gunakan Ubah semua kelas dari tabel Kelola tugas.');
      }
    }
    const removed = targets.filter(item => !selected.has(item.class_name));
    if (removed.length) {
      const ids = removed.map(item => item.id);
      const placeholders = ids.map(() => '?').join(', ');
      const [protectedTask] = await rows(conn, `SELECT a.class_name FROM assignments a WHERE a.id IN (${placeholders})
        AND (EXISTS (SELECT 1 FROM submissions s WHERE s.assignment_id = a.id)
          OR EXISTS (SELECT 1 FROM grade_components c WHERE c.assignment_id = a.id)) LIMIT 1`, ids);
      if (protectedTask) {
        throw new UserError(`Tetap pilih kelas ${protectedTask.class_name} karena sudah memiliki jawaban atau komponen nilai terkait.`);
      }
      await rows(conn, `DELETE FROM assignments WHERE id IN (${placeholders})`, ids);
    }

    const kept = targets.filter(item => selected.has(item.class_name)).map(item => item.id);
    if (kept.length) {
      const placeholders = kept.map(() => '?').join(', ');
      await rows(conn, `UPDATE assignments SET title = ?, description = ?, due_at = ?, submission_mode = ?, published = ?
        WHERE id IN (${placeholders})`, [...values, ...kept]);
    }
    if (added.length) await insertAssignments(conn, values, added);
    return 'Tugas diperbarui.';
  });
}

function importClassScope(values) {
  return values.class_checklist === '1' ? chooseClasses(values).filter(Boolean) : undefined;
}

async function saveComponent(db, req, id = null) {
  const name = textValue(req.body.name, 100, 'Nama komponen');
  const weight = mark(req.body.weight, 'Bobot', 0.01);
  const assignment = req.body.assignment_id ? idValue(req.body.assignment_id) : null;
  const classNames = chooseClasses(req.body, !id);
  if (req.body.assignment_id && !assignment) throw new UserError('Tugas terhubung tidak valid.');
  await transaction(db, async conn => {
    await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
    if (id) {
      const [current] = await rows(conn, `SELECT c.class_name,
        EXISTS(SELECT 1 FROM scores WHERE component_id = c.id) AS has_scores
        FROM grade_components c WHERE c.id = ?`, [id]);
      if (!current) throw new UserError('Komponen tidak ditemukan.');
      if (current.has_scores && current.class_name !== classNames[0]) {
        throw new UserError('Kelas komponen tidak bisa diubah setelah nilai diisi.');
      }
    }
    const extraWeight = hundredths(weight);
    for (const className of classNames) {
      const scope = className ? ` untuk kelas ${className}` : '';
      if (className && !(await rows(conn, 'SELECT id FROM students WHERE class_name = ? LIMIT 1', [className])).length) {
        throw new UserError(`Kelas ${className} tidak ditemukan di data siswa.`);
      }
      const used = await componentWeight(conn, className, id);
      if (used + extraWeight > 10000) {
        const remaining = (10000 - used) / 100;
        throw new UserError(`Total bobot maksimal 100%. Bobot yang tersedia${scope} ${formatNumber(remaining)}%.`);
      }
      if (assignment) {
        const [exists] = await rows(conn, "SELECT id FROM assignments WHERE id = ? AND (class_name IS NULL OR class_name = ? OR ? = '')",
          [assignment, className, className]);
        if (!exists) throw new UserError(`Tugas terhubung tidak ditemukan${scope}.`);
        const [overlap] = await rows(conn, `SELECT id FROM grade_components WHERE assignment_id = ?
          AND (class_name = '' OR ? = '' OR class_name = ?) AND (? IS NULL OR id <> ?) LIMIT 1`,
        [assignment, className, className, id, id]);
        if (overlap) throw new UserError(`Tugas ini sudah terhubung ke komponen${scope || ' untuk kelas tersebut'}.`);
      }
    }
    if (id) {
      const result = await rows(conn, 'UPDATE grade_components SET name = ?, weight = ?, assignment_id = ?, class_name = ? WHERE id = ?',
        [name, weight, assignment, classNames[0], id]);
      if (!result.affectedRows) throw new UserError('Komponen tidak ditemukan.');
    } else {
      const values = classNames.map(() => '(?, ?, ?, ?)').join(', ');
      await rows(conn, `INSERT INTO grade_components (name, weight, assignment_id, class_name) VALUES ${values}`,
        classNames.flatMap(className => [name, weight, assignment, className]));
    }
  });
  if (id) return 'Komponen diperbarui.';
  return classNames.length > 1 ? `Komponen ditambahkan untuk ${classNames.length} kelas.` : 'Komponen ditambahkan.';
}

async function componentWeight(db, className, exclude = null) {
  const totals = await rows(db, `SELECT class_name, SUM(weight) AS weight FROM grade_components
    WHERE (? = '' OR class_name IN ('', ?)) AND (? IS NULL OR id <> ?) GROUP BY class_name`,
  [className, className, exclude, exclude]);
  const common = hundredths(totals.find(item => item.class_name === '')?.weight ?? 0);
  return common + Math.max(0, ...totals.filter(item => item.class_name !== '').map(item => hundredths(item.weight)));
}

const submissionsSelect = `SELECT s.id, s.note, s.drive_id, s.image_type, s.submitted_at,
  (SELECT COUNT(*) FROM submission_images si WHERE si.submission_id = s.id) AS image_count,
  st.id AS student_id, st.nisn, st.name AS student_name, st.class_name,
  a.title, a.id AS assignment_id FROM submissions s
  JOIN students st ON st.id = s.student_id JOIN assignments a ON a.id = s.assignment_id`;

const submissionTargets = `FROM students st
  JOIN assignments a ON a.published = 1 AND (a.class_name IS NULL OR a.class_name = st.class_name)
  LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = st.id
  WHERE st.active = 1 AND (? = '' OR st.class_name = ?) AND (? IS NULL OR a.id = ?)`;

async function submissionImages(db, submission) {
  const items = await rows(db, `SELECT id, drive_id, image_type FROM submission_images
    WHERE submission_id = ? ORDER BY sort_order, id`, [submission.id]);
  if (items.length) return items;
  if (submission.drive_id && submission.image_type) {
    return [{ id: null, drive_id: submission.drive_id, image_type: submission.image_type }];
  }
  return [];
}

async function deleteRecord(db, id, entity, allowGlobalAssignment = false) {
  const tables = {
    student: { table: 'students', field: 'student_id', label: 'Siswa' },
    assignment: { table: 'assignments', field: 'assignment_id', label: 'Tugas' },
    submission: { table: 'submissions', field: 'id', label: 'Pengumpulan' }
  };
  const { table, field, label } = tables[entity];
  return transaction(db, async conn => {
    if (entity !== 'submission') await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
    const columns = entity === 'assignment' ? 'id, class_name' : 'id';
    const [record] = await rows(conn, `SELECT ${columns} FROM ${table} WHERE id = ? FOR UPDATE`, [id]);
    if (!record) throw new UserError(`${label} tidak ditemukan.`);
    if (entity === 'assignment' && record.class_name === null && !allowGlobalAssignment) {
      throw new UserError('Tugas ini berlaku untuk semua kelas. Buka filter Semua kelas untuk menghapusnya.');
    }
    const files = await rows(conn, `SELECT drive_id FROM submissions WHERE ${field} = ? FOR UPDATE`, [id]);
    const extraFiles = entity === 'submission'
      ? await rows(conn, 'SELECT drive_id FROM submission_images WHERE submission_id = ? FOR UPDATE', [id])
      : await rows(conn, `SELECT si.drive_id FROM submission_images si
          JOIN submissions s ON s.id = si.submission_id WHERE s.${field} = ? FOR UPDATE`, [id]);
    const driveIds = new Set([...files, ...extraFiles].map(row => row.drive_id).filter(Boolean));
    for (const driveId of driveIds) await queueDriveRemoval(conn, driveId);
    await rows(conn, `DELETE FROM submissions WHERE ${field} = ?`, [id]);
    if (entity === 'student') await rows(conn, 'DELETE FROM scores WHERE student_id = ?', [id]);
    if (entity === 'assignment') {
      await rows(conn, 'UPDATE grade_components SET assignment_id = NULL WHERE assignment_id = ?', [id]);
    }
    if (entity !== 'submission') await rows(conn, `DELETE FROM ${table} WHERE id = ?`, [id]);
    return `${label} dihapus.`;
  });
}

async function saveSubmission(db, drive, req, id) {
  const student = idValue(req.body.student_id);
  const assignment = idValue(req.body.assignment_id);
  if (!student || !assignment) throw new UserError('Pilih siswa dan tugas.');
  const note = textValue(req.body.note, 1000, 'Catatan', false);
  const files = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
  const validated = files.map(file => ({ buffer: file.buffer, type: imageType(file.buffer) }));
  const hasFile = files.length > 0;
  const allValid = hasFile && validated.every(item => item.type);
  if (hasFile && !allValid) throw new UserError('Pilih gambar JPG, PNG, atau WebP maksimal 5 MB.');
  if (!id && !hasFile && !note) throw new UserError('Pilih gambar jawaban atau isi catatan/tautan.');
  const conn = await db.getConnection();
  const uploadedDriveIds = [];
  let committing = false;
  try {
    await conn.beginTransaction();
    const [knownStudent] = await rows(conn, 'SELECT id FROM students WHERE id = ?', [student]);
    const [knownAssignment] = await rows(conn, 'SELECT id FROM assignments WHERE id = ? LOCK IN SHARE MODE', [assignment]);
    if (!knownStudent || !knownAssignment) throw new UserError('Siswa atau tugas tidak ditemukan.');
    if (id) {
      const [current] = await rows(conn, 'SELECT drive_id FROM submissions WHERE id = ? FOR UPDATE', [id]);
      if (!current) throw new UserError('Pengumpulan tidak ditemukan.');
      await rows(conn, 'UPDATE submissions SET student_id = ?, assignment_id = ?, note = ? WHERE id = ?',
        [student, assignment, note, id]);
      if (hasFile) {
        const oldExtra = await rows(conn, 'SELECT drive_id FROM submission_images WHERE submission_id = ? FOR UPDATE', [id]);
        const oldDriveIds = new Set([current.drive_id, ...oldExtra.map(row => row.drive_id)].filter(Boolean));
        for (const oldId of oldDriveIds) await queueDriveRemoval(conn, oldId);
        await rows(conn, 'DELETE FROM submission_images WHERE submission_id = ?', [id]);
      }
    } else {
      const result = await rows(conn, `INSERT INTO submissions (student_id, assignment_id, note, submitted_at)
        VALUES (?, ?, ?, UTC_TIMESTAMP())`, [student, assignment, note]);
      id = result.insertId;
    }
    if (hasFile) {
      for (let i = 0; i < validated.length; i++) {
        const { buffer, type } = validated[i];
        const name = `tugas-${randomUUID()}.${imageExtensions.get(type)}`;
        const driveId = await drive.upload(name, buffer, type);
        uploadedDriveIds.push(driveId);
        await rows(conn, `INSERT INTO submission_images (submission_id, drive_id, image_type, sort_order)
          VALUES (?, ?, ?, ?)`, [id, driveId, type, i]);
      }
      await rows(conn, 'UPDATE submissions SET drive_id = ?, image_type = ? WHERE id = ?',
        [uploadedDriveIds[0], validated[0].type, id]);
    }
    committing = true;
    await conn.commit();
  } catch (error) {
    await conn.rollback().catch(() => {});
    if (!committing) {
      for (const driveId of uploadedDriveIds) {
        await queueDriveRemoval(conn, driveId).catch(() => console.error('Berkas perlu diperiksa di Drive:', driveId));
      }
    }
    if (error.code === 'ER_DUP_ENTRY') throw new UserError('Siswa ini sudah memiliki pengumpulan untuk tugas tersebut.');
    throw error;
  } finally {
    conn.release();
  }
}

function uploadBack(path, messages) {
  return (req, _res, next) => {
    req.uploadBack = typeof path === 'function' ? path(req) : path;
    req.uploadErrors = messages;
    next();
  };
}

async function saveMark(db, req, editing = false) {
  const component = idValue(editing ? req.params.componentId : req.body.component_id);
  if (!component) throw new UserError('Pilih komponen nilai.');
  const value = mark(req.body.score, 'Nilai');
  const note = textValue(req.body.note, 500, 'Catatan nilai', false);
  return transaction(db, async conn => {
    await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
    const [student] = await rows(conn, 'SELECT id, class_name FROM students WHERE id = ?', [req.recordId]);
    const [grade] = await rows(conn, "SELECT id FROM grade_components WHERE id = ? AND (class_name = '' OR class_name = ?)",
      [component, student?.class_name ?? '']);
    if (!student || !grade) throw new UserError('Siswa atau komponen nilai tidak ditemukan.');
    if (editing) {
      const result = await rows(conn, 'UPDATE scores SET score = ?, note = ? WHERE student_id = ? AND component_id = ?',
        [value, note, req.recordId, component]);
      if (!result.affectedRows) throw new UserError('Nilai tidak ditemukan.');
      return 'Nilai diubah.';
    }
    await rows(conn, 'INSERT INTO scores (student_id, component_id, score, note) VALUES (?, ?, ?, ?)',
      [req.recordId, component, value, note]);
    return 'Nilai ditambahkan.';
  });
}

function submissionComponents(db, submission) {
  return rows(db, `SELECT c.id, c.name, c.weight, sc.score, sc.note
    FROM grade_components c
    LEFT JOIN scores sc ON sc.component_id = c.id AND sc.student_id = ?
    WHERE (c.class_name = '' OR c.class_name = ?) AND (c.assignment_id = ? OR (c.assignment_id IS NULL AND NOT EXISTS (
      SELECT 1 FROM grade_components WHERE assignment_id = ? AND (class_name = '' OR class_name = ?)
    )))
    ORDER BY c.id`, [submission.student_id, submission.class_name, submission.assignment_id, submission.assignment_id, submission.class_name]);
}

async function saveSubmissionGrade(db, req) {
  const componentId = idValue(req.body.component_id);
  if (!componentId) throw new UserError('Pilih komponen nilai.');
  const score = mark(req.body.score, 'Nilai');
  const note = textValue(req.body.note, 500, 'Catatan nilai', false);
  return transaction(db, async conn => {
    await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
    const [submission] = await rows(conn, `SELECT s.student_id, s.assignment_id, st.class_name
      FROM submissions s JOIN students st ON st.id = s.student_id WHERE s.id = ? FOR UPDATE`,
      [req.recordId]);
    if (!submission) throw new UserError('Pengumpulan tidak ditemukan.');
    const components = await submissionComponents(conn, submission);
    if (!components.some(item => item.id === componentId)) {
      throw new UserError('Komponen nilai ini tidak tersedia untuk tugas tersebut.');
    }
    await rows(conn, `INSERT INTO scores (student_id, component_id, score, note) VALUES (?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE score = ?, note = ?`, [submission.student_id, componentId, score, note, score, note]);
    return { score, note };
  });
}

export function adminRoutes(db, drive, cleanup) {
  const router = Router();
  const submissionEdit = req => `/admin/pengumpulan/${req.recordId}?ubah=1`;
  const gradePage = req => `/admin/nilai/${req.recordId}`;
  const gradeEdit = req => `${gradePage(req)}?ubah=${idValue(req.params.componentId) || ''}`;
  const remove = entity => async req => {
    const message = await deleteRecord(db, req.recordId, entity,
      req.query.cakupan === 'semua' && !req.session.classFilter);
    void cleanup();
    return message;
  };
  router.get('/masuk', (req, res) => {
    if (req.session.user?.role === 'admin') return res.redirect('/admin');
    res.render('admin-login', { title: 'Masuk admin' });
  });
  router.post('/masuk', csrf, loginLimit(), async (req, res) => {
    const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const [admin] = username.length <= 60 && password.length <= 200
      ? await rows(db, 'SELECT id, password_hash FROM admins WHERE username = ?', [username]) : [];
    if (!await verifyPassword(password.slice(0, 200), admin?.password_hash) || !admin) {
      return res.status(401).render('admin-login', {
        title: 'Masuk admin', flash: { type: 'error', message: 'Username atau kata sandi salah.' }
      });
    }
    await signIn(req, { role: 'admin', id: admin.id });
    res.redirect(303, '/admin');
  });
  router.use(requireRole('admin'));
  router.get('/updates', (req, res) => req.app.locals.live.subscribe(req, res));
  router.use(async (req, res, next) => {
    res.locals.rowOffset = pageOffset(pageNumber(req));
    const menus = ['/tugas', '/siswa', '/pengumpulan', '/nilai/komponen', '/nilai'];
    const menu = menus.find(path => req.path === path || req.path.startsWith(path + '/'));
    res.locals.classMenu = null;
    if (req.method === 'GET' && menu && (req.path === menu || /^\/(tugas|siswa|nilai\/komponen)\/\d+$/.test(req.path))) {
      const classes = await rows(db, 'SELECT DISTINCT class_name FROM students ORDER BY class_name');
      const exists = value => value === '' || classes.some(item => item.class_name === value);
      const requested = typeof req.query.kelas === 'string' && exists(req.query.kelas) ? req.query.kelas : null;
      if (requested !== null && req.get('X-Portal-Live') !== '1') req.session.classFilter = requested;
      req.selectedClass = requested ?? (exists(req.session.classFilter) ? req.session.classFilter : classes[0]?.class_name || '');
      res.locals.classMenu = '/admin' + menu;
      res.locals.classOptions = classes;
      res.locals.selectedClass = req.selectedClass;
    }
    next();
  });

  router.get('/', async (_req, res) => {
    const [[counts], submissions] = await Promise.all([
      rows(db, `SELECT
        (SELECT COUNT(*) FROM students WHERE active = 1) AS students,
        (SELECT COUNT(*) FROM assignments WHERE published = 1) AS assignments,
        (SELECT COUNT(*) FROM submissions) AS submissions,
        (SELECT COALESCE(SUM(weight), 0) FROM grade_components WHERE class_name = '') AS weight`),
      rows(db, `${submissionsSelect} ORDER BY s.id DESC LIMIT 5`)
    ]);
    res.render('admin-dashboard', { title: 'Dashboard', counts, submissions });
  });

  router.get('/siswa', async (req, res) => {
    res.render('admin-students', { title: 'Data siswa', edit: null, importOpen: req.query.impor === '1', ...await listStudents(db, req) });
  });
  router.get('/siswa/template.xlsx', async (_req, res) => {
    res.attachment('template-data-siswa.xlsx').type(xlsxMime).send(await studentTemplate());
  });
  router.get('/siswa/:id', findId, async (req, res) => {
    const [edit] = await rows(db, `SELECT id, nisn, name, class_name, gender, active,
      (password_hash IS NOT NULL) AS has_password FROM students WHERE id = ?`, [req.recordId]);
    if (!edit) return missing(res);
    res.render('admin-students', { title: 'Data siswa', edit, importOpen: false, ...await listStudents(db, req) });
  });
  router.post('/siswa/impor', uploadBack('/admin/siswa?impor=1', {
    size: 'Berkas Excel maksimal 2 MB.', other: 'Unggah satu berkas Excel .xlsx.'
  }), uploadStudentWorkbook, csrf, form('/admin/siswa', async req =>
    importStudents(db, await readStudentWorkbook(req.file)), '/admin/siswa?impor=1'));
  router.post('/siswa', csrf, form('/admin/siswa', async req => {
    const values = studentValues(req.body);
    const password = adminStudentPassword(req.body.password, false);
    const passwordHash = password ? await hashPassword(password) : null;
    await rows(db, 'INSERT INTO students (nisn, name, class_name, gender, active, password_hash) VALUES (?, ?, ?, ?, ?, ?)',
      [...values, passwordHash]);
    return 'Siswa ditambahkan.';
  }, '/admin/siswa?tambah=1'));
  router.post('/siswa/:id', findId, csrf, form('/admin/siswa', async req => {
    const values = studentValues(req.body);
    const password = adminStudentPassword(req.body.password, false);
    const result = password
      ? await rows(db, 'UPDATE students SET nisn = ?, name = ?, class_name = ?, gender = ?, active = ?, password_hash = ? WHERE id = ?',
        [...values, await hashPassword(password), req.recordId])
      : await rows(db, 'UPDATE students SET nisn = ?, name = ?, class_name = ?, gender = ?, active = ? WHERE id = ?',
        [...values, req.recordId]);
    if (!result.affectedRows) throw new UserError('Siswa tidak ditemukan.');
    return 'Data siswa diperbarui.';
  }, req => `/admin/siswa/${req.recordId}`));
  router.post('/siswa/:id/kata-sandi', findId, csrf, form('/admin/siswa', async req => {
    const password = adminStudentPassword(req.body.new_password, true);
    const result = await rows(db, 'UPDATE students SET password_hash = ? WHERE id = ?',
      [await hashPassword(password), req.recordId]);
    if (!result.affectedRows) throw new UserError('Siswa tidak ditemukan.');
    return 'Kata sandi siswa diperbarui.';
  }));
  router.post('/siswa/:id/kata-sandi/reset', findId, csrf, form('/admin/siswa', async req => {
    const result = await rows(db, 'UPDATE students SET password_hash = NULL WHERE id = ?', [req.recordId]);
    if (!result.affectedRows) throw new UserError('Siswa tidak ditemukan.');
    return 'Kata sandi siswa direset ke NISN.';
  }));
  router.post('/siswa/:id/hapus', findId, csrf, form('/admin/siswa', remove('student')));

  const classOrder = new Intl.Collator('id', { numeric: true });

  async function showAssignments(req, res) {
    const scope = req.selectedClass;
    const q = filter(req);
    const page = pageNumber(req);
    const groupEdit = req.query.grup === '1';
    const [members, editTargets] = await Promise.all([
      rows(db, `SELECT grouped.group_key, a.id, a.title, a.class_name, a.due_at, a.submission_mode, a.published,
        (SELECT COUNT(*) FROM submissions s JOIN students st ON st.id = s.student_id
          WHERE s.assignment_id = a.id AND (a.class_name IS NOT NULL OR ? = '' OR st.class_name = ?)) AS submission_count
        FROM assignments a
        JOIN (
          SELECT ${assignmentGroupKey} AS group_key, MAX(a.id) AS newest_id
          FROM assignments a WHERE (? = '' OR a.class_name IS NULL OR a.class_name = ?)
            AND (? = '' OR LOCATE(?, a.title) OR LOCATE(?, COALESCE(a.class_name, 'Semua kelas')))
          GROUP BY group_key
          ORDER BY newest_id DESC LIMIT ${pageSize + 1} OFFSET ?
        ) grouped ON grouped.group_key = ${assignmentGroupKey}
        ORDER BY grouped.newest_id DESC, a.class_name, a.id DESC`,
      [scope, scope, scope, scope, q, q, q, pageOffset(page)]),
      req.recordId ? assignmentEditTargets(db, req.recordId, groupEdit) : []
    ]);
    const edit = editTargets.find(task => task.id === req.recordId);
    if (req.recordId && !edit) return missing(res);
    const groups = [...Map.groupBy(members, item => item.group_key).values()];
    const { items, nextPage } = pageResult(groups, page);
    const currentClasses = res.locals.classOptions.map(item => item.class_name).sort(classOrder.compare);
    const assignments = items.map(group => ({
      ...group[0],
      classNames: group[0].class_name === null ? currentClasses
        : [...new Set(group.map(item => item.class_name))].sort(classOrder.compare),
      submission_count: group.reduce((total, item) => total + Number(item.submission_count), 0),
      members: group
    }));
    res.render('admin-assignments', {
      title: 'Kelola tugas', edit, assignments, q, page, nextPage, dateInput,
      openGroup: idValue(req.query.kelola), groupEdit,
      editClasses: [...new Set(editTargets.map(task => task.class_name).filter(Boolean))],
      editVersion: edit ? assignmentEditVersion(editTargets) : ''
    });
  }

  router.get('/tugas', showAssignments);
  router.get('/tugas/:id', findId, showAssignments);
  router.post('/tugas', csrf, form('/admin/tugas', async req => {
    const values = assignmentValues(req.body);
    const classNames = await assignmentClasses(db, req.body);
    await insertAssignments(db, values, classNames);
    return classNames.length > 1 ? `Tugas ditambahkan untuk ${classNames.length} kelas.` : 'Tugas ditambahkan.';
  }, '/admin/tugas?tambah=1'));
  router.post('/tugas/:id', findId, csrf, form('/admin/tugas', req => saveAssignmentEdit(db, req),
    req => `/admin/tugas/${req.recordId}${req.query.grup === '1' ? '?grup=1' : ''}`));
  router.post('/tugas/:id/hapus', findId, csrf, form('/admin/tugas', remove('assignment')));

  router.get('/pengumpulan', async (req, res) => {
    const scope = req.selectedClass;
    const assignment = idValue(req.query.tugas);
    const missingOnly = req.query.status === 'belum';
    const targetParams = [scope, scope, assignment, assignment];
    if (missingOnly && req.query.format === 'wa') {
      res.type('text');
      if (!assignment) return res.status(400).send('Pilih tugas terlebih dahulu.');
      const pending = await rows(db,
        `SELECT st.name, st.class_name, a.title ${submissionTargets}
          AND s.id IS NULL ORDER BY st.class_name, st.name, st.nisn`, targetParams);
      if (!pending.length) return res.send('Tidak ada siswa yang belum mengumpulkan untuk filter ini.');

      const singleLine = value => value.replace(/\s+/g, ' ').trim();
      const groups = Map.groupBy(pending, student => student.class_name);
      const list = [...groups].map(([className, students]) => [
        `Kelas ${singleLine(className)}`,
        ...students.map((student, index) => `${index + 1}. ${singleLine(student.name)}`)
      ].join('\n'));
      return res.send([
        'Siswa belum mengumpulkan',
        `Tugas: ${singleLine(pending[0].title)}`,
        `Update: ${formatDate(new Date())}`,
        '',
        list.join('\n\n')
      ].join('\n'));
    }

    const q = filter(req);
    const page = pageNumber(req);
    const offset = pageOffset(page);
    const submissionList = missingOnly ? [] : rows(db,
      `${submissionsSelect} WHERE (? IS NULL OR s.assignment_id = ?) AND (? = '' OR st.class_name = ?)
        AND (? = '' OR LOCATE(?, st.name) OR LOCATE(?, st.nisn) OR LOCATE(?, a.title))
        ORDER BY s.id DESC LIMIT ${pageSize + 1} OFFSET ?`, [assignment, assignment, scope, scope, q, q, q, q, offset]);
    const missingList = missingOnly && assignment ? rows(db,
      `SELECT st.id, st.nisn, st.name, st.class_name ${submissionTargets}
        AND s.id IS NULL AND (? = '' OR LOCATE(?, st.name) OR LOCATE(?, st.nisn))
        ORDER BY st.class_name, st.name, st.nisn LIMIT ${pageSize + 1} OFFSET ?`, [...targetParams, q, q, q, offset]) : [];
    const [submissions, missingStudents, assignments, students, progressByClass] = await Promise.all([
      submissionList,
      missingList,
      rows(db, `SELECT a.id, a.title, a.published, a.class_name FROM assignments a
        WHERE ? = '' OR a.class_name IS NULL OR a.class_name = ? OR a.id = ?
        OR EXISTS (SELECT 1 FROM submissions s JOIN students st ON st.id = s.student_id
          WHERE s.assignment_id = a.id AND st.class_name = ?) ORDER BY a.id DESC`, [scope, scope, assignment, scope]),
      missingOnly ? [] : rows(db, "SELECT id, nisn, name FROM students WHERE ? = '' OR class_name = ? ORDER BY name, nisn", [scope, scope]),
      rows(db, `SELECT st.class_name, COUNT(*) AS target, COUNT(s.id) AS collected ${submissionTargets}
        GROUP BY st.class_name ORDER BY st.class_name`, targetParams)
    ]);
    const progress = progressByClass.reduce((summary, item) => ({
      target: summary.target + Number(item.target),
      collected: summary.collected + Number(item.collected)
    }), { target: 0, collected: 0 });
    res.render('admin-submissions', {
      title: 'Pengumpulan', submissions: submissions.slice(0, pageSize), assignments, students, assignment, q, page,
      missingOnly, missingStudents: missingStudents.slice(0, pageSize),
      nextPage: (missingOnly ? missingStudents : submissions).length > pageSize, progress, progressByClass,
      selectedTask: assignments.find(task => task.id === assignment)
    });
  });
  router.get('/pengumpulan/:id', findId, async (req, res) => {
    const [[submission], assignments, students] = await Promise.all([
      rows(db, `${submissionsSelect} WHERE s.id = ?`, [req.recordId]),
      rows(db, 'SELECT id, title FROM assignments ORDER BY id DESC'),
      rows(db, 'SELECT id, nisn, name FROM students ORDER BY name, nisn')
    ]);
    if (!submission) return missing(res);
    const [components, images] = await Promise.all([
      submissionComponents(db, submission),
      submissionImages(db, submission)
    ]);
    res.render('admin-submission', {
      title: 'Detail pengumpulan', submission, assignments, students, components, images, editOpen: req.query.ubah === '1'
    });
  });
  router.post('/pengumpulan', uploadBack('/admin/pengumpulan?tambah=1'), uploadImageForm, csrf,
    form('/admin/pengumpulan', async req => {
      await saveSubmission(db, drive, req);
      return 'Pengumpulan ditambahkan.';
    }, '/admin/pengumpulan?tambah=1'));
  router.post('/pengumpulan/:id', findId, uploadBack(submissionEdit), uploadImageForm, csrf,
    form(req => `/admin/pengumpulan/${req.recordId}`, async req => {
      await saveSubmission(db, drive, req, req.recordId);
      void cleanup();
      return 'Pengumpulan diubah.';
    }, submissionEdit));
  router.post('/pengumpulan/:id/hapus', findId, csrf, form('/admin/pengumpulan', remove('submission')));
  router.get('/pengumpulan/:id/nilai', findId, async (req, res) => {
    const [submission] = await rows(db, `SELECT s.id, s.student_id, s.assignment_id, s.drive_id, s.image_type, st.name, st.class_name
      FROM submissions s JOIN students st ON st.id = s.student_id WHERE s.id = ?`, [req.recordId]);
    if (!submission) return res.status(404).json({ message: 'Pengumpulan tidak ditemukan.' });
    const [components, imageRows] = await Promise.all([
      submissionComponents(db, submission),
      submissionImages(db, submission)
    ]);
    const images = imageRows.map((img, index) => (
      index === 0 || !img.id
        ? `/admin/pengumpulan/${submission.id}/gambar`
        : `/admin/pengumpulan/${submission.id}/gambar/${img.id}`
    ));
    res.json({
      student: { name: submission.name, className: submission.class_name },
      components,
      images
    });
  });
  router.post('/pengumpulan/:id/nilai', findId, csrf, async (req, res) => {
    const back = `/admin/pengumpulan/${req.recordId}`;
    const isJson = req.accepts(['html', 'json']) === 'json';
    try {
      const { score, note } = await saveSubmissionGrade(db, req);
      req.app.locals.live.publish();
      if (isJson) return res.json(note ? { message: 'Nilai disimpan.', score, note } : { message: 'Nilai disimpan.', score });
      flash(req, 'success', 'Nilai disimpan.');
      res.redirect(303, back);
    } catch (error) {
      if (isJson && error instanceof UserError) return res.status(422).json({ message: error.message });
      failForm(req, res, error, back);
    }
  });
  async function sendSubmissionImage(res, driveId, type, filenamePrefix) {
    const extension = imageExtensions.get(type);
    if (!driveId || !extension) return missing(res);
    try {
      const bytes = await drive.read(driveId, type);
      res.type(type)
        .set('Content-Disposition', `inline; filename="${filenamePrefix}.${extension}"`)
        .send(bytes);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      res.status(502).render('error', { title: 'Gambar tidak tersedia', message: error.message });
    }
  }
  router.get('/pengumpulan/:id/gambar', findId, async (req, res) => {
    const [submission] = await rows(db, 'SELECT drive_id, image_type FROM submissions WHERE id = ?', [req.recordId]);
    return sendSubmissionImage(res, submission?.drive_id, submission?.image_type, `pengumpulan-${req.recordId}`);
  });
  router.get('/pengumpulan/:id/gambar/:imageId', findId, async (req, res) => {
    const imageId = idValue(req.params.imageId);
    if (!imageId) return missing(res);
    const [image] = await rows(db, 'SELECT drive_id, image_type FROM submission_images WHERE id = ? AND submission_id = ?',
      [imageId, req.recordId]);
    return sendSubmissionImage(res, image?.drive_id, image?.image_type, `pengumpulan-${req.recordId}-${imageId}`);
  });

  async function showComponents(req, res) {
    const scope = req.selectedClass;
    const q = filter(req);
    const page = pageNumber(req);
    const [components, assignments, [edit], capacity] = await Promise.all([
      rows(db, `SELECT c.*, a.title AS assignment_title,
        (SELECT COUNT(*) FROM scores s WHERE s.component_id = c.id) AS score_count
        FROM grade_components c LEFT JOIN assignments a ON a.id = c.assignment_id
        WHERE (? = '' OR c.class_name IN ('', ?))
          AND (? = '' OR LOCATE(?, c.name) OR LOCATE(?, COALESCE(NULLIF(c.class_name, ''), 'Semua kelas')) OR LOCATE(?, a.title))
        ORDER BY c.class_name, c.id LIMIT ${pageSize + 1} OFFSET ?`, [scope, scope, q, q, q, q, pageOffset(page)]),
      rows(db, 'SELECT id, title, class_name FROM assignments ORDER BY id DESC'),
      req.recordId ? rows(db, `SELECT c.*, (SELECT COUNT(*) FROM scores s WHERE s.component_id = c.id) AS score_count
        FROM grade_components c WHERE id = ?`, [req.recordId]) : [],
      componentWeight(db, scope)
    ]);
    if (req.recordId && !edit) return missing(res);
    const { items, nextPage } = pageResult(components, page);
    res.render('admin-components', {
      title: 'Komponen nilai', components: items, assignments, edit, q, page, nextPage,
      used: capacity / 100
    });
  }
  router.get('/nilai/komponen', showComponents);
  router.get('/nilai/komponen/:id', findId, showComponents);
  router.post('/nilai/komponen', csrf,
    form('/admin/nilai/komponen', req => saveComponent(db, req), '/admin/nilai/komponen?tambah=1'));
  router.post('/nilai/komponen/:id', findId, csrf,
    form('/admin/nilai/komponen', req => saveComponent(db, req, req.recordId), req => `/admin/nilai/komponen/${req.recordId}`));
  router.post('/nilai/komponen/:id/hapus', findId, csrf, form('/admin/nilai/komponen', req =>
    transaction(db, async conn => {
      await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
      await rows(conn, 'DELETE FROM scores WHERE component_id = ?', [req.recordId]);
      const result = await rows(conn, 'DELETE FROM grade_components WHERE id = ?', [req.recordId]);
      if (!result.affectedRows) throw new UserError('Komponen tidak ditemukan.');
      return 'Komponen dihapus.';
    })));

  router.get('/nilai', async (req, res) => {
    const [weight, { students, q, page, nextPage }, components] = await Promise.all([
      componentWeight(db, req.selectedClass),
      listStudents(db, req, true),
      rows(db, 'SELECT id, name, class_name FROM grade_components ORDER BY name, class_name, id')
    ]);
    const selected = components.find(item => item.id === idValue(req.query.komponen));
    const groups = Map.groupBy(components, item => item.class_name ? `class:${item.name}` : `all:${item.id}`);
    const options = [...groups.values()].map(group => ({
      ...group[0],
      classes: group[0].class_name ? group.map(item => item.class_name) : null,
      selected: group.includes(selected)
    }));
    res.render('admin-grades', {
      title: 'Nilai siswa',
      weight: weight / 100,
      students,
      q,
      page,
      nextPage,
      importOptions: options,
      importOpen: req.query.impor === '1',
      preferredImportClass: selected?.class_name || req.selectedClass
    });
  });
  router.get('/nilai/template.xlsx', async (req, res) => {
    const componentId = idValue(req.query.komponen);
    const sessionClass = typeof req.session.classFilter === 'string' ? req.session.classFilter : '';
    try {
      const buffer = await gradeTemplateFor(db, componentId, importClassScope(req.query), sessionClass);
      res.attachment('template-nilai-siswa.xlsx').type(xlsxMime).send(buffer);
    } catch (error) {
      failForm(req, res, error, '/admin/nilai?impor=1' + (componentId ? `&komponen=${componentId}` : ''));
    }
  });
  router.post('/nilai/impor', uploadBack('/admin/nilai?impor=1', {
    size: 'Berkas Excel maksimal 2 MB.', other: 'Unggah satu berkas Excel .xlsx.'
  }), uploadGradeWorkbook, csrf, form('/admin/nilai', async req =>
    importGrades(db, idValue(req.body.component_id), await readGradeWorkbook(req.file), importClassScope(req.body)), '/admin/nilai?impor=1'));
  router.get('/nilai/:id', findId, async (req, res) => {
    const [[student], marks] = await Promise.all([
      rows(db, 'SELECT * FROM students WHERE id = ?', [req.recordId]),
      rows(db, `SELECT c.*, a.title AS assignment_title, sc.score, sc.note, s.id AS submission_id FROM grade_components c
        LEFT JOIN scores sc ON sc.component_id = c.id AND sc.student_id = ?
        LEFT JOIN assignments a ON a.id = c.assignment_id
        LEFT JOIN submissions s ON s.assignment_id = c.assignment_id AND s.student_id = ?
        JOIN students st ON st.id = ? AND (c.class_name = '' OR c.class_name = st.class_name)
        ORDER BY c.id`, [req.recordId, req.recordId, req.recordId])
    ]);
    if (!student) return missing(res);
    const edit = marks.find(item => item.id === idValue(req.query.ubah) && item.score !== null);
    const q = filter(req);
    const page = pageNumber(req);
    const term = q.toLocaleLowerCase('id');
    const filteredMarks = marks.filter(item => [item.name, item.assignment_title].some(value => value?.toLocaleLowerCase('id').includes(term)));
    const { items, nextPage } = pageResult(filteredMarks.slice(pageOffset(page), pageOffset(page + 1) + 1), page);
    res.render('admin-grade', { title: 'Nilai siswa', student, marks: items, available: marks.filter(item => item.score == null),
      edit, q, page, nextPage, summary: gradeSummary(marks) });
  });
  router.post('/nilai/:id', findId, csrf, form(gradePage, req => saveMark(db, req), req => `${gradePage(req)}?tambah=1`));
  router.post('/nilai/:id/:componentId', findId, csrf, form(gradePage, req => saveMark(db, req, true), gradeEdit));
  router.post('/nilai/:id/:componentId/hapus', findId, csrf, form(gradePage, req =>
    transaction(db, async conn => {
      await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
      const result = await rows(conn, 'DELETE FROM scores WHERE student_id = ? AND component_id = ?',
        [req.recordId, idValue(req.params.componentId)]);
      if (!result.affectedRows) throw new UserError('Nilai tidak ditemukan.');
      return 'Nilai dihapus.';
    })));
  return router;
}
