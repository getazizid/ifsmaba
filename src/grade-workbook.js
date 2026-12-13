import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';
import yauzl from 'yauzl';
import multer from 'multer';
import { rows, transaction } from './db.js';
import { mark, nisnValue, textValue, UserError } from './domain.js';
import { classCondition } from './class-scope.js';

const maxRows = 2000;
const maxUpload = 2 * 1024 * 1024;
const maxXml = 16 * 1024 * 1024;
const headers = ['NISN', 'Nama', 'Kelas', 'Nilai', 'Catatan'];

export const uploadGradeWorkbook = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUpload + 1, files: 1, fields: maxRows + 3, fieldSize: 256, parts: maxRows + 5 }
}).single('workbook');

export function gradeTemplate(students = [], meta = {}) {
  const title = { fontWeight: 'bold', backgroundColor: '#1759C3', color: '#FFFFFF' };
  const dataRows = students.map(item => [
    { value: item.nisn, type: String, format: '@' },
    { value: item.name, type: String },
    { value: item.class_name, type: String },
    item.score == null
      ? { value: '', type: String }
      : { value: Number(item.score), type: Number },
    { value: item.note || '', type: String }
  ]);
  const blankCount = students.length ? Math.max(0, Math.min(50, maxRows - students.length)) : 200;
  for (let i = 0; i < blankCount; i++) {
    dataRows.push([{ value: '', type: String, format: '@' }]);
  }

  const guide = [
    [{ value: 'Impor Nilai Siswa', ...title }],
    ['Isi kolom Nilai (0–100, maksimal dua desimal) pada lembar Nilai Siswa, mulai dari baris kedua.'],
    ['Kolom Catatan opsional (maksimal 500 karakter), misalnya catatan indikasi mencontek atau masukan perbaikan.'],
    ['Baris dengan kolom Nilai kosong akan dilewati (tidak mengubah nilai yang sudah ada).'],
    ['NISN harus 10 digit dan berformat Teks, misalnya 0012345678.'],
    ['Jika nilai untuk komponen yang dipilih sudah ada, nilai lama akan diperbarui.'],
    ['Batas 2.000 baris data per berkas. Simpan dalam format .xlsx.']
  ];
  if (meta.componentName) {
    guide.splice(1, 0, [`Komponen terpilih: ${meta.componentName} (${meta.className || 'Semua kelas'}).`]);
  }

  return writeExcelFile([
    {
      sheet: 'Nilai Siswa',
      stickyRowsCount: 1,
      columns: [18, 36, 20, 16, 36].map(width => ({ width })),
      data: [
        headers.map(value => ({ value, ...title })),
        ...dataRows
      ]
    },
    {
      sheet: 'Panduan',
      columns: [{ width: 92 }],
      data: guide
    }
  ]).toBuffer();
}

async function validateArchive(buffer) {
  const archive = await yauzl.fromBufferPromise(buffer);
  const paths = new Set();
  let expanded = 0;
  try {
    for await (const entry of archive.eachEntry()) {
      expanded += entry.uncompressedSize;
      if (expanded > maxXml || paths.size >= 100 || paths.has(entry.fileName)) {
        throw new UserError('Isi berkas Excel terlalu besar atau tidak valid.');
      }
      paths.add(entry.fileName);
      if (entry.fileName.endsWith('/')) continue;

      const local = await archive.readLocalFileHeaderPromise(entry);
      if (local.uncompressedSize > maxXml || local.fileName.toString() !== entry.fileName) {
        throw new UserError('Struktur berkas Excel tidak valid.');
      }
      const stream = await archive.openReadStreamPromise(entry);
      const chunks = [];
      const worksheet = /^xl\/worksheets\/[^/]+\.xml$/i.test(entry.fileName);
      for await (const chunk of stream) {
        if (worksheet) chunks.push(chunk);
      }
      if (worksheet) {
        const xml = Buffer.concat(chunks).toString('utf8');
        for (const [, column, row] of xml.matchAll(/<(?:\w+:)?(?:row|c)\b[^>]*?\sr\s*=\s*["']([A-Z]*)(\d+)["']/gi)) {
          if (column.length > 1 || Number(row) > maxRows + 1) {
            throw new UserError('Gunakan kolom pada templat dan maksimal 2.000 baris data nilai.');
          }
        }
      }
    }
  } finally {
    archive.close();
  }
}

export async function readGradeWorkbook(file) {
  if (!file || !/\.xlsx$/i.test(file.originalname) || !file.size || file.size > maxUpload) {
    throw new UserError('Pilih berkas Excel .xlsx berukuran maksimal 2 MB.');
  }
  let data;
  try {
    await validateArchive(file.buffer);
    data = await readSheet(file.buffer);
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError('Berkas Excel tidak bisa dibaca. Gunakan templat impor nilai yang disediakan.');
  }
  const [heading, ...body] = data;
  const names = (heading || []).map(value => String(value ?? '').trim().toLowerCase());
  const nisnCol = names.indexOf('nisn');
  const scoreCol = names.indexOf('nilai');
  const noteCol = names.indexOf('catatan');
  if (nisnCol === -1 || scoreCol === -1 || new Set(names.filter(Boolean)).size !== names.filter(Boolean).length) {
    throw new UserError('Baris pertama wajib memiliki kolom NISN dan Nilai. Gunakan templat impor nilai.');
  }
  if (body.length > maxRows) throw new UserError('Maksimal 2.000 baris data per berkas.');

  const entries = [];
  const seen = new Set();
  for (const [index, row] of body.entries()) {
    if (row.every(value => value == null || (typeof value === 'string' && !value.trim()))) continue;
    const rawScore = row[scoreCol];
    if (rawScore == null || (typeof rawScore === 'string' && !rawScore.trim())) continue;
    try {
      const rawNisn = row[nisnCol];
      const identifier = nisnValue(typeof rawNisn === 'number' ? String(rawNisn) : rawNisn);
      if (seen.has(identifier)) throw new UserError('NISN tercantum lebih dari sekali.');
      const scoreText = typeof rawScore === 'number' ? String(rawScore) : String(rawScore);
      const score = mark(scoreText, 'Nilai');
      const note = noteCol === -1
        ? null
        : textValue(row[noteCol] == null ? '' : String(row[noteCol]), 500, 'Catatan nilai', false);
      entries.push({ rowNumber: index + 2, nisn: identifier, score, note });
      seen.add(identifier);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      throw new UserError(`Baris ${index + 2}: ${error.message}`);
    }
  }
  if (!entries.length) throw new UserError('Belum ada nilai yang diisi pada lembar pertama.');
  return entries;
}

async function gradeTargets(db, componentId, selectedClasses) {
  if (!componentId) throw new UserError('Pilih komponen nilai.');
  const [component] = await rows(db, 'SELECT id, name, class_name FROM grade_components WHERE id = ?', [componentId]);
  if (!component) throw new UserError('Komponen nilai tidak ditemukan.');

  const targets = component.class_name && selectedClasses !== undefined
    ? await rows(db, "SELECT id, class_name FROM grade_components WHERE class_name <> '' AND BINARY name = BINARY ?", [component.name])
    : [component];
  const byClass = new Map(targets.map(item => [item.class_name, item.id]));
  const scope = selectedClasses?.length ? selectedClasses : component.class_name ? [...byClass.keys()] : [];
  if (!component.class_name && scope.length) {
    const classes = new Set((await rows(db, 'SELECT DISTINCT class_name FROM students')).map(item => item.class_name));
    const unknown = scope.find(className => !classes.has(className));
    if (unknown) throw new UserError(`Kelas ${unknown} tidak ditemukan di data siswa.`);
  }
  for (const className of scope) {
    if (component.class_name && !byClass.has(className)) {
      throw new UserError(`Komponen ${component.name} belum tersedia untuk kelas ${className}.`);
    }
  }
  return { component, byClass, scope };
}

export async function gradeTemplateFor(db, componentId, selectedClasses, sessionScope = null) {
  const targets = componentId ? await gradeTargets(db, componentId, selectedClasses) : null;
  const explicitScope = targets?.scope ?? selectedClasses;
  const scope = selectedClasses === undefined && !targets?.component.class_name
    ? sessionScope
    : explicitScope?.length ? explicitScope : null;
  const ids = targets ? [...targets.byClass.values()] : [null];
  const scopeFilter = classCondition('st.class_name', scope);
  const students = await rows(db, `SELECT st.nisn, st.name, st.class_name, sc.score, sc.note
    FROM students st
    LEFT JOIN grade_components c
      ON c.id IN (${ids.map(() => '?').join(', ')}) AND (c.class_name = '' OR c.class_name = st.class_name)
    LEFT JOIN scores sc ON sc.student_id = st.id AND sc.component_id = c.id
    WHERE st.active = 1 AND ${scopeFilter.sql}
    ORDER BY st.class_name, st.name, st.id LIMIT ${maxRows + 1}`, [...ids, ...scopeFilter.params]);
  if (students.length > maxRows) throw new UserError('Templat maksimal 2.000 siswa. Pilih lebih sedikit kelas.');
  return gradeTemplate(students, {
    componentName: targets?.component.name,
    className: scope?.length > 1 ? `${scope.length} kelas` : scope?.[0]
  });
}

export async function importGrades(db, componentId, entries, selectedClasses) {
  let componentName = '';
  await transaction(db, async conn => {
    await rows(conn, 'SELECT id FROM grade_config WHERE id = 1 FOR UPDATE');
    const { component, byClass, scope } = await gradeTargets(conn, componentId, selectedClasses);
    componentName = component.name;
    const allowed = new Set(scope);

    const nisns = entries.map(item => item.nisn);
    const placeholders = nisns.map(() => '?').join(', ');
    const found = await rows(conn, `SELECT id, nisn, class_name FROM students WHERE nisn IN (${placeholders})`, nisns);
    const byNisn = new Map(found.map(item => [item.nisn, item]));

    const updates = [];
    for (const entry of entries) {
      const student = byNisn.get(entry.nisn);
      if (!student) {
        throw new UserError(`Baris ${entry.rowNumber}: NISN ${entry.nisn} tidak ditemukan di data siswa.`);
      }
      if (allowed.size && !allowed.has(student.class_name)) {
        const expected = allowed.size === 1 ? scope[0] : 'kelas yang dipilih';
        throw new UserError(
          `Baris ${entry.rowNumber}: NISN ${entry.nisn} berada di kelas ${student.class_name}, bukan ${expected}.`
        );
      }
      updates.push({ studentId: student.id, targetId: byClass.get(student.class_name) ?? byClass.get(''),
        score: entry.score, note: entry.note });
    }

    updates.sort((a, b) => a.studentId - b.studentId);
    for (const { studentId, targetId, score, note } of updates) {
      await rows(conn, `INSERT INTO scores (student_id, component_id, score, note) VALUES (?, ?, ?, COALESCE(?, ''))
        ON DUPLICATE KEY UPDATE score = ?, note = COALESCE(?, note)`, [studentId, targetId, score, note, score, note]);
    }
  });
  return `${entries.length} nilai untuk ${componentName} berhasil diimpor.`;
}
