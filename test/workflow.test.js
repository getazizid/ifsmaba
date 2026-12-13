import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createHash, randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import mysql from 'mysql2/promise';
import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';
import { createApp } from '../src/app.js';
import { makePool, rows } from '../src/db.js';
import { dateInput, gradeSummary, hashPassword, mark, parseDate, UserError } from '../src/domain.js';
import { imageType, makeDrive } from '../src/drive.js';
import { ensureLearningJournals, migrateAssignmentSubmissionMode, migrateScoreNotes,
  migrateStudentGender, migrateStudentPasswords, migrateSubmissionImages } from '../src/migrate.js';
import { xlsxMime } from '../src/student-workbook.js';
import { ensureTrashTable } from '../src/trash.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQioAAAAASUVORK5CYII=', 'base64');

test('Bobot, nilai nol, dan nilai kosong dihitung terpisah', () => {
  assert.deepEqual(gradeSummary([
    { weight: '33.33', score: '78.12' }, { weight: '33.33', score: '0' }, { weight: '33.34', score: null }
  ]), { weight: 100, assessed: 66.66, total: 26.037396 });
  assert.equal(mark('98,25', 'UH'), 98.25);
  assert.throws(() => mark('100.01', 'UH'), UserError);
});

test('Tanggal WIB disimpan sebagai UTC dan tanggal mustahil ditolak', () => {
  const deadline = parseDate('2026-12-16T08:00');
  assert.equal(deadline.toISOString(), '2026-12-16T01:00:00.000Z');
  assert.equal(dateInput(deadline), '2026-12-16T08:00');
  assert.throws(() => parseDate('2026-02-29T08:00'), UserError);
});

test('Adapter Drive mengirim rahasia dari server dan memeriksa isi gambar', async () => {
  const secret = 'secret-for-unit-tests-00000000000000';
  const id = 'testDrive-abcdefgh';
  const actions = [];
  const drive = makeDrive('https://script.google.com/macros/s/test/exec', secret, async (_url, options) => {
    const body = JSON.parse(options.body);
    actions.push(body.action);
    assert.equal(body.secret, secret);
    if (body.action === 'upload') assert.equal(body.base64, png.toString('base64'));
    if (body.action === 'read' || body.action === 'remove') assert.equal(body.id, id);
    return Response.json({ ok: true, id, base64: png.toString('base64') });
  });
  assert.equal(await drive.upload('tugas-test.png', png, imageType(png)), id);
  assert.deepEqual(await drive.read(id, 'image/png'), png);
  await drive.remove(id);
  await drive.check();
  assert.deepEqual(actions, ['upload', 'read', 'remove', 'ping']);
  assert.equal(imageType(Buffer.from('<script>alert(1)</script>')), null);
});

function client(base) {
  let cookie = '';
  let token;
  async function request(path, body, accept, live = false) {
    const headers = new Headers({ 'X-Forwarded-Proto': 'https', 'X-Forwarded-For': '192.0.2.5' });
    if (cookie) headers.set('Cookie', cookie);
    if (accept) headers.set('Accept', accept);
    if (live) headers.set('X-Portal-Live', '1');
    let method = 'GET';
    if (body) {
      method = 'POST';
      if (body instanceof FormData || body instanceof URLSearchParams) {
        body.set('_csrf', token);
      } else {
        body = new URLSearchParams({ _csrf: token, ...body });
      }
    }
    const result = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    const updated = result.headers.get('set-cookie');
    if (updated) {
      assert.match(updated, /; Secure(?:;|$)/i);
      cookie = updated.split(';')[0];
    }
    return result;
  }
  return {
    request,
    async page(path, expected = 200) {
      const result = await request(path);
      const html = await result.text();
      assert.equal(result.status, expected, path + '\n' + html.slice(0, 500));
      token = html.match(/name="_csrf" value="([a-f0-9]{64})"/)?.[1] || token;
      return html;
    },
    async post(path, data, expected = 303) {
      const result = await request(path, data);
      assert.equal(result.status, expected, path + '\n' + (await result.text()).slice(0, 500));
      return result.headers.get('location');
    }
  };
}

test('Alur HTTP admin dan siswa menggunakan tabel MySQL nyata', {
  skip: !process.env.TEST_MYSQL_PORT && 'Isi TEST_MYSQL_PORT untuk mengaktifkan integrasi MySQL.'
}, async t => {
  const connection = {
    host: '127.0.0.1',
    port: Number(process.env.TEST_MYSQL_PORT),
    user: process.env.TEST_MYSQL_USER || 'root',
    password: process.env.TEST_MYSQL_PASSWORD || '',
    timezone: 'Z'
  };
  const schemaName = 'ruang_tugas_test_' + randomBytes(6).toString('hex');
  const setup = await mysql.createConnection({ ...connection, multipleStatements: true });
  let db;
  let server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    await db?.end();
    try {
      await setup.query('DROP DATABASE IF EXISTS ??', [schemaName]);
    } finally {
      await setup.end();
    }
  });
  await setup.query('CREATE DATABASE ?? CHARACTER SET utf8mb4', [schemaName]);
  await setup.query('USE ??', [schemaName]);
  const schema = await readFile(new URL('../sql/schema.sql', import.meta.url), 'utf8');
  await setup.query(schema
    .replace('  password_hash VARCHAR(255) DEFAULT NULL,', '')
    .replace('  gender CHAR(1) DEFAULT NULL,', '')
    .replace("  note VARCHAR(500) NOT NULL DEFAULT '',", '')
    .replace("  submission_mode VARCHAR(20) NOT NULL DEFAULT 'image_or_note',", ''));
  await migrateStudentPasswords(setup);
  await migrateStudentPasswords(setup);
  await migrateStudentGender(setup);
  await migrateStudentGender(setup);
  await migrateScoreNotes(setup);
  await migrateScoreNotes(setup);
  await migrateAssignmentSubmissionMode(setup);
  await migrateAssignmentSubmissionMode(setup);
  await migrateSubmissionImages(setup);
  await migrateSubmissionImages(setup);
  await ensureTrashTable(setup);
  await ensureTrashTable(setup);
  await ensureLearningJournals(setup);
  await setup.query('ALTER TABLE learning_journals DROP COLUMN attendance');
  await ensureLearningJournals(setup);
  await ensureLearningJournals(setup);
  db = makePool({ ...connection, database: schemaName });
  const password = 'kata-sandi-admin-uji';
  await rows(db, 'INSERT INTO admins (username, password_hash) VALUES (?, ?)', ['admin', await hashPassword(password)]);
  const files = new Map();
  let driveUnavailable = false;
  const drive = {
    async upload(name, bytes) {
      if (driveUnavailable) throw new UserError('Drive uji gagal.');
      const id = 'test-drive-' + name;
      files.set(id, bytes);
      return id;
    },
    async read(id) { return files.get(id); },
    async remove(id) { files.delete(id); }
  };
  server = createApp({
    appName: 'Informatika', schoolName: 'SMAN 1 Batu', secret: randomBytes(32).toString('hex'),
    production: true, trustProxy: 1
  }, db, drive).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = 'http://127.0.0.1:' + server.address().port;
  const admin = client(base);
  const student = client(base);
  const otherSession = client(base);
  const otherStudent = client(base);
  const formData = (bytes = png) => {
    const data = new FormData();
    data.set('image', new Blob([bytes], { type: 'image/png' }), 'jawaban.png');
    data.set('note', 'Catatan siswa');
    return data;
  };
  const workbookData = async cells => {
    const data = new FormData();
    const workbook = await writeExcelFile([['NISN', 'Nama', 'Kelas', 'Status'], ...cells]).toBuffer();
    data.set('workbook', new Blob([workbook], { type: xlsxMime }), 'siswa.xlsx');
    return data;
  };

  const health = await fetch(base + '/health');
  assert.deepEqual(await health.json(), { ok: true });
  const loginPage = await fetch(base);
  const loginMarkup = await loginPage.text();
  assert.match(loginMarkup, /Informatika/);
  assert.match(loginMarkup, /SMAN 1 Batu/);
  const stylesheetPath = loginMarkup.match(/href="(\/assets\/app\.css\?v=[a-f0-9]{12})"/)?.[1];
  assert.ok(stylesheetPath);
  const stylesheet = await fetch(base + stylesheetPath);
  assert.equal(stylesheet.status, 200);
  assert.match(stylesheet.headers.get('content-type'), /text\/css/);
  const css = Buffer.from(await stylesheet.arrayBuffer());
  assert.match(css.toString('utf8'), /--primary: #1759c3/);
  assert.equal(new URL(base + stylesheetPath).searchParams.get('v'), createHash('sha256').update(css).digest('hex').slice(0, 12));
  assert.match(await admin.page('/admin/masuk'), /data-password-toggle/);
  await admin.post('/admin/masuk', { username: 'admin', password, _csrf: 'salah' }, 403);
  await admin.post('/admin/masuk', { username: 'admin', password: 'salah' }, 401);
  assert.equal(await admin.post('/admin/masuk', { username: 'admin', password }), '/admin');
  const adminMarkup = await admin.page('/admin');
  const sidebarMarkup = adminMarkup.match(/<aside class="sidebar"[\s\S]*?<\/aside>/)[0];
  const sidebarLinks = [...sidebarMarkup.matchAll(/<a class="nav-tone-[^"]+"[\s\S]*?<\/a>/g)];
  assert.ok(sidebarLinks.length >= 8);
  for (const [link] of sidebarLinks) assert.match(link, /<svg class="menu-icon"/);
  const topLevelMenu = sidebarMarkup.match(/<nav aria-label="Menu admin">[\s\S]*?<\/nav>/)[0]
    .replace(/<div class="nav-submenu">[\s\S]*?<\/div>/g, '');
  assert.deepEqual([...topLevelMenu.matchAll(/<span>([^<]+)<\/span>/g)].map(([, label]) => label),
    ['Dashboard', 'Data Siswa', 'Tugas', 'Nilai', 'Jurnal Pembelajaran', 'Sampah']);
  assert.match(sidebarMarkup, /href="\/admin\/sampah"/);
  assert.match(await admin.page('/admin/siswa?kelas='), /<dialog[^>]+id="student-form"/);
  assert.match(await admin.page('/admin/siswa?impor=1'), /<dialog[^>]+id="student-import"[^>]+open data-auto-open/);
  assert.equal((await student.request('/admin/siswa/template.xlsx')).status, 303);
  const template = await admin.request('/admin/siswa/template.xlsx');
  assert.equal(template.status, 200);
  assert.equal(template.headers.get('content-type'), xlsxMime);
  assert.match(template.headers.get('content-disposition'), /attachment;.*template-data-siswa.xlsx/);
  assert.deepEqual(await readSheet(Buffer.from(await template.arrayBuffer()), 'Data Siswa'),
    [['NISN', 'Nama', 'Kelas', 'Jenis Kelamin', 'Status']]);
  assert.match(await admin.page('/admin/siswa?tambah=1'), /<dialog[^>]+id="student-form"[^>]+open data-auto-open/);
  await admin.post('/admin/siswa', { nisn: '0012345678', name: 'Siswa Uji', class_name: 'XI-A', gender: 'L', active: 'on' });
  await admin.post('/admin/siswa', { nisn: '0012345679', name: 'Siswa lain', class_name: 'XI-B', gender: 'P', active: 'on' });
  const studentListPage = await admin.page('/admin/siswa?kelas=');
  assert.match(studentListPage, /Laki-laki/);
  assert.match(studentListPage, /Perempuan/);
  assert.match(await admin.page('/admin/siswa/1'), /0012345678/);
  await admin.post('/admin/siswa/1', { nisn: '0012345678', name: 'Siswa Uji', class_name: 'XI-A', gender: 'L', active: 'on' });
  await admin.page('/admin/tugas');
  await admin.post('/admin/tugas', { title: 'Tugas IPA', description: 'Jawab soal', class_name: 'XI-A', published: 'on' });
  await admin.post('/admin/tugas', { title: 'Tugas kelas lain', description: 'Untuk XI-B', class_name: 'XI-B', published: 'on' });
  await admin.post('/admin/tugas', { title: 'Tugas lama', description: 'Tenggat lampau', due_at: '2000-01-01T07:00', published: 'on' });
  await admin.post('/admin/tugas', { title: 'Tugas draf', description: 'Belum terbit' });
  assert.match(await admin.page('/admin/tugas/1'), /Tugas IPA/);
  await admin.post('/admin/tugas/1', { title: 'Tugas IPA', description: 'Jawab soal', class_name: 'XI-A', published: 'on' });

  assert.equal(await student.post('/siswa/tugas/1/kirim', formData()), '/');
  assert.match(await student.page('/'), /name="password" type="password"/);
  await student.post('/masuk', { nisn: '9999999999', password: '9999999999' }, 401);
  await student.post('/masuk', { nisn: '0012345678' }, 401);
  assert.equal(await student.post('/masuk', { nisn: '0012345678', password: '0012345678' }), '/siswa');
  await otherSession.page('/');
  await otherSession.post('/masuk', { nisn: '0012345678', password: '0012345678' });
  assert.match(await student.page('/siswa'), /href="\/siswa\/kata-sandi"/);
  assert.match(await student.page('/siswa/kata-sandi'), /name="new_password" type="password"/);
  const change = {
    current_password: '0012345678',
    new_password: 'kata-sandi-siswa-uji',
    confirm_password: 'kata-sandi-siswa-uji'
  };
  await student.post('/siswa/kata-sandi', { ...change, _csrf: 'salah' }, 403);
  await student.post('/siswa/kata-sandi', { ...change, current_password: 'salah' }, 400);
  await student.post('/siswa/kata-sandi', { ...change, confirm_password: 'berbeda' }, 400);
  assert.equal(await student.post('/siswa/kata-sandi', change), '/siswa');
  assert.match(await student.page('/siswa'), /Kata sandi berhasil diubah/);
  assert.equal((await otherSession.request('/siswa')).headers.get('location'), '/');
  await otherSession.page('/');
  await otherSession.post('/masuk', { nisn: '0012345678', password: '0012345678' }, 401);
  assert.equal(await otherSession.post('/masuk', { nisn: '0012345678', password: change.new_password }), '/siswa');
  const tasks = await student.page('/siswa');
  assert.match(tasks, /Tugas IPA/);
  assert.match(tasks, /Ditutup/);
  assert.match(tasks, /Belum ada nilai/);
  assert.doesNotMatch(tasks, /Tugas kelas lain|Tugas draf/);
  await student.post('/siswa/tugas/2/kirim', formData());
  await student.post('/siswa/tugas/3/kirim', formData());
  await student.post('/siswa/tugas/4/kirim', formData());
  await student.post('/siswa/tugas/1/kirim', { note: '   ' });
  assert.match(await student.page('/siswa'), /Unggah gambar jawaban atau isi catatan\/tautan/);
  await student.post('/siswa/tugas/1/kirim', formData(Buffer.from('bukan gambar')));
  assert.match(await student.page('/siswa'), /Pilih gambar/);
  driveUnavailable = true;
  await student.post('/siswa/tugas/1/kirim', formData());
  assert.match(await student.page('/siswa'), /Drive uji gagal/);
  assert.equal((await rows(db, 'SELECT COUNT(*) AS count FROM submissions'))[0].count, 0);
  driveUnavailable = false;
  assert.equal((await client(base).request('/siswa/updates', undefined, 'text/event-stream')).status, 303);
  assert.equal((await student.request('/admin/updates', undefined, 'text/event-stream')).status, 303);
  const stream = await admin.request('/admin/updates', undefined, 'text/event-stream');
  assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
  assert.equal(stream.headers.get('x-accel-buffering'), 'no');
  const reader = stream.body.getReader();
  try {
    const nextEvent = async () => {
      let timer;
      try {
        const { value } = await Promise.race([reader.read(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Timed out waiting for portal update')), 3000);
        })]);
        return Buffer.from(value).toString();
      } finally {
        clearTimeout(timer);
      }
    };
    assert.match(await nextEvent(), /retry:/);
    await Promise.all([
      student.post('/siswa/tugas/1/kirim', formData()),
      student.post('/siswa/tugas/1/kirim', formData())
    ]);
    assert.match(await nextEvent(), /event: change\ndata: \{\}/);
    const backgroundPage = await student.request('/siswa', undefined, undefined, true);
    const message = /Tugas berhasil dikumpulkan|Tugas ini sudah kamu kumpulkan/;
    assert.doesNotMatch(await backgroundPage.text(), message);
    assert.match(await student.page('/siswa'), message);
  } finally {
    await reader.cancel();
  }
  assert.match(await student.page('/siswa'), /Terkumpul/);
  assert.equal(files.size, 1);
  const [submission] = await rows(db, 'SELECT id, note FROM submissions');
  assert.equal(submission.note, 'Catatan siswa');
  assert.equal((await student.request('/admin/pengumpulan/' + submission.id + '/gambar')).status, 303);
  const submissions = await admin.page('/admin/pengumpulan?tugas=1');
  assert.match(submissions, /<strong>Siswa Uji<\/strong>\s*<small class="tabular">NISN 0012345678/);
  assert.doesNotMatch(submissions, /data-student-name="Siswa lain"/);
  assert.match(submissions, /id="submission-preview"/);
  assert.match(submissions, /data-review-trigger/);
  assert.match(submissions, /<button[^>]+data-image-toggle[^>]*>Ukuran asli<\/button>/);
  assert.doesNotMatch(submissions, /target="_blank"/);
  const submissionDetail = await admin.page('/admin/pengumpulan/' + submission.id);
  assert.match(submissionDetail, /Catatan siswa/);
  assert.match(submissionDetail, /<h2>Siswa Uji<\/h2>/);
  assert.match(submissionDetail, /<dd class="tabular">0012345678<\/dd>/);
  const latest = await admin.page('/admin');
  assert.match(latest, /<strong>Siswa Uji<\/strong>\s*<small class="tabular">NISN 0012345678/);
  assert.doesNotMatch(latest, /<strong>Siswa lain<\/strong>/);
  assert.match(submissionDetail, /<img[^>]+src="\/admin\/pengumpulan\/\d+\/gambar"/);
  assert.doesNotMatch(submissionDetail, /<a[^>]+href="\/admin\/pengumpulan\/\d+\/gambar"/);
  const image = await admin.request('/admin/pengumpulan/' + submission.id + '/gambar');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);

  assert.match(await admin.page('/admin/pengumpulan?tambah=1'), /id="submission-form"[^>]+open data-auto-open/);
  const manual = formData();
  manual.set('student_id', '2');
  manual.set('assignment_id', '1');
  await admin.post('/admin/pengumpulan', manual);
  const [manualSaved] = await rows(db, 'SELECT id, drive_id FROM submissions WHERE student_id = 2');
  assert.ok(manualSaved);
  assert.doesNotMatch(await admin.page('/admin/siswa?kelas=XI-B'), /0012345678/);
  assert.doesNotMatch(await admin.page('/admin/tugas'), /Tugas IPA/);
  const scopedAnswers = await admin.page('/admin/pengumpulan');
  assert.match(scopedAnswers, /data-nisn="0012345679"/);
  assert.doesNotMatch(scopedAnswers, /data-nisn="0012345678"/);
  assert.doesNotMatch(await admin.page('/admin/nilai'), /0012345678/);
  await admin.page('/admin/siswa?kelas=');
  const update = formData();
  update.set('student_id', '2');
  update.set('assignment_id', '1');
  update.set('note', 'Gambar diganti');
  assert.match(await admin.page(`/admin/pengumpulan/${manualSaved.id}?ubah=1`), /Ubah pengumpulan/);
  await admin.post(`/admin/pengumpulan/${manualSaved.id}`, update);
  const [updated] = await rows(db, 'SELECT id, drive_id, note FROM submissions WHERE student_id = 2');
  assert.notEqual(updated.drive_id, manualSaved.drive_id);
  assert.equal(updated.note, 'Gambar diganti');
  for (let count = 0; count < 20 && files.has(manualSaved.drive_id); count++) await delay(10);
  assert.equal(files.has(manualSaved.drive_id), false);
  await admin.post(`/admin/pengumpulan/${manualSaved.id}/hapus`, {});
  assert.equal((await rows(db, 'SELECT id FROM submissions WHERE student_id = 2')).length, 0);

  assert.match(await admin.page('/admin/nilai/komponen'), /id="component-form"/);
  await admin.post('/admin/nilai/komponen', { name: 'Tugas 1', weight: '25', assignment_id: '1' });
  await admin.post('/admin/nilai/komponen', { name: 'UH 1', weight: '75' });
  await admin.post('/admin/nilai/komponen', { name: 'Presentasi 1', weight: '10' });
  assert.match(await admin.page('/admin/nilai/komponen/1'), /Total bobot maksimal 100%/);
  await admin.post('/admin/nilai/komponen/1', { name: 'Tugas 1', weight: '25', assignment_id: '1' });
  assert.match(await admin.page('/admin/nilai/1'), /Tugas IPA/);
  assert.match(await admin.page('/admin/nilai/1?tambah=1'), /id="grade-form"[^>]+open data-auto-open/);
  const inlinePath = '/admin/pengumpulan/' + submission.id + '/nilai';
  const inlineOptions = await admin.request(inlinePath);
  const inlineData = await inlineOptions.json();
  assert.deepEqual(inlineData.student, { name: 'Siswa Uji', className: 'XI-A' });
  assert.deepEqual(inlineData.components.map(item => [item.name, item.score]), [['Tugas 1', null]]);
  assert.equal((await student.request(inlinePath)).status, 303);
  assert.equal((await admin.request(inlinePath, { component_id: '2', score: '90' }, 'application/json')).status, 422);
  assert.equal((await admin.request(inlinePath, { component_id: '1', score: '79', _csrf: 'salah' }, 'application/json')).status, 403);
  const inlineSaved = await admin.request(inlinePath, { component_id: '1', score: '79' }, 'application/json');
  assert.deepEqual(await inlineSaved.json(), { message: 'Nilai disimpan.', score: 79 });
  assert.match(await admin.page('/admin/pengumpulan/' + submission.id), /name="score"[^>]+value="79.00"/);
  await admin.post(inlinePath, { component_id: '1', score: '80' });
  assert.match(await admin.page('/admin/nilai?q=XI-A'), /<td>20<\/td>/);
  const partialGrade = await student.page('/siswa');
  assert.match(partialGrade, /<strong>20<small> \/ 100<\/small>/);
  assert.match(partialGrade, /Bobot dinilai: 25%/);
  assert.match(partialGrade, /Sementara/);
  await otherStudent.page('/');
  await otherStudent.post('/masuk', { nisn: '0012345679', password: '0012345679' });
  assert.match(await otherStudent.page('/siswa?siswa=1'), /Belum ada nilai/);
  await admin.post('/admin/nilai/2', { component_id: '1', score: '0' });
  assert.match(await otherStudent.page('/siswa'), /<strong>0<small> \/ 100<\/small>/);
  await admin.post('/admin/nilai/1', { component_id: '2', score: '85' });
  assert.match(await admin.page('/admin/nilai/1?ubah=2'), /Ubah nilai/);
  await admin.post('/admin/nilai/1/2', { score: '90', note: 'Perhatikan kemandirian pengerjaan' });
  assert.match(await admin.page('/admin/nilai/1'), /87,5/);
  assert.match(await admin.page('/admin/nilai/1'), /Perhatikan kemandirian pengerjaan/);
  const completeGrade = await student.page('/siswa?siswa=2');
  assert.match(completeGrade, /<strong>87,5<small> \/ 100<\/small>/);
  assert.match(completeGrade, /Perhatikan kemandirian pengerjaan/);
  assert.doesNotMatch(completeGrade, /Sementara/);
  await admin.post('/admin/nilai/1/2/hapus', {});
  assert.match(await admin.page('/admin/nilai?q=XI-A'), /<td>20<\/td>/);
  await admin.post('/admin/tugas/1/hapus', {});
  assert.equal((await rows(db, 'SELECT id FROM submissions WHERE assignment_id = 1')).length, 0);
  assert.equal((await rows(db, 'SELECT assignment_id FROM grade_components WHERE id = 1'))[0].assignment_id, null);
  assert.match(await admin.page('/admin/nilai?q=XI-A'), /<td>20<\/td>/);
  await admin.post('/admin/nilai/komponen/1/hapus', {});
  assert.equal((await rows(db, 'SELECT component_id FROM scores WHERE component_id = 1')).length, 0);
  assert.match(await admin.page('/admin/nilai/komponen'), /Komponen nilai dipindahkan ke Sampah/);
  await admin.post('/admin/nilai/1', { component_id: '2', score: '90' });
  await admin.post('/admin/siswa/1/hapus', {});
  assert.equal((await rows(db, 'SELECT student_id FROM scores WHERE student_id = 1')).length, 0);
  assert.equal((await rows(db, 'SELECT id FROM students WHERE id = 1')).length, 0);
  await admin.post('/admin/nilai/2', { component_id: '2', score: '84' });
  assert.equal(await admin.post('/admin/siswa/impor', await workbookData([
    ['0000008080', 'Siswa baru', 'XI-C', 'Nonaktif'],
    ['0012345679', 'Siswa yang diperbarui', 'XI-B', null]
  ])), '/admin/siswa');
  assert.match(await admin.page('/admin/siswa?q=0000008080'), /2 data siswa berhasil diimpor/);
  const [newStudent] = await rows(db, 'SELECT nisn, active FROM students WHERE nisn = ?', ['0000008080']);
  assert.equal(newStudent.nisn, '0000008080');
  assert.equal(newStudent.active, 0);
  assert.equal((await rows(db, 'SELECT name FROM students WHERE id = 2'))[0].name, 'Siswa yang diperbarui');
  assert.equal((await rows(db, 'SELECT COUNT(*) AS count FROM scores WHERE student_id = 2'))[0].count, 1);
  assert.equal(await admin.post('/admin/siswa/impor', await workbookData([
    ['0000008181', 'Tidak disimpan', 'XI-C', null],
    ['123', 'NISN tidak valid', 'XI-C', null]
  ])), '/admin/siswa?impor=1');
  assert.match(await admin.page('/admin/siswa?impor=1'), /Baris 3: NISN harus berisi 10 digit/);
  assert.equal((await rows(db, 'SELECT id FROM students WHERE nisn = ?', ['0000008181'])).length, 0);
  const componentPath = '/admin/nilai/komponen';
  const addComponentPage = await admin.page(componentPath + '?tambah=1&kelas=XI-B');
  assert.match(addComponentPage, /type="checkbox" name="class_name" value="XI-B" checked/);
  assert.match(addComponentPage, /type="checkbox" name="class_name" value="XI-C"/);
  const addPractice = name => new URLSearchParams([
    ['name', name], ['weight', '25'], ['class_checklist', '1'], ['class_name', 'XI-B'], ['class_name', 'XI-C']
  ]);
  const occupied = await rows(db, "INSERT INTO grade_components (name, weight, class_name) VALUES ('Bobot penghalang', 1, 'XI-C')");
  assert.equal(await admin.post(componentPath, addPractice('Batch ditolak')), componentPath + '?tambah=1');
  assert.match(await admin.page(componentPath + '?tambah=1'), /Bobot yang tersedia untuk kelas XI-C 24%/);
  assert.equal((await rows(db, "SELECT id FROM grade_components WHERE name = 'Batch ditolak'")).length, 0);
  await rows(db, 'DELETE FROM grade_components WHERE id = ?', [occupied.insertId]);

  assert.equal(await admin.post(componentPath, { name: 'Tanpa pilihan', weight: '1', class_checklist: '1' }), componentPath + '?tambah=1');
  assert.match(await admin.page(componentPath + '?tambah=1'), /Centang minimal satu kelas/);
  assert.equal(await admin.post(componentPath, addPractice('Praktik')), componentPath);
  const practice = await rows(db, "SELECT id, class_name FROM grade_components WHERE name = 'Praktik' ORDER BY class_name");
  assert.deepEqual(practice.map(item => item.class_name), ['XI-B', 'XI-C']);
  assert.match(await admin.page('/admin/nilai/komponen?kelas=XI-B'), new RegExp('/komponen/' + practice[0].id));
  assert.doesNotMatch(await admin.page('/admin/nilai/komponen'), new RegExp('/komponen/' + practice[1].id));
  await admin.post('/admin/nilai/komponen', { name: 'Melebihi bobot', weight: '1' });
  assert.match(await admin.page('/admin/nilai/komponen?tambah=1'), /Total bobot maksimal 100%/);
  await admin.post('/admin/nilai/2', { component_id: String(practice[1].id), score: '80' });
  assert.match(await admin.page('/admin/nilai/2'), /tidak ditemukan/);
  await admin.post('/admin/nilai/2', { component_id: String(practice[0].id), score: '80' });
  assert.match(await otherStudent.page('/siswa'), /<strong>83<small> \/ 100/);

  // Admin set and reset student password + 5-column Excel gender import
  await admin.post('/admin/siswa/2/kata-sandi', { new_password: 'SandiAdmin2026' });
  assert.match(await admin.page('/admin/siswa?q=0012345679'), /Kata sandi siswa diperbarui/);
  const kicked1 = await otherStudent.request('/siswa');
  assert.equal(kicked1.status, 303);
  await kicked1.text();
  await otherStudent.page('/');
  await otherStudent.post('/masuk', { nisn: '0012345679', password: '0012345679' }, 401);
  assert.equal(await otherStudent.post('/masuk', { nisn: '0012345679', password: 'SandiAdmin2026' }), '/siswa');
  await admin.post('/admin/siswa/2/kata-sandi/reset', {});
  assert.match(await admin.page('/admin/siswa?q=0012345679'), /Kata sandi siswa direset ke NISN/);
  const kicked2 = await otherStudent.request('/siswa');
  assert.equal(kicked2.status, 303);
  await kicked2.text();
  await otherStudent.page('/');
  await otherStudent.post('/masuk', { nisn: '0012345679', password: 'SandiAdmin2026' }, 401);
  assert.equal(await otherStudent.post('/masuk', { nisn: '0012345679', password: '0012345679' }), '/siswa');

  const genderWorkbook = new FormData();
  const genderBuffer = await writeExcelFile([
    ['NISN', 'Nama', 'Kelas', 'Jenis Kelamin', 'Status'],
    ['0000009090', 'Siswa Gender', 'XI-C', 'P', 'Aktif']
  ]).toBuffer();
  genderWorkbook.set('workbook', new Blob([genderBuffer], { type: xlsxMime }), 'siswa-gender.xlsx');
  await admin.post('/admin/siswa/impor', genderWorkbook);
  assert.equal((await rows(db, 'SELECT gender FROM students WHERE nisn = ?', ['0000009090']))[0].gender, 'P');

  // Excel grade template & import (including component without assignment: UH 1)
  assert.equal((await student.request('/admin/nilai/template.xlsx')).status, 303);
  await admin.page('/admin/nilai?kelas=&impor=1');
  assert.match(await admin.page('/admin/nilai?impor=1'), /<dialog[^>]+id="grade-import"[^>]+open data-auto-open/);
  const gradeTpl = await admin.request('/admin/nilai/template.xlsx?komponen=2');
  assert.equal(gradeTpl.status, 200);
  assert.equal(gradeTpl.headers.get('content-type'), xlsxMime);
  assert.match(gradeTpl.headers.get('content-disposition'), /attachment;.*template-nilai-siswa.xlsx/);
  const gradeRows = await readSheet(Buffer.from(await gradeTpl.arrayBuffer()), 'Nilai Siswa');
  assert.deepEqual(gradeRows[0], ['NISN', 'Nama', 'Kelas', 'Nilai', 'Catatan']);
  assert.equal(gradeRows.find(r => r[0] === '0012345679')?.[3], 84);

  const gradeWorkbookData = async (componentId, cells, classes) => {
    const data = new FormData();
    data.set('component_id', String(componentId));
    if (classes) {
      data.set('class_checklist', '1');
      for (const className of classes) data.append('class_name', className);
    }
    const buf = await writeExcelFile([['NISN', 'Nama', 'Kelas', 'Nilai', 'Catatan'], ...cells]).toBuffer();
    data.set('workbook', new Blob([buf], { type: xlsxMime }), 'nilai.xlsx');
    return data;
  };
  assert.equal(await admin.post('/admin/nilai/impor', await gradeWorkbookData(2, [
    ['0012345679', 'Siswa yang diperbarui', 'XI-B', 92, 'Indikasi mencontek pada bagian B'],
    ['0000009090', 'Siswa Gender', 'XI-C', '88,5', 'Bagus'],
    ['0000008080', 'Siswa baru', 'XI-C', null, '']
  ])), '/admin/nilai');
  assert.match(await admin.page('/admin/nilai'), /2 nilai untuk UH 1 berhasil diimpor/);
  const updatedStudentPage = await otherStudent.page('/siswa');
  assert.match(updatedStudentPage, /<strong>89<small> \/ 100/);
  assert.match(updatedStudentPage, /Indikasi mencontek pada bagian B/);

  // Atomic validation: wrong class rejects whole grade import
  assert.equal(await admin.post('/admin/nilai/impor', await gradeWorkbookData(practice[0].id, [
    ['0012345679', 'Siswa yang diperbarui', 'XI-B', 95, ''],
    ['0000009090', 'Siswa Gender', 'XI-C', 90, '']
  ])), '/admin/nilai?impor=1');
  assert.match(await admin.page('/admin/nilai?impor=1'), /berada di kelas XI-C, bukan XI-B/);
  assert.match(await otherStudent.page('/siswa'), /<strong>89<small> \/ 100/);

  const practiceImport = '/admin/nilai?impor=1&komponen=' + practice[1].id;
  const practiceForm = await admin.page(practiceImport + '&kelas=XI-C');
  assert.match(practiceForm, /Praktik · 2 kelas/);
  assert.match(practiceForm, /name="class_name" value="XI-B" checked/);
  assert.match(practiceForm, /name="class_name" value="XI-C" checked/);
  const templateLink = practiceForm.match(/href="([^"]+)" data-grade-template-link/)?.[1];
  assert.ok(templateLink);
  const multiTemplate = await admin.request(templateLink.replaceAll('&amp;', '&'));
  assert.equal(multiTemplate.status, 200);
  const multiRows = await readSheet(Buffer.from(await multiTemplate.arrayBuffer()), 'Nilai Siswa');
  assert.equal(multiRows.find(row => row[0] === '0012345679')?.[3], 80);
  assert.equal(multiRows.find(row => row[0] === '0000009090')?.[2], 'XI-C');

  const practiceScores = [
    ['0012345679', '', 'XI-C', 95, 'Praktik kelas B'],
    ['0000009090', '', 'XI-B', 90, 'Praktik kelas C']
  ];
  assert.equal(await admin.post('/admin/nilai/impor', await gradeWorkbookData(practice[0].id, practiceScores, ['XI-B'])),
    '/admin/nilai?impor=1');
  assert.match(await admin.page('/admin/nilai?impor=1'), /berada di kelas XI-C, bukan XI-B/);
  assert.equal(Number((await rows(db, 'SELECT score FROM scores WHERE student_id = 2 AND component_id = ?', [practice[0].id]))[0].score), 80);
  assert.equal(await admin.post('/admin/nilai/impor', await gradeWorkbookData(practice[0].id, practiceScores, ['XI-B', 'XI-C'])),
    '/admin/nilai');
  const importedPractice = await rows(db, `SELECT st.nisn, c.class_name, sc.score FROM scores sc
    JOIN students st ON st.id = sc.student_id JOIN grade_components c ON c.id = sc.component_id
    WHERE c.name = 'Praktik' ORDER BY c.class_name`);
  assert.deepEqual(importedPractice.map(item => [item.nisn, item.class_name, Number(item.score)]), [
    ['0012345679', 'XI-B', 95], ['0000009090', 'XI-C', 90]
  ]);

  // Note/link-only student submission without image (even when Drive is unavailable)
  await admin.post('/admin/tugas', { title: 'Tugas Tautan', description: 'Kirim link jawaban', class_name: 'XI-B', published: 'on' });
  const [linkTask] = await rows(db, "SELECT id FROM assignments WHERE title = 'Tugas Tautan'");
  driveUnavailable = true;
  const linkData = new FormData();
  linkData.set('note', 'https://example.com/hasil-tugas');
  assert.equal(await otherStudent.post(`/siswa/tugas/${linkTask.id}/kirim`, linkData), '/siswa');
  const [linkSub] = await rows(db, 'SELECT id, drive_id, note FROM submissions WHERE assignment_id = ?', [linkTask.id]);
  assert.equal(linkSub.drive_id, null);
  assert.equal(linkSub.note, 'https://example.com/hasil-tugas');
  const studentLinkView = await otherStudent.page('/siswa');
  assert.match(studentLinkView, /Tanpa gambar/);
  assert.match(studentLinkView, /href="https:\/\/example\.com\/hasil-tugas"/);
  const adminLinkList = await admin.page('/admin/pengumpulan?kelas=XI-B');
  assert.match(adminLinkList, /Catatan \/ tautan/);
  assert.doesNotMatch(adminLinkList, /target="_blank"/);
  const adminLinkDetail = await admin.page(`/admin/pengumpulan/${linkSub.id}`);
  assert.match(adminLinkDetail, /Jawaban catatan \/ tautan/);
  assert.match(adminLinkDetail, /href="https:\/\/example\.com\/hasil-tugas"/);
  assert.doesNotMatch(adminLinkDetail, /target="_blank"/);
  const filteredSubmissions = await admin.page('/admin/pengumpulan?kelas=XI-B&q=0012345679');
  assert.match(filteredSubmissions, /data-student-name="Siswa yang diperbarui"/);
  assert.doesNotMatch(await admin.page('/admin/pengumpulan?q=identitas-tidak-cocok'), /data-review-trigger/);
  driveUnavailable = false;
  await admin.post(`/admin/pengumpulan/${linkSub.id}/hapus`, {});

  // Per-assignment submission_mode enforcement: image_required and note_only
  await admin.post('/admin/tugas', {
    title: 'Tugas Wajib Foto', description: 'Harus foto', class_name: 'XI-B',
    submission_mode: 'image_required', published: 'on'
  });
  const [reqImgTask] = await rows(db, "SELECT id FROM assignments WHERE title = 'Tugas Wajib Foto'");
  const noteOnlyAttempt = new FormData();
  noteOnlyAttempt.set('note', 'Coba tanpa foto');
  await otherStudent.post(`/siswa/tugas/${reqImgTask.id}/kirim`, noteOnlyAttempt);
  assert.match(await otherStudent.page('/siswa'), /mewajibkan gambar/);
  await otherStudent.post(`/siswa/tugas/${reqImgTask.id}/kirim`, formData());
  assert.equal((await rows(db, 'SELECT COUNT(*) AS count FROM submissions WHERE assignment_id = ?', [reqImgTask.id]))[0].count, 1);

  await admin.post('/admin/tugas', {
    title: 'Tugas Teks Saja', description: 'Hanya catatan', class_name: 'XI-B',
    submission_mode: 'note_only', published: 'on'
  });
  const [noteOnlyTask] = await rows(db, "SELECT id FROM assignments WHERE title = 'Tugas Teks Saja'");
  const noteOnlyPage = await otherStudent.page('/siswa');
  assert.match(noteOnlyPage, /Hanya catatan atau tautan \(tanpa gambar\)/);
  assert.doesNotMatch(noteOnlyPage, new RegExp(`id="file-${noteOnlyTask.id}"`));
  await otherStudent.post(`/siswa/tugas/${noteOnlyTask.id}/kirim`, formData());
  assert.match(await otherStudent.page('/siswa'), /tanpa gambar/);
  await otherStudent.post(`/siswa/tugas/${noteOnlyTask.id}/kirim`, { note: '   ' });
  assert.match(await otherStudent.page('/siswa'), /Isi catatan atau tautan/);
  driveUnavailable = true;
  await otherStudent.post(`/siswa/tugas/${noteOnlyTask.id}/kirim`, { note: 'Jawaban teks murni' });
  const [noteOnlySub] = await rows(db, 'SELECT id, drive_id, note FROM submissions WHERE assignment_id = ?', [noteOnlyTask.id]);
  assert.equal(noteOnlySub.drive_id, null);
  assert.equal(noteOnlySub.note, 'Jawaban teks murni');
  driveUnavailable = false;

  // Multi-image student submission, admin gallery, and cleanup
  await admin.post('/admin/tugas', {
    title: 'Tugas Multi Foto', description: 'Kirim beberapa halaman', class_name: 'XI-B',
    submission_mode: 'image_required', published: 'on'
  });
  const [multiTask] = await rows(db, "SELECT id FROM assignments WHERE title = 'Tugas Multi Foto'");
  const multiForm = new FormData();
  multiForm.append('image', new Blob([png], { type: 'image/png' }), 'hal1.png');
  multiForm.append('image', new Blob([png], { type: 'image/png' }), 'hal2.png');
  multiForm.set('note', 'Dua halaman jawaban');
  assert.equal(await otherStudent.post(`/siswa/tugas/${multiTask.id}/kirim`, multiForm), '/siswa');
  const [multiSub] = await rows(db, 'SELECT id, drive_id FROM submissions WHERE assignment_id = ?', [multiTask.id]);
  const multiImgs = await rows(db, 'SELECT id, drive_id, sort_order FROM submission_images WHERE submission_id = ? ORDER BY sort_order', [multiSub.id]);
  assert.equal(multiImgs.length, 2);
  assert.deepEqual(multiImgs.map(r => r.sort_order), [0, 1]);
  assert.equal(multiImgs[0].drive_id, multiSub.drive_id);
  assert.equal(files.has(multiImgs[0].drive_id), true);
  assert.equal(files.has(multiImgs[1].drive_id), true);
  assert.match(await otherStudent.page('/siswa'), /2 gambar/);
  assert.match(await admin.page('/admin/pengumpulan?kelas=XI-B'), /2 gambar/);
  const multiJson = await (await admin.request(`/admin/pengumpulan/${multiSub.id}/nilai`)).json();
  assert.deepEqual(multiJson.images, [
    `/admin/pengumpulan/${multiSub.id}/gambar`,
    `/admin/pengumpulan/${multiSub.id}/gambar/${multiImgs[1].id}`
  ]);
  const multiDetail = await admin.page(`/admin/pengumpulan/${multiSub.id}`);
  assert.match(multiDetail, /Gambar 1 dari 2/);
  assert.match(multiDetail, /Gambar 2 dari 2/);
  assert.match(multiDetail, new RegExp(`/admin/pengumpulan/${multiSub.id}/gambar/${multiImgs[1].id}`));
  assert.equal((await otherStudent.request(`/admin/pengumpulan/${multiSub.id}/gambar/${multiImgs[1].id}`)).status, 303);
  const secondImgRes = await admin.request(`/admin/pengumpulan/${multiSub.id}/gambar/${multiImgs[1].id}`);
  assert.equal(secondImgRes.status, 200);
  assert.deepEqual(Buffer.from(await secondImgRes.arrayBuffer()), png);
  const withdraw = `/siswa/tugas/${multiTask.id}/hapus`;
  await rows(db, 'UPDATE assignments SET due_at = UTC_TIMESTAMP() WHERE id = ?', [multiTask.id]);
  assert.doesNotMatch(await otherStudent.page('/siswa'), new RegExp(`action="${withdraw}"`));
  await otherStudent.post(withdraw, {});
  assert.match(await otherStudent.page('/siswa'), /Tenggat sudah lewat. Jawaban tidak bisa dihapus/);
  assert.equal((await rows(db, 'SELECT id FROM submissions WHERE id = ?', [multiSub.id])).length, 1);
  assert.equal(files.has(multiImgs[0].drive_id), true);
  await rows(db, 'UPDATE assignments SET due_at = UTC_TIMESTAMP() + INTERVAL 1 DAY WHERE id = ?', [multiTask.id]);
  const unrelatedStudent = client(base);
  await unrelatedStudent.page('/');
  await unrelatedStudent.post('/masuk', { nisn: '0000009090', password: '0000009090' });
  await unrelatedStudent.page('/siswa');
  await unrelatedStudent.post(withdraw, {});
  assert.match(await unrelatedStudent.page('/siswa'), /Jawaban tidak ditemukan/);
  assert.equal((await rows(db, 'SELECT id FROM submissions WHERE id = ?', [multiSub.id])).length, 1);
  await otherStudent.post(withdraw, {});
  assert.equal((await rows(db, 'SELECT id FROM submissions WHERE id = ?', [multiSub.id])).length, 0);
  assert.equal(files.has(multiImgs[0].drive_id), true);
  assert.equal(files.has(multiImgs[1].drive_id), true);
  const withdrawn = await rows(db, "SELECT id FROM trash_items WHERE kind = 'submission' AND detail LIKE '%Tugas Multi%'");
  assert.ok(withdrawn.length);

  for (let i = 1; i <= 31; i++) {
    await rows(db, 'INSERT INTO assignments (title, description) VALUES (?, ?)', [`Paginasi tugas ${i}`, 'Uji']);
    await rows(db, 'INSERT INTO grade_components (name, weight) VALUES (?, 0.01)', [`Paginasi komponen ${i}`]);
  }
  const tasksFirst = await admin.page('/admin/tugas?kelas=&q=Paginasi+tugas');
  assert.match(tasksFirst, /Paginasi tugas 31/);
  assert.doesNotMatch(tasksFirst, /Paginasi tugas 1</);
  assert.match(tasksFirst, /q=Paginasi%20tugas&amp;page=2/);
  const tasksNext = await admin.page('/admin/tugas?q=Paginasi+tugas&page=2');
  assert.match(tasksNext, /Paginasi tugas 1</);
  assert.doesNotMatch(tasksNext, /Paginasi tugas 31/);
  const componentsNext = await admin.page('/admin/nilai/komponen?q=Paginasi+komponen&page=2');
  assert.match(componentsNext, /Paginasi komponen 31/);
  assert.doesNotMatch(componentsNext, /Paginasi komponen 1</);

  const [published, draft] = await Promise.all([
    rows(db, "INSERT INTO assignments (title, description, class_name, published) VALUES ('Tugas Progres', 'Uji', 'XI-Progres', 1)"),
    rows(db, "INSERT INTO assignments (title, description, class_name, published) VALUES ('Draf Progres', 'Uji', 'XI-Progres', 0)")
  ]);
  const progressStudents = [];
  for (const [nisn, className, active] of [
    ['0000080101', 'XI-Progres', 1], ['0000080102', 'XI-Progres', 1],
    ['0000080103', 'XI-Progres', 0], ['0000080104', 'XI-Pembanding', 1]
  ]) {
    const result = await rows(db, 'INSERT INTO students (nisn, name, class_name, active) VALUES (?, ?, ?, ?)',
      [nisn, 'Siswa Progres', className, active]);
    progressStudents.push(result.insertId);
  }
  const addProgressAnswer = studentId => rows(db,
    "INSERT INTO submissions (assignment_id, student_id, note, submitted_at) VALUES (?, ?, 'Uji', UTC_TIMESTAMP())",
    [published.insertId, studentId]);
  await addProgressAnswer(progressStudents[0]);
  await addProgressAnswer(progressStudents[2]);
  const progressPath = '/admin/pengumpulan?tugas=' + published.insertId;
  const progress = await admin.page(progressPath + '&kelas=XI-Progres&q=tidak-cocok');
  assert.match(progress, /<progress class="submission-progress-bar" max="2" value="1"/);
  assert.match(progress, /Belum lengkap/);
  const progressFilter = progress.match(/<form[^>]+class="filter submission-filter"[\s\S]*?<\/form>/)?.[0];
  assert.ok(progressFilter);
  assert.match(progressFilter, /name="kelas" value="XI-Progres"/);
  assert.match(progressFilter, new RegExp('name="tugas"[\\s\\S]*?<option value="' + published.insertId + '" selected>'));
  const classFilter = progress.match(/<form action="\/admin\/pengumpulan" method="get" class="scope-bar" data-live-filter>[\s\S]*?<\/form>/)?.[0];
  assert.ok(classFilter);
  assert.match(classFilter, /name="kelas"[\s\S]*?<option value="XI-Progres" selected>/);
  assert.match(classFilter, new RegExp('name="tugas" value="' + published.insertId + '"'));
  assert.match(classFilter, /name="q" value="tidak-cocok"/);
  assert.match(progress, /Tidak ada pengumpulan yang cocok/);
  assert.match(await admin.page('/admin/pengumpulan?kelas=XI-Progres&status=belum'), /Pilih tugas untuk melihat siswa yang belum mengumpulkan/);
  const missingPath = progressPath + '&status=belum';
  const pendingList = await admin.page(missingPath + '&kelas=XI-Progres');
  const pendingTable = pendingList.match(/<div class="table-wrap"[^>]+aria-label="Siswa belum mengumpulkan"[\s\S]*?<\/table>/)?.[0];
  assert.ok(pendingTable);
  assert.match(pendingTable, /0000080102/);
  assert.doesNotMatch(pendingTable, /0000080101|0000080103|0000080104/);
  assert.match(pendingList, /name="status" value="belum"/);
  assert.match(await admin.page(missingPath + '&kelas=XI-Progres&q=0000080101'), /Tidak ada siswa yang cocok/);
  assert.match(await admin.page(progressPath + '&kelas=XI-Pembanding'), /Belum ada target pengumpulan untuk filter ini/);
  assert.match(await admin.page('/admin/pengumpulan?kelas=XI-Progres&tugas=' + draft.insertId), /Tugas masih draf/);
  await addProgressAnswer(progressStudents[1]);
  const complete = await admin.page(progressPath + '&kelas=');
  assert.match(complete, /<progress class="submission-progress-bar" max="2" value="2"/);
  assert.match(complete, /Semua terkumpul/);
  assert.match(await admin.page(missingPath + '&kelas='), /Semua siswa yang mendapat tugas ini sudah mengumpulkan/);

  for (let i = 1; i <= 31; i++) {
    const suffix = String(i).padStart(2, '0');
    await rows(db, "INSERT INTO students (nisn, name, class_name, active) VALUES (?, ?, 'XI-Progres', 1)",
      ['00000802' + suffix, 'Belum ' + suffix]);
  }
  const missingFirst = await admin.page(missingPath + '&kelas=XI-Progres&q=Belum');
  assert.match(missingFirst, /status=belum&amp;page=2/);
  const missingNext = await admin.page(missingPath + '&kelas=XI-Progres&q=Belum&page=2');
  const missingNextTable = missingNext.match(/<div class="table-wrap"[^>]+aria-label="Siswa belum mengumpulkan"[\s\S]*?<\/table>/)?.[0];
  assert.ok(missingNextTable);
  assert.match(missingNextTable, /<th class="table-number" scope="col" role="columnheader">\s*<span class="table-column-label">No\./);
  assert.match(missingNextTable, /data-open-table-options/);
  assert.match(missingNextTable, /<tr>\s*<td class="table-number">31<\/td>/);
  assert.match(missingNextTable, /0000080231/);
  assert.doesNotMatch(missingNextTable, /0000080201/);
  const descendingMissing = (await admin.page(missingPath + '&kelas=XI-Progres&urut=nama&arah=desc'))
    .match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(descendingMissing);
  assert.match(descendingMissing, /aria-sort="descending"/);
  assert.match(descendingMissing, /href="[^\"]*urut=nama&amp;arah=asc[^\"]*" data-live-table-link data-table-sort="nama"/);
  assert.match(descendingMissing, /0000080231[\s\S]*0000080230/);
  assert.doesNotMatch(descendingMissing, /0000080201/);
  const descendingNext = await admin.page(missingPath + '&kelas=XI-Progres&urut=nama&arah=desc&page=2');
  assert.match(descendingNext, /0000080201/);
  assert.match(descendingNext, /urut=nama&amp;arah=desc&amp;page=1/);
  const columnFiltered = (await admin.page(missingPath + '&kelas=XI-Progres&kolom=nisn&isi=0000080231'))
    .match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(columnFiltered);
  assert.match(columnFiltered, /0000080231/);
  assert.doesNotMatch(columnFiltered, /0000080230/);
  assert.match(missingNext, /data-copy-missing="[^"]+">Salin yang belum<\/button>/);
  const copyPath = missingPath + '&format=wa';
  const copyResponse = await admin.request(copyPath + '&kelas=XI-Progres&q=Belum+31&page=2', undefined, 'text/plain', true);
  assert.equal(copyResponse.status, 200);
  assert.match(copyResponse.headers.get('content-type'), /^text\/plain/);
  const copyText = await copyResponse.text();
  assert.match(copyText, /Tugas: .+\nUpdate: \d{1,2} .+ \d{4}, \d{1,2}\.\d{2} WIB\n\nKelas XI-Progres\n1\. Belum 01\n/);
  assert.match(copyText, /\n31\. Belum 31$/);
  assert.doesNotMatch(copyText, /00000802/);
  const noPending = await admin.request(copyPath + '&kelas=XI-Pembanding');
  assert.match(await noPending.text(), /Tidak ada siswa yang belum mengumpulkan/);

  const batchTask = new URLSearchParams([
    ['title', 'Tugas tiga kelas'], ['description', 'Buat laporan'], ['published', 'on'], ['class_checklist', '1'],
    ['class_name', 'XI-B'], ['class_name', 'XI-C'], ['class_name', 'XI-Progres']
  ]);
  assert.equal(await admin.post('/admin/tugas', batchTask), '/admin/tugas');
  const classTasks = await rows(db, "SELECT id, class_name FROM assignments WHERE title = 'Tugas tiga kelas' ORDER BY class_name");
  assert.deepEqual(classTasks.map(item => item.class_name), ['XI-B', 'XI-C', 'XI-Progres']);
  await rows(db, "INSERT INTO submissions (assignment_id, student_id, note, submitted_at) VALUES (?, 2, 'Uji', UTC_TIMESTAMP()), (?, ?, 'Uji', UTC_TIMESTAMP())",
    [classTasks[0].id, classTasks[2].id, progressStudents[0]]);
  const groupedTasks = await admin.page('/admin/tugas?kelas=XI-B&q=Tugas+tiga+kelas');
  const taskTable = groupedTasks.match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(taskTable);
  assert.equal([...taskTable.matchAll(/<strong>Tugas tiga kelas<\/strong>/g)].length, 1);
  assert.match(taskTable, /<th scope="col" role="columnheader">\s*<span class="table-column-label">\s*Kelas tujuan/);
  assert.match(taskTable, /<td class="assignment-classes">[\s\S]*?>XI-B<\/span>[\s\S]*?>XI-C<\/span>[\s\S]*?>XI-Progres<\/span>/);
  assert.match(taskTable, /Tugas tiga kelas, 2 masuk/);
  const filteredTaskGroup = (await admin.page('/admin/tugas?kelas=XI-B&kolom=kelas&isi=XI-Progres&urut=masuk&arah=desc'))
    .match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(filteredTaskGroup);
  assert.match(filteredTaskGroup, /Tugas tiga kelas, 2 masuk/);
  for (const task of classTasks) {
    assert.ok(groupedTasks.includes(`/admin/pengumpulan?tugas=${task.id}&amp;kelas=${task.class_name}`));
    assert.ok(groupedTasks.includes(`href="/admin/tugas/${task.id}"`));
    assert.ok(groupedTasks.includes(`data-delete-action="/admin/tugas/${task.id}/hapus"`));
  }
  assert.match(await otherStudent.page('/siswa'), /Tugas tiga kelas/);
  const groupEditPath = `/admin/tugas/${classTasks[0].id}?grup=1`;
  assert.ok(groupedTasks.includes(`href="${groupEditPath}"`));
  const groupEditor = await admin.page(groupEditPath);
  const revision = groupEditor.match(/name="edit_version" value="([a-f0-9]{64})"/)?.[1];
  assert.ok(revision);
  for (const { class_name } of classTasks) assert.match(groupEditor, new RegExp(`name="class_name" value="${class_name}" checked`));
  const editTaskData = (title, classes, version = '') => {
    const params = new URLSearchParams({ title, description: 'Instruksi baru', published: 'on', class_checklist: '1', edit_version: version });
    classes.forEach(className => params.append('class_name', className));
    return params;
  };
  assert.equal(await admin.post(groupEditPath, editTaskData('Tugas tiga kelas', ['XI-C', 'XI-Progres'], revision)), groupEditPath);
  assert.match(await admin.page(groupEditPath), /Tetap pilih kelas XI-B karena sudah memiliki jawaban/);
  assert.equal(await admin.post(groupEditPath, editTaskData('Tugas tiga kelas diubah', ['XI-B', 'XI-Pembanding', 'XI-Progres'], revision)),
    '/admin/tugas');
  const editedGroup = await rows(db, "SELECT id, class_name FROM assignments WHERE title = 'Tugas tiga kelas diubah' ORDER BY class_name");
  assert.deepEqual(editedGroup.map(item => item.class_name), ['XI-B', 'XI-Pembanding', 'XI-Progres']);
  assert.equal(editedGroup[0].id, classTasks[0].id);
  assert.equal(editedGroup[2].id, classTasks[2].id);
  assert.equal((await rows(db, 'SELECT id FROM assignments WHERE id = ?', [classTasks[1].id])).length, 0);
  assert.equal(await admin.post(groupEditPath, editTaskData('Ubah dari tab lama', ['XI-B', 'XI-Progres'], revision)), groupEditPath);
  assert.match(await admin.page(groupEditPath), /Tugas sudah berubah/);

  const split = await rows(db, "INSERT INTO assignments (title, description, published) VALUES ('Proyek global', 'Isi asli', 1)");
  const splitPath = '/admin/tugas/' + split.insertId;
  const splitAnswer = await rows(db, "INSERT INTO submissions (assignment_id, student_id, note, submitted_at) VALUES (?, ?, 'Jawaban asli', UTC_TIMESTAMP())",
    [split.insertId, progressStudents[0]]);
  const splitComponent = await rows(db, "INSERT INTO grade_components (name, class_name, weight, assignment_id) VALUES ('Nilai proyek', 'XI-Progres', 1, ?)",
    [split.insertId]);
  const globalEditor = await admin.page(splitPath);
  assert.match(globalEditor, /name="class_name" value="" checked/);
  const globalVersion = globalEditor.match(/name="edit_version" value="([a-f0-9]{64})"/)?.[1];
  assert.ok(globalVersion);
  assert.equal(await admin.post(splitPath, editTaskData('Proyek global', ['XI-B'], globalVersion)), splitPath);
  assert.match(await admin.page(splitPath), /Tetap pilih kelas XI-Progres/);
  assert.equal(await admin.post(splitPath, editTaskData('Proyek kelas terpilih', ['XI-B', 'XI-Progres'], globalVersion)), '/admin/tugas');
  const splitTasks = await rows(db, "SELECT id, class_name FROM assignments WHERE title = 'Proyek kelas terpilih' ORDER BY class_name");
  assert.deepEqual(splitTasks.map(item => item.class_name), ['XI-B', 'XI-Progres']);
  assert.equal(splitTasks[0].id, split.insertId);
  assert.equal((await rows(db, 'SELECT assignment_id FROM submissions WHERE id = ?', [splitAnswer.insertId]))[0].assignment_id, splitTasks[1].id);
  assert.equal((await rows(db, 'SELECT assignment_id FROM grade_components WHERE id = ?', [splitComponent.insertId]))[0].assignment_id, splitTasks[1].id);
  assert.doesNotMatch(await admin.page('/admin/tugas?kelas=XI-Pembanding&q=Proyek+kelas+terpilih'), /<strong>Proyek kelas terpilih<\/strong>/);

  batchTask.set('title', 'Tugas batch invalid');
  batchTask.append('class_name', 'Kelas invalid');
  assert.equal(await admin.post('/admin/tugas', batchTask), '/admin/tugas?tambah=1');
  assert.equal((await rows(db, "SELECT id FROM assignments WHERE title = 'Tugas batch invalid'")).length, 0);

  await rows(db, `INSERT INTO assignments (title, description, class_name) VALUES
    ('Tugas lama per kelas', 'Isi sama', 'XI-B'), ('Tugas lama per kelas', 'Isi sama', 'XI-C'),
    ('Tugas lama per kelas', 'Instruksi berbeda', 'XI-Progres')`);
  const legacyTaskTable = (await admin.page('/admin/tugas?kelas=&q=Tugas+lama+per+kelas')).match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(legacyTaskTable);
  assert.equal([...legacyTaskTable.matchAll(/<strong>Tugas lama per kelas<\/strong>/g)].length, 2);
  assert.match(legacyTaskTable, /<td class="assignment-classes">[\s\S]*?>XI-B<\/span>\s*<\/li>[\s\S]*?>XI-C<\/span>/);

  const [{ total: currentClassCount }] = await rows(db, 'SELECT COUNT(DISTINCT class_name) AS total FROM students');
  await admin.post('/admin/tugas', {
    title: 'Tugas untuk kelas saat ini', description: 'Uji pilihan semua kelas', published: 'on', class_checklist: '1', class_name: ''
  });
  const snapshot = await rows(db, "SELECT class_name FROM assignments WHERE title = 'Tugas untuk kelas saat ini'");
  assert.equal(snapshot.length, Number(currentClassCount));
  assert.ok(snapshot.every(item => item.class_name));
  const added = await rows(db, "INSERT INTO students (nisn, name, class_name) VALUES ('0000080333', 'Siswa Kelas Baru', 'X-Baru')");
  const newClass = client(base);
  await newClass.page('/');
  await newClass.post('/masuk', { nisn: '0000080333', password: '0000080333' });
  assert.doesNotMatch(await newClass.page('/siswa'), /Tugas untuk kelas saat ini/);

  const globalTask = await rows(db, "INSERT INTO assignments (title, description) VALUES ('Tugas global historis', 'Uji penghapusan')");
  const globalDelete = `/admin/tugas/${globalTask.insertId}/hapus`;
  await rows(db, "INSERT INTO submissions (assignment_id, student_id, note, submitted_at) VALUES (?, ?, 'Uji', UTC_TIMESTAMP())",
    [globalTask.insertId, added.insertId]);
  const globalFiltered = await admin.page('/admin/tugas?kelas=X-Baru&q=Tugas+global+historis');
  assert.match(globalFiltered, /Semua kelas, termasuk kelas baru/);
  assert.match(globalFiltered, /Buka filter Semua kelas untuk menghapus tugas ini/);
  assert.doesNotMatch(globalFiltered, new RegExp(`data-delete-action="${globalDelete}`));
  await admin.post(globalDelete + '?cakupan=semua', {});
  assert.match(await admin.page('/admin/tugas?kelas=X-Baru'), /Buka filter Semua kelas untuk menghapusnya/);
  assert.equal((await rows(db, 'SELECT id FROM submissions WHERE assignment_id = ?', [globalTask.insertId])).length, 1);
  const globalAll = await admin.page('/admin/tugas?kelas=&q=Tugas+global+historis');
  assert.ok(globalAll.includes(`data-delete-action="${globalDelete}?cakupan=semua"`));
  await admin.post(globalDelete + '?cakupan=semua', {});
  assert.equal((await rows(db, 'SELECT id FROM assignments WHERE id = ?', [globalTask.insertId])).length, 0);

  assert.equal((await otherStudent.request('/admin/sampah')).status, 303);
  const trashStudent = (await rows(db, "INSERT INTO students (nisn, name, class_name) VALUES ('0000080377','Siswa Sampah','X-Baru')")).insertId;
  const trashTask = (await rows(db, `INSERT INTO assignments (title, description, class_name, due_at, published)
    VALUES ('Tugas Sampah', 'Simpan instruksi', 'X-Baru', '2026-12-20 08:30:00', 1)`)).insertId;
  const trashComponent = (await rows(db, `INSERT INTO grade_components (name, class_name, weight, assignment_id)
    VALUES ('Komponen Sampah', 'X-Baru', 1, ?)`, [trashTask])).insertId;
  const trashSubmission = (await rows(db, `INSERT INTO submissions (assignment_id, student_id, note, drive_id, image_type, submitted_at)
    VALUES (?, ?, 'Catatan asli', 'trash-photo', 'image/png', '2026-12-12 09:15:00')`, [trashTask, trashStudent])).insertId;
  const trashImage = (await rows(db, `INSERT INTO submission_images (submission_id, drive_id, image_type, sort_order)
    VALUES (?, 'trash-photo', 'image/png', 0)`, [trashSubmission])).insertId;
  files.set('trash-photo', png);
  await rows(db, "INSERT INTO scores (student_id, component_id, score, note) VALUES (?, ?, 87.50, 'Nilai asli')", [trashStudent, trashComponent]);
  const trashId = async (kind, label) => {
    const [entry] = await rows(db, 'SELECT id FROM trash_items WHERE kind = ? AND label = ? ORDER BY id DESC LIMIT 1', [kind, label]);
    assert.ok(entry, kind + ' harus ada di Sampah');
    return entry.id;
  };
  const restore = async (kind, label) => {
    const id = await trashId(kind, label);
    assert.equal(await admin.post(`/admin/sampah/${id}/pulihkan`, {}), '/admin/sampah');
    assert.equal((await rows(db, 'SELECT id FROM trash_items WHERE id = ?', [id])).length, 0);
  };

  await admin.post(`/admin/nilai/${trashStudent}/${trashComponent}/hapus`, {});
  await restore('score', 'Siswa Sampah');
  assert.equal(Number((await rows(db, 'SELECT score FROM scores WHERE student_id = ? AND component_id = ?', [trashStudent, trashComponent]))[0].score), 87.5);
  await admin.post(`/admin/nilai/komponen/${trashComponent}/hapus`, {});
  await restore('component', 'Komponen Sampah');
  assert.equal((await rows(db, 'SELECT note FROM scores WHERE student_id = ? AND component_id = ?', [trashStudent, trashComponent]))[0].note, 'Nilai asli');

  await admin.post(`/admin/siswa/${trashStudent}/hapus`, {});
  await admin.post(`/admin/tugas/${trashTask}/hapus`, {});
  const archivedStudent = await trashId('student', 'Siswa Sampah');
  assert.match(await admin.page('/admin/sampah?jenis=student&q=Siswa+Sampah'), new RegExp(`action="/admin/sampah/${archivedStudent}/pulihkan"`));
  await admin.post(`/admin/sampah/${archivedStudent}/pulihkan`, {});
  assert.match(await admin.page('/admin/sampah'), /Pulihkan dulu data terkait/);
  assert.equal((await rows(db, 'SELECT id FROM students WHERE id = ?', [trashStudent])).length, 0);
  assert.equal((await rows(db, 'SELECT id FROM trash_items WHERE id = ?', [archivedStudent])).length, 1);
  await restore('assignment', 'Tugas Sampah');
  await restore('student', 'Siswa Sampah');
  assert.equal((await rows(db, 'SELECT assignment_id FROM grade_components WHERE id = ?', [trashComponent]))[0].assignment_id, trashTask);
  assert.equal((await rows(db, 'SELECT note FROM scores WHERE student_id = ?', [trashStudent]))[0].note, 'Nilai asli');
  assert.deepEqual(Buffer.from(await (await admin.request(`/admin/pengumpulan/${trashSubmission}/gambar/${trashImage}`)).arrayBuffer()), png);

  await admin.post(`/admin/tugas/${trashTask}/hapus`, {});
  assert.equal((await rows(db, 'SELECT id FROM submissions WHERE id = ?', [trashSubmission])).length, 0);
  assert.equal(files.has('trash-photo'), true);
  await restore('assignment', 'Tugas Sampah');
  assert.equal((await rows(db, 'SELECT note FROM submissions WHERE id = ?', [trashSubmission]))[0].note, 'Catatan asli');
  assert.equal((await rows(db, 'SELECT assignment_id FROM grade_components WHERE id = ?', [trashComponent]))[0].assignment_id, trashTask);

  await admin.post(`/admin/pengumpulan/${trashSubmission}/hapus`, {});
  const originalAnswer = await trashId('submission', 'Siswa Sampah');
  const replacement = (await rows(db, "INSERT INTO submissions (assignment_id, student_id, note, submitted_at) VALUES (?, ?, 'Jawaban baru', UTC_TIMESTAMP())",
    [trashTask, trashStudent])).insertId;
  await admin.post(`/admin/sampah/${originalAnswer}/pulihkan`, {});
  assert.match(await admin.page('/admin/sampah'), /Data aktif yang sama sudah ada/);
  assert.equal((await rows(db, 'SELECT note FROM submissions WHERE id = ?', [replacement]))[0].note, 'Jawaban baru');
  assert.equal((await rows(db, 'SELECT id FROM trash_items WHERE id = ?', [originalAnswer])).length, 1);
  assert.equal((await rows(db, 'SELECT id FROM submission_images WHERE id = ?', [trashImage])).length, 0);
  assert.equal(files.has('trash-photo'), true);

  const numericGrades = (await admin.page('/admin/nilai?kelas=XI-B&urut=nilai&arah=desc&kolom=nilai&isi=%3E%3D90'))
    .match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(numericGrades);
  assert.match(numericGrades, /0012345679/);
  const personalGrade = await otherStudent.page('/siswa?urut=nilai&arah=desc&kolom=nilai&isi=%3E90');
  const personalGradeTable = personalGrade.match(/<table class="student-grade-table"[\s\S]*?<\/table>/)?.[0];
  assert.ok(personalGradeTable);
  assert.match(personalGradeTable, /Praktik[\s\S]*UH 1/);
  assert.match(personalGrade, /class="grade-breakdown" open/);
  const zeroResult = await otherStudent.page('/siswa?kolom=nilai&isi=%3E100');
  assert.match(zeroResult, /Tidak ada nilai yang cocok dengan filter/);
  assert.match(zeroResult, /<div class="table-compact-controls">\s*<button[^>]+data-open-table-options/);
  assert.match(zeroResult, /<small> \/ 100<\/small>/);

  for (const path of ['/admin', '/admin/siswa', '/admin/tugas', '/admin/pengumpulan', '/admin/nilai',
    '/admin/nilai/2', '/admin/nilai/komponen', '/admin/sampah']) {
    assert.match(await admin.page(path), /Urutkan dan filter kolom/);
  }

  const gradeClasses = ['X-13', 'XI-12', 'Kelas xi.13', 'XII-9'];
  await rows(db, `INSERT INTO students (nisn, name, class_name) VALUES
    ('0000080401', 'Rombel Uji X', ?), ('0000080402', 'Rombel Uji XI A', ?),
    ('0000080403', 'Rombel Uji XI B', ?), ('0000080404', 'Rombel Uji XII', ?)`, gradeClasses);
  const globalRombelTask = (await rows(db, `INSERT INTO assignments (title, description, published)
    VALUES ('Rombel Uji Umum', 'Instruksi', 1)`)).insertId;
  await rows(db, `INSERT INTO assignments (title, description, class_name, published) VALUES
    ('Rombel Uji XI Saja', 'Instruksi', ?, 1), ('Rombel Uji XII Saja', 'Instruksi', ?, 1)`, [gradeClasses[1], gradeClasses[3]]);
  await rows(db, `INSERT INTO submissions (assignment_id, student_id, note, submitted_at)
    SELECT ?, id, 'Jawaban uji rombel', UTC_TIMESTAMP() FROM students WHERE nisn IN ('0000080402', '0000080404')`, [globalRombelTask]);
  await rows(db, `INSERT INTO grade_components (name, class_name, weight) VALUES
    ('Rombel Uji Komponen XI', ?, 3), ('Rombel Uji Komponen XII', ?, 90)`, [gradeClasses[1], gradeClasses[3]]);

  for (const path of ['/admin/siswa', '/admin/tugas', '/admin/pengumpulan', '/admin/nilai', '/admin/nilai/komponen']) {
    const page = await admin.page(path + '?kelas=rombel-XI');
    assert.match(page, /value="rombel-X"\s*>Semua Rombel X<\/option>/);
    assert.match(page, /value="rombel-XI" selected>Semua Rombel XI<\/option>/);
    assert.match(page, /value="rombel-XII"\s*>Semua Rombel XII<\/option>/);
  }
  for (const path of ['/admin/siswa', '/admin/nilai']) {
    const page = await admin.page(path + '?kelas=rombel-XI&q=Rombel+Uji&urut=nama');
    const table = page.match(/<table>[\s\S]*?<\/table>/)?.[0];
    assert.ok(table);
    assert.match(table, /Rombel Uji XI A[\s\S]*Rombel Uji XI B/);
    assert.doesNotMatch(table, /000008040[14]/);
    assert.match(table, /href="[^\"]*kelas=rombel-XI&amp;/);
  }
  assert.match(await admin.page('/admin/siswa?kelas=rombel-X&q=Rombel+Uji'), /0000080401/);
  assert.match(await admin.page('/admin/siswa?kelas=rombel-XII&q=Rombel+Uji'), /0000080404/);
  const tasksByGrade = await admin.page('/admin/tugas?kelas=rombel-XI&q=Rombel+Uji');
  assert.match(tasksByGrade, /Rombel Uji Umum, 1 masuk/);
  assert.match(tasksByGrade, /<strong>Rombel Uji XI Saja<\/strong>/);
  assert.doesNotMatch(tasksByGrade, /<strong>Rombel Uji XII Saja<\/strong>/);
  const componentsByGrade = (await admin.page('/admin/nilai/komponen?kelas=rombel-XI&q=Rombel+Uji'))
    .match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(componentsByGrade);
  assert.match(componentsByGrade, /Rombel Uji Komponen XI</);
  assert.doesNotMatch(componentsByGrade, /Rombel Uji Komponen XII</);
  const submittedByGrade = `/admin/pengumpulan?kelas=rombel-XI&tugas=${globalRombelTask}`;
  const rombelProgress = await admin.page(submittedByGrade);
  assert.match(rombelProgress, /Semua Rombel XI · Rombel Uji Umum/);
  assert.match(rombelProgress, /aria-label="Pengumpulan XI-12"/);
  assert.doesNotMatch(rombelProgress, /aria-label="Pengumpulan XII-9"/);
  const rombelCopy = await admin.request(submittedByGrade + '&status=belum&format=wa', undefined, 'text/plain', true);
  const rombelCopyText = await rombelCopy.text();
  assert.match(rombelCopyText, /Rombel Uji XI B/);
  assert.doesNotMatch(rombelCopyText, /Kelas XII-9|Kelas X-13|Rombel Uji XI A/);
  const gradeScopedTemplate = await admin.request('/admin/nilai/template.xlsx');
  assert.equal(gradeScopedTemplate.status, 200);
  const gradeScopedRows = await readSheet(Buffer.from(await gradeScopedTemplate.arrayBuffer()), 'Nilai Siswa');
  assert.deepEqual(gradeScopedRows.map(row => row[0]).filter(nisn => /^000008040/.test(nisn)).sort(), ['0000080402', '0000080403']);

  await rows(db, `INSERT INTO students (nisn, name, class_name) VALUES
    ('0000080405', 'Siswa XII-9 Belum', 'XII-9'), ('0000080406', 'Siswa XII-10 Belum', 'XII-10')`);
  await rows(db, `INSERT INTO assignments (title, description, class_name, published) VALUES
    ('Projek Pengumpulan Ganda', 'Instruksi sama', 'XII-9', 1),
    ('Projek Pengumpulan Ganda', 'Instruksi sama', 'XII-9', 1),
    ('Projek Pengumpulan Ganda', 'Instruksi sama', 'XII-10', 1),
    ('Projek Pengumpulan Ganda', 'Instruksi berbeda', 'XII-10', 1)`);
  const duplicates = await rows(db, `SELECT id FROM assignments WHERE title = 'Projek Pengumpulan Ganda'
    AND class_name = 'XII-9' ORDER BY id`);
  const [sibling] = await rows(db, `SELECT id FROM assignments WHERE title = 'Projek Pengumpulan Ganda'
    AND class_name = 'XII-10' AND description = 'Instruksi sama'`);
  await rows(db, `INSERT INTO submissions (assignment_id, student_id, note, submitted_at)
    SELECT ?, id, 'Jawaban di entri awal', UTC_TIMESTAMP() FROM students WHERE nisn = '0000080404'
    UNION ALL SELECT ?, id, 'Jawaban di kelas lama', UTC_TIMESTAMP() FROM students WHERE nisn = '0000080404'`,
  [duplicates[0].id, sibling.id]);
  const duplicatePath = '/admin/pengumpulan?kelas=XII-9&tugas=' + duplicates[0].id;
  const duplicatePage = await admin.page(duplicatePath);
  const taskFilter = duplicatePage.match(/<select name="tugas"[^>]*>[\s\S]*?<\/select>/)?.[0];
  assert.ok(taskFilter);
  assert.equal((taskFilter.match(/Projek Pengumpulan Ganda/g) ?? []).length, 1);
  assert.match(taskFilter, new RegExp(`<option value="${duplicates[1].id}" selected>Projek Pengumpulan Ganda`));
  assert.match(duplicatePage, /<progress class="submission-progress-bar" max="2" value="1"/);
  assert.match(duplicatePage, /Jawaban di entri awal/);
  assert.match(duplicatePage, /Jawaban di kelas lama/);
  const gradeDuplicatePage = await admin.page(`/admin/pengumpulan?kelas=rombel-XII&tugas=${duplicates[0].id}`);
  assert.match(gradeDuplicatePage, /<progress class="submission-progress-bar" max="3" value="1"/);
  const gradeTaskFilter = gradeDuplicatePage.match(/<select name="tugas"[^>]*>[\s\S]*?<\/select>/)?.[0];
  assert.equal((gradeTaskFilter?.match(/Projek Pengumpulan Ganda/g) ?? []).length, 2);
  const duplicateMissing = await admin.page(duplicatePath + '&status=belum');
  assert.equal((duplicateMissing.match(/<strong>Siswa XII-9 Belum<\/strong>/g) ?? []).length, 1);
  assert.doesNotMatch(duplicateMissing, /0000080404/);
  const duplicateCopy = await admin.request(duplicatePath + '&status=belum&format=wa', undefined, 'text/plain', true);
  assert.match(await duplicateCopy.text(), /\n1\. Siswa XII-9 Belum$/);

  const menu = duplicatePage.match(/<nav aria-label="Menu admin">[\s\S]*?<\/nav>/)?.[0];
  assert.ok(menu);
  assert.match(menu, /<details class="nav-group" open>[\s\S]*?<span>Tugas<\/span>[\s\S]*?href="\/admin\/tugas"[\s\S]*?href="\/admin\/pengumpulan" aria-current="page"[\s\S]*?<\/details>[\s\S]*?href="\/admin\/jurnal"/);
  for (const [path, active] of [['/admin/nilai', '/admin/nilai'], ['/admin/nilai/2', '/admin/nilai'],
    ['/admin/nilai/komponen', '/admin/nilai/komponen']]) {
    const page = await admin.page(path);
    const group = [...page.matchAll(/<details class="nav-group" open>[\s\S]*?<\/details>/g)]
      .find(([item]) => item.includes('<span>Nilai</span>'))?.[0];
    assert.ok(group);
    assert.deepEqual([...group.matchAll(/href="([^"]+)"/g)].map(([, url]) => url), ['/admin/nilai', '/admin/nilai/komponen']);
    assert.deepEqual([...group.matchAll(/href="([^"]+)" aria-current="page"/g)].map(([, url]) => url), [active]);
  }
  assert.equal((await student.request('/admin/jurnal')).status, 303);
  assert.equal((await student.request('/admin/jurnal/daftar-siswa?kelas=XII-9')).status, 303);
  await rows(db, `INSERT INTO students (nisn, name, class_name, active) VALUES
    ('0000080407', 'Siswa XII-9 Izin', 'XII-9', 1), ('0000080408', 'Siswa XII-9 Alpa', 'XII-9', 1),
    ('0000080409', 'Siswa XII-9 Hadir', 'XII-9', 1), ('0000080410', 'Siswa XII-9 Nonaktif', 'XII-9', 0)`);
  const [sick, secondSick, permitted, absent, present] = await rows(db, `SELECT id, name FROM students
    WHERE nisn BETWEEN '0000080404' AND '0000080409' AND class_name = 'XII-9' ORDER BY nisn`);
  const journalForm = await admin.page('/admin/jurnal?kelas=XII-9&tambah=1');
  assert.match(journalForm, /<select name="class_name" required>[\s\S]*?<option value="XII-9" selected>/);
  const rosterVersion = html => html.match(/name="attendance_version" value="([a-f0-9]{64})"/)?.[1];
  const version = rosterVersion(journalForm);
  assert.ok(version);
  const otherRoster = await admin.page('/admin/jurnal/daftar-siswa?kelas=XII-10');
  assert.match(otherRoster, /Siswa XII-10 Belum/);
  assert.doesNotMatch(otherRoster, /Siswa XII-9/);
  assert.notEqual(rosterVersion(otherRoster), version);
  assert.doesNotMatch(journalForm, /Siswa XII-9 Nonaktif/);
  const journal = { lesson_date: '2026-12-13', class_name: 'XII-9', topic: 'Simulasi rangkaian',
    activities: 'Percobaan rangkaian dan diskusi', follow_up: 'Latihan lanjutan besok', attendance_version: version };
  assert.equal(await admin.post('/admin/jurnal', { ...journal, lesson_date: '2026-02-30' }), '/admin/jurnal?tambah=1');
  assert.match(await admin.page('/admin/jurnal?tambah=1'), /Tanggal pembelajaran tidak valid/);
  assert.equal(await admin.post('/admin/jurnal', { ...journal, sakit: sick.id, izin: sick.id }), '/admin/jurnal?tambah=1');
  assert.match(await admin.page('/admin/jurnal?tambah=1'), /Tandai maksimal satu status/);
  assert.equal(await admin.post('/admin/jurnal', { ...journal, attendance_version: rosterVersion(otherRoster) }), '/admin/jurnal?tambah=1');
  assert.match(await admin.page('/admin/jurnal?tambah=1'), /Muat kembali daftar siswa/);
  const journalData = new URLSearchParams(journal);
  journalData.append('sakit', sick.id);
  journalData.append('sakit', secondSick.id);
  journalData.set('izin', permitted.id);
  journalData.set('alpa', absent.id);
  assert.equal(await admin.post('/admin/jurnal', journalData), '/admin/jurnal?kelas=XII-9');
  const [savedJournal] = await rows(db, 'SELECT id, attendance FROM learning_journals WHERE topic = ?', [journal.topic]);
  assert.deepEqual(new Map(JSON.parse(savedJournal.attendance).map(item => [item.id, item.status])),
    new Map([[sick.id, 'sakit'], [secondSick.id, 'sakit'], [permitted.id, 'izin'], [absent.id, 'alpa'], [present.id, 'hadir']]));
  const journalPath = '/admin/jurnal/' + savedJournal.id;
  const journalTable = (await admin.page('/admin/jurnal?kelas=rombel-XII&q=Percobaan&urut=tanggal&arah=desc'))
    .match(/<table>[\s\S]*?<\/table>/)?.[0];
  assert.ok(journalTable);
  assert.match(journalTable, /aria-sort="descending"/);
  assert.match(journalTable, /Simulasi rangkaian[\s\S]*?13 Desember 2026/);
  assert.doesNotMatch(await admin.page('/admin/jurnal?kelas=rombel-XI'), /Simulasi rangkaian/);
  const journalDetail = await admin.page(journalPath);
  assert.match(journalDetail, /Percobaan rangkaian dan diskusi[\s\S]*?Latihan lanjutan besok/);
  assert.match(journalDetail, /data-attendance-count="hadir">1</);
  assert.match(journalDetail, /data-attendance-count="sakit">2</);
  await rows(db, "UPDATE students SET class_name = 'XII-10' WHERE id = ?", [secondSick.id]);
  const editor = await admin.page(journalPath + '?ubah=1');
  assert.match(editor, /name="topic" value="Simulasi rangkaian"/);
  assert.match(editor, new RegExp(`name="sakit" value="${secondSick.id}"[^>]+checked`));
  assert.equal(await admin.post(journalPath, { ...journal, topic: 'Revisi simulasi rangkaian', attendance_version: rosterVersion(editor),
    sakit: secondSick.id, izin: permitted.id, alpa: absent.id }), '/admin/jurnal?kelas=XII-9');
  assert.match(await admin.page(journalPath), /Revisi simulasi rangkaian/);
  assert.equal(await admin.post(journalPath + '/hapus', {}), '/admin/jurnal');
  assert.equal((await admin.request(journalPath)).status, 404);
  const [archivedJournal] = await rows(db, "SELECT id FROM trash_items WHERE kind = 'journal'");
  assert.match(await admin.page('/admin/sampah?jenis=journal'), /Revisi simulasi rangkaian/);
  assert.equal(await admin.post(`/admin/sampah/${archivedJournal.id}/pulihkan`, {}), '/admin/sampah');
  const restoredJournal = await admin.page(journalPath);
  assert.match(restoredJournal, /13 Desember 2026[\s\S]*?Percobaan rangkaian dan diskusi/);
  assert.match(restoredJournal, /data-attendance-count="hadir">2</);
  assert.match(restoredJournal, /<h4>Sakit<\/h4>[\s\S]*?Siswa XII-9 Belum/);

  // Logged-in users stay on portal across refreshes and redirects from / until explicit logout
  assert.equal((await otherStudent.request('/')).headers.get('location'), '/siswa');
  assert.equal((await otherStudent.request('/siswa')).status, 200);
  assert.equal((await admin.request('/')).headers.get('location'), '/admin');
  assert.equal((await admin.request('/admin/siswa')).status, 200);

  await otherStudent.post('/keluar', {});
  assert.equal((await otherStudent.request('/siswa')).status, 303);

  await student.post('/keluar', {});
  assert.equal((await student.request('/siswa')).status, 303);
  await admin.post('/keluar', {});
  assert.equal((await admin.request('/admin')).status, 303);
});
