import { readSheet } from 'read-excel-file/node';
import writeExcelFile from 'write-excel-file/node';
import yauzl from 'yauzl';
import multer from 'multer';
import { rows, transaction } from './db.js';
import { genderValue, nisnValue, textValue, UserError } from './domain.js';

const maxRows = 2000;
const maxUpload = 2 * 1024 * 1024;
const maxXml = 16 * 1024 * 1024;
const headers = ['NISN', 'Nama', 'Kelas', 'Jenis Kelamin', 'Status'];
export const xlsxMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const uploadStudentWorkbook = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: maxUpload + 1, files: 1, fields: 1, fieldSize: 256, parts: 3 }
}).single('workbook');

let template;
export function studentTemplate() {
  const title = { fontWeight: 'bold', backgroundColor: '#1759C3', color: '#FFFFFF' };
  template ??= writeExcelFile([
    {
      sheet: 'Data Siswa',
      stickyRowsCount: 1,
      columns: [18, 36, 20, 18, 18].map(width => ({ width })),
      data: [
        headers.map(value => ({ value, ...title })),
        ...Array.from({ length: maxRows }, () => [{ value: '', type: String, format: '@' }])
      ]
    },
    {
      sheet: 'Panduan',
      columns: [{ width: 90 }],
      data: [
        [{ value: 'Impor Data Siswa', ...title }],
        ['Isi data pada lembar Data Siswa, mulai dari baris kedua.'],
        ['NISN harus 10 digit dan berformat Teks, misalnya 0012345678.'],
        ['Nama dan Kelas wajib diisi. Contoh kelas: XI IPA 1.'],
        ['Jenis Kelamin opsional. Isi L (Laki-laki) atau P (Perempuan).'],
        ['Status opsional. Isi Aktif atau Nonaktif.'],
        ['NISN yang sudah terdaftar memperbarui data siswa tersebut.'],
        ['Batas 2.000 siswa per berkas. Simpan dalam format .xlsx.']
      ]
    }
  ]).toBuffer().catch(error => {
    template = undefined;
    throw error;
  });
  return template;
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
            throw new UserError('Gunakan kolom pada templat dan maksimal 2.000 baris data siswa.');
          }
        }
      }
    }
  } finally {
    archive.close();
  }
}

export async function readStudentWorkbook(file) {
  if (!file || !/\.xlsx$/i.test(file.originalname) || !file.size || file.size > maxUpload) {
    throw new UserError('Pilih berkas Excel .xlsx berukuran maksimal 2 MB.');
  }
  let data;
  try {
    await validateArchive(file.buffer);
    data = await readSheet(file.buffer);
  } catch (error) {
    if (error instanceof UserError) throw error;
    throw new UserError('Berkas Excel tidak bisa dibaca. Gunakan templat impor yang disediakan.');
  }
  const [heading, ...body] = data;
  const names = (heading || []).map(value => String(value ?? '').trim().toLowerCase());
  const columns = headers.map(header => names.indexOf(header.toLowerCase()));
  if (columns.slice(0, 3).includes(-1) || new Set(names.filter(Boolean)).size !== names.filter(Boolean).length) {
    throw new UserError('Baris pertama wajib memiliki kolom NISN, Nama, dan Kelas. Gunakan templat impor.');
  }
  if (body.length > maxRows) throw new UserError('Maksimal 2.000 baris data siswa per berkas.');

  const students = [];
  const seen = new Set();
  for (const [index, row] of body.entries()) {
    if (row.every(value => value == null || (typeof value === 'string' && !value.trim()))) continue;
    try {
      const [nisn, name, className, genderRaw, status] = columns.map(column => (column === -1 ? null : row[column]));
      const identifier = nisnValue(typeof nisn === 'number' ? String(nisn) : nisn);
      if (seen.has(identifier)) throw new UserError('NISN tercantum lebih dari sekali.');
      const gender = genderValue(typeof genderRaw === 'string' ? genderRaw : String(genderRaw ?? ''));
      const state = String(status ?? '').trim().toLowerCase();
      if (state && state !== 'aktif' && state !== 'nonaktif') {
        throw new UserError('Status harus Aktif, Nonaktif, atau kosong.');
      }
      students.push({
        nisn: identifier,
        name: textValue(name, 120, 'Nama siswa'),
        className: textValue(className, 60, 'Kelas'),
        gender,
        active: state ? Number(state === 'aktif') : null
      });
      seen.add(identifier);
    } catch (error) {
      if (!(error instanceof UserError)) throw error;
      throw new UserError(`Baris ${index + 2}: ${error.message}`);
    }
  }
  if (!students.length) throw new UserError('Belum ada data siswa pada lembar pertama.');
  return students;
}

export async function importStudents(db, students) {
  await transaction(db, async conn => {
    for (const { nisn, name, className, gender, active } of students.toSorted((a, b) => a.nisn.localeCompare(b.nisn))) {
      await rows(conn, `INSERT INTO students (nisn, name, class_name, gender, active) VALUES (?, ?, ?, ?, COALESCE(?, 1))
        ON DUPLICATE KEY UPDATE name = ?, class_name = ?, gender = COALESCE(?, gender), active = COALESCE(?, active)`,
      [nisn, name, className, gender, active, name, className, gender, active]);
    }
  });
  return `${students.length} data siswa berhasil diimpor.`;
}
