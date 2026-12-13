import { Router } from 'express';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { csrf, failForm, findId, flash, loginLimit, requireRole, signIn } from './app.js';
import { rows, transaction } from './db.js';
import { gradeSummary, hashPassword, textValue, UserError, verifyPassword } from './domain.js';
import { imageExtensions, imageType, uploadImageForm } from './drive.js';
import { queueDriveRemoval } from './drive-cleanup.js';

const passwordPath = '/siswa/kata-sandi';

function studentSession(student) {
  return {
    role: 'student',
    id: student.id,
    credentialVersion: createHash('sha256').update(student.password_hash ?? student.nisn).digest('hex')
  };
}

async function verifyStudentPassword(password, student) {
  const matchesHash = await verifyPassword(password.slice(0, 200), student?.password_hash);
  if (!student || !password || password.length > 200) return false;
  if (student.password_hash !== null) return matchesHash;
  const input = Buffer.from(password);
  const initial = Buffer.from(student.nisn);
  return input.length === initial.length && timingSafeEqual(input, initial);
}

export function studentRoutes(db, drive, cleanup) {
  const router = Router();
  const uploadLimit = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 15,
    keyGenerator: req => String(req.session.user.id),
    standardHeaders: 'draft-8', legacyHeaders: false,
    handler: (_req, res) => res.status(429).render('error', {
      title: 'Terlalu banyak unggahan', message: 'Tunggu beberapa menit dan coba kembali.'
    })
  });
  router.get('/', (req, res) => {
    if (req.session.user?.role === 'student') return res.redirect('/siswa');
    if (req.session.user?.role === 'admin') return res.redirect('/admin');
    res.render('student-login', { title: 'Portal siswa' });
  });

  router.post('/masuk', csrf, loginLimit(), async (req, res) => {
    const nisn = typeof req.body.nisn === 'string' ? req.body.nisn.trim() : '';
    const password = typeof req.body.password === 'string' ? req.body.password : '';
    const [student] = /^\d{10}$/.test(nisn)
      ? await rows(db, 'SELECT id, nisn, password_hash FROM students WHERE nisn = ? AND active = 1', [nisn]) : [];
    if (!await verifyStudentPassword(password, student)) {
      return res.status(401).render('student-login', {
        title: 'Portal siswa', flash: { type: 'error', message: 'NISN atau kata sandi salah.' }
      });
    }
    await signIn(req, studentSession(student));
    res.redirect(303, '/siswa');
  });

  router.use('/siswa', requireRole('student'), async (req, res, next) => {
    const [student] = await rows(db, 'SELECT id, nisn, name, class_name, password_hash FROM students WHERE id = ? AND active = 1',
      [req.session.user.id]);
    if (!student || req.session.user.credentialVersion !== studentSession(student).credentialVersion) {
      delete req.session.user;
      flash(req, 'error', student ? 'Sesi berakhir. Masuk kembali dengan kata sandi saat ini.' : 'Data siswa sudah tidak aktif.');
      return res.redirect(303, '/');
    }
    req.student = student;
    next();
  });

  router.get('/siswa/updates', (req, res) => req.app.locals.live.subscribe(req, res));
  router.get(passwordPath, (_req, res) => res.render('student-password', { title: 'Ubah kata sandi' }));

  router.post(passwordPath, csrf, loginLimit({ keyGenerator: req => String(req.student.id) }), async (req, res) => {
    const student = req.student;
    const current = typeof req.body.current_password === 'string' ? req.body.current_password : '';
    const password = typeof req.body.new_password === 'string' ? req.body.new_password : '';
    const error = message => res.status(400).render('student-password', {
      title: 'Ubah kata sandi', flash: { type: 'error', message }
    });
    if (!await verifyStudentPassword(current, student)) return error('Kata sandi saat ini salah.');
    if (password.length < 12 || password.length > 200 || !password.trim()) {
      return error('Kata sandi baru harus berisi 12–200 karakter.');
    }
    if (password === current) return error('Pilih kata sandi yang berbeda dari kata sandi saat ini.');
    if (password !== req.body.confirm_password) return error('Konfirmasi kata sandi baru tidak cocok.');

    const hash = await hashPassword(password);
    const result = await rows(db, `UPDATE students SET password_hash = ?
      WHERE id = ? AND active = 1 AND nisn = ? AND password_hash <=> ?`,
    [hash, student.id, student.nisn, student.password_hash]);
    if (!result.affectedRows) return error('Data akun berubah. Masuk kembali sebelum mencoba lagi.');
    await signIn(req, studentSession({ ...student, password_hash: hash }));
    flash(req, 'success', 'Kata sandi berhasil diubah.');
    res.redirect(303, '/siswa');
  });

  router.get('/siswa', async (req, res) => {
    const { id: studentId, name, class_name } = req.student;
    const [assignments, rawComponents] = await Promise.all([
      rows(db, `SELECT a.id, a.title, a.description, a.due_at, a.submission_mode,
        s.submitted_at, s.note, (s.drive_id IS NOT NULL) AS has_image,
        (SELECT COUNT(*) FROM submission_images si WHERE si.submission_id = s.id) AS image_count,
        (a.due_at IS NOT NULL AND a.due_at <= UTC_TIMESTAMP()) AS closed
        FROM assignments a LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_id = ?
        WHERE a.published = 1 AND (a.class_name IS NULL OR a.class_name = ?)
        ORDER BY s.submitted_at IS NOT NULL, closed, a.due_at IS NULL, a.due_at, a.id DESC`,
      [studentId, class_name]),
      rows(db, `SELECT c.id, c.name, c.weight, s.score, s.note AS score_note, a.title AS assignment_title
        FROM grade_components c
        LEFT JOIN scores s ON s.component_id = c.id AND s.student_id = ?
        LEFT JOIN assignments a ON a.id = c.assignment_id
          AND a.published = 1 AND (a.class_name IS NULL OR a.class_name = ?)
        WHERE c.class_name = '' OR c.class_name = ?
        ORDER BY c.id`, [studentId, class_name, class_name])
    ]);
    const components = rawComponents.map(item => ({
      ...item,
      weighted: item.score == null ? null : gradeSummary([item]).total
    }));
    res.render('student', {
      title: 'Daftar tugas',
      student: { name, class_name },
      assignments,
      components,
      grade: gradeSummary(components)
    });
  });

  router.post('/siswa/tugas/:id/hapus', findId, csrf, async (req, res) => {
    try {
      await transaction(db, async conn => {
        const [submission] = await rows(conn, `SELECT s.id, s.drive_id,
          (a.due_at IS NOT NULL AND a.due_at <= UTC_TIMESTAMP()) AS closed
          FROM submissions s JOIN assignments a ON a.id = s.assignment_id
          JOIN students st ON st.id = s.student_id
          WHERE s.assignment_id = ? AND s.student_id = ? AND st.active = 1 AND a.published = 1
            AND (a.class_name IS NULL OR a.class_name = st.class_name) FOR UPDATE`, [req.recordId, req.student.id]);
        if (!submission) throw new UserError('Jawaban tidak ditemukan.');
        if (submission.closed) throw new UserError('Tenggat sudah lewat. Jawaban tidak bisa dihapus.');
        const images = await rows(conn,
          'SELECT drive_id FROM submission_images WHERE submission_id = ? FOR UPDATE', [submission.id]);
        const deleted = await rows(conn, `DELETE FROM submissions WHERE id = ? AND EXISTS
          (SELECT 1 FROM assignments WHERE id = ? AND (due_at IS NULL OR due_at > UTC_TIMESTAMP()))`,
        [submission.id, req.recordId]);
        if (!deleted.affectedRows) throw new UserError('Tenggat sudah lewat. Jawaban tidak bisa dihapus.');
        const driveIds = new Set([submission.drive_id, ...images.map(image => image.drive_id)].filter(Boolean));
        for (const driveId of driveIds) await queueDriveRemoval(conn, driveId);
      });
      void cleanup();
      req.app.locals.live.publish(req.student.id);
      flash(req, 'success', 'Jawaban dihapus. Kamu bisa mengirim ulang sebelum tenggat.');
      res.redirect(303, '/siswa');
    } catch (error) {
      failForm(req, res, error, '/siswa');
    }
  });

  router.post('/siswa/tugas/:id/kirim', findId, uploadLimit, uploadImageForm, csrf,
    async (req, res) => {
      const conn = await db.getConnection();
      const uploadedDriveIds = [];
      let committing = false;
      try {
        const note = textValue(req.body.note, 1000, 'Catatan', false);
        const files = Array.isArray(req.files) ? req.files : (req.file ? [req.file] : []);
        const validated = files.map(file => ({ buffer: file.buffer, type: imageType(file.buffer) }));
        const hasFile = files.length > 0;
        const allValid = hasFile && validated.every(item => item.type);
        await conn.beginTransaction();
        const [assignment] = await rows(conn, `SELECT a.id, a.submission_mode FROM assignments a
          INNER JOIN students s ON s.id = ?
          WHERE a.id = ? AND s.active = 1 AND a.published = 1
            AND (a.class_name IS NULL OR a.class_name = s.class_name)
            AND (a.due_at IS NULL OR a.due_at > UTC_TIMESTAMP()) LOCK IN SHARE MODE`, [req.session.user.id, req.recordId]);
        if (!assignment) throw new UserError('Tugas ini tidak tersedia atau sudah melewati tenggat.');
        if (assignment.submission_mode === 'image_required') {
          if (!allValid) throw new UserError('Tugas ini mewajibkan gambar jawaban JPG, PNG, atau WebP maksimal 5 MB.');
        } else if (assignment.submission_mode === 'note_only') {
          if (hasFile) throw new UserError('Tugas ini hanya menerima catatan atau tautan tanpa gambar.');
          if (!note) throw new UserError('Isi catatan atau tautan jawaban untuk mengumpulkan tugas ini.');
        } else {
          if (hasFile && !allValid) throw new UserError('Pilih gambar JPG, PNG, atau WebP dengan ukuran maksimal 5 MB.');
          if (!hasFile && !note) throw new UserError('Unggah gambar jawaban atau isi catatan/tautan jawaban.');
        }
        const result = await rows(conn, `INSERT INTO submissions (assignment_id, student_id, note, submitted_at)
          VALUES (?, ?, ?, UTC_TIMESTAMP())`, [assignment.id, req.session.user.id, note]);
        for (let i = 0; i < validated.length; i++) {
          const { buffer, type } = validated[i];
          const filename = `tugas-${randomUUID()}.${imageExtensions.get(type)}`;
          const driveId = await drive.upload(filename, buffer, type);
          uploadedDriveIds.push(driveId);
          await rows(conn, `INSERT INTO submission_images (submission_id, drive_id, image_type, sort_order)
            VALUES (?, ?, ?, ?)`, [result.insertId, driveId, type, i]);
        }
        if (uploadedDriveIds.length) {
          await rows(conn, 'UPDATE submissions SET drive_id = ?, image_type = ? WHERE id = ?',
            [uploadedDriveIds[0], validated[0].type, result.insertId]);
        }
        committing = true;
        await conn.commit();
        req.app.locals.live.publish(req.student.id);
        flash(req, 'success', 'Tugas berhasil dikumpulkan.');
        res.redirect(303, '/siswa');
      } catch (error) {
        await conn.rollback().catch(() => {});
        if (!committing) {
          for (const driveId of uploadedDriveIds) {
            await drive.remove(driveId).catch(() => console.error('Berkas perlu diperiksa di Drive:', driveId));
          }
        }
        if (error.code === 'ER_DUP_ENTRY') error = new UserError('Tugas ini sudah kamu kumpulkan.');
        failForm(req, res, error, '/siswa');
      } finally {
        conn.release();
      }
    });
  return router;
}
