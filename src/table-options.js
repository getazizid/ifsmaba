import { rows } from './db.js';

function column(label, order, { text = order, numeric = false, value } = {}) {
  return { label, order, text, numeric, value };
}

const nama = column('Nama siswa', 't.name');
const nisn = column('NISN', 't.nisn');
const kelas = column('Kelas', 't.class_name');
const judul = column('Tugas', 't.title');
const submittedAt = column('Waktu pengumpulan', 't.submitted_at', {
  text: "DATE_FORMAT(DATE_ADD(t.submitted_at, INTERVAL 7 HOUR), '%Y-%m-%d %H:%i')"
});

const marks = {
  komponen: column('Komponen', 't.name', { value: item => item.name }),
  bobot: column('Bobot', 't.weight', { numeric: true, value: item => item.weight }),
  nilai: column('Nilai', 't.score', { numeric: true, value: item => item.score })
};

const schemas = {
  students: {
    nama, nisn, kelas,
    gender: column('Jenis kelamin', 't.gender', {
      text: "CASE t.gender WHEN 'L' THEN 'Laki-laki' WHEN 'P' THEN 'Perempuan' ELSE 'Kosong' END"
    }),
    sandi: column('Kata sandi', 't.has_password', {
      text: "CASE t.has_password WHEN 1 THEN 'Kustom' ELSE 'NISN' END"
    }),
    status: column('Status', 't.active', { text: "CASE t.active WHEN 1 THEN 'Aktif' ELSE 'Nonaktif' END" })
  },
  grades: {
    nama, nisn, kelas,
    bobot: column('Bobot dinilai', 't.assessed', { numeric: true }),
    nilai: column('Nilai berbobot', 'CASE WHEN t.assessed > 0 THEN ROUND(t.total, 2) END', { numeric: true })
  },
  tasks: {
    judul,
    kelas: column('Kelas tujuan', 't.first_class'),
    status: column('Status', 't.published', { text: "CASE t.published WHEN 1 THEN 'Terbit' ELSE 'Draf' END" }),
    tenggat: column('Tenggat', 't.due_at', { text: "DATE_FORMAT(DATE_ADD(t.due_at, INTERVAL 7 HOUR), '%Y-%m-%d %H:%i')" }),
    masuk: column('Jumlah pengumpulan', 't.submission_count', { numeric: true })
  },
  submissions: {
    nama: column('Nama siswa', 't.student_name'), nisn, kelas, judul,
    tanggal: submittedAt
  },
  missing: { nama, nisn, kelas },
  journals: {
    tanggal: column('Tanggal', 't.lesson_date'), kelas,
    materi: column('Materi', 't.topic')
  },
  components: {
    komponen: column('Komponen', 't.name'),
    kelas: column('Kelas', 't.class_name', { text: "COALESCE(NULLIF(t.class_name, ''), 'Semua kelas')" }),
    bobot: column('Bobot', 't.weight', { numeric: true }),
    judul: column('Tugas terhubung', 't.assignment_title')
  },
  marks: {
    ...marks,
    catatan: column('Catatan', 't.note', { value: item => item.note }),
    jawaban: column('Jawaban', 't.submission_id', { value: item => item.submission_id ? 'Ada jawaban' : 'Kosong' })
  },
  studentGrades: {
    ...marks,
    kontribusi: column('Kontribusi', 't.weighted', { numeric: true, value: item => item.weighted }),
    catatan: column('Catatan', 't.score_note', { value: item => item.score_note })
  },
  trash: {
    data: column('Nama atau judul', 't.label'),
    rincian: column('Rincian', 't.detail'),
    jenis: column('Jenis data', 't.kind', {
      text: "CASE t.kind WHEN 'assignment' THEN 'Tugas' WHEN 'student' THEN 'Siswa' WHEN 'submission' THEN 'Pengumpulan' WHEN 'journal' THEN 'Jurnal pembelajaran' WHEN 'component' THEN 'Komponen nilai' ELSE 'Nilai' END"
    }),
    tanggal: column('Waktu dihapus', 't.deleted_at', {
      text: "DATE_FORMAT(DATE_ADD(t.deleted_at, INTERVAL 7 HOUR), '%Y-%m-%d %H:%i')"
    })
  }
};

function numericCondition(term) {
  const found = term.match(/^(<=|>=|=|<|>)?\s*(-?\d{1,10}(?:[.,]\d{1,4})?)$/);
  return found ? { operator: found[1] || '=', value: Number(found[2].replace(',', '.')) } : null;
}

export function tableOptions(req, schema, action) {
  const columns = schemas[schema];
  const columnKey = key => typeof req.query[key] === 'string' && Object.hasOwn(columns, req.query[key]) ? req.query[key] : '';
  const sort = columnKey('urut');
  const direction = req.query.arah === 'desc' ? 'desc' : 'asc';
  const filter = columnKey('kolom');
  const term = filter && typeof req.query.isi === 'string' ? req.query.isi.trim().slice(0, 100) : '';
  const parameters = new URLSearchParams();
  if (sort) {
    parameters.set('urut', sort);
    if (direction === 'desc') parameters.set('arah', direction);
  }
  if (filter) parameters.set('kolom', filter);
  if (term) parameters.set('isi', term);
  const context = new URLSearchParams();
  if (req.selectedClass !== undefined && action.startsWith('/admin/')) context.set('kelas', req.selectedClass);
  for (const key of ['q', 'tugas', 'status', 'jenis', 'grup']) {
    if (typeof req.query[key] === 'string' && req.query[key]) context.set(key, req.query[key].slice(0, 100));
  }
  return { action, columns, sort, direction, filter, term, parameters, context, active: Boolean(sort || filter) };
}

export function tableCondition(options) {
  if (!options.term) return { sql: '1 = 1', params: [] };
  const definition = options.columns[options.filter];
  const comparison = definition.numeric && numericCondition(options.term);
  if (comparison) return { sql: `${definition.order} ${comparison.operator} ?`, params: [comparison.value] };
  return { sql: `LOCATE(?, COALESCE(${definition.text}, '')) > 0`, params: [options.term] };
}

export function tableOrder(options, fallback, tie = 't.id') {
  if (!options.sort) return fallback;
  const expression = options.columns[options.sort].order;
  const direction = options.direction === 'desc' ? 'DESC' : 'ASC';
  return `(${expression} IS NULL), ${expression} ${direction}, ${tie}`;
}

export function tableRows(db, options, sql, params, { fallback, limit, offset = 0 }) {
  const condition = tableCondition(options);
  return rows(db, `SELECT t.* FROM (${sql}) t WHERE ${condition.sql}
    ORDER BY ${tableOrder(options, fallback)}${limit ? ' LIMIT ? OFFSET ?' : ''}`,
  [...params, ...condition.params, ...(limit ? [limit, offset] : [])]);
}

const textOrder = new Intl.Collator('id', { numeric: true, sensitivity: 'base' });
const operators = {
  '<': (a, b) => a < b, '<=': (a, b) => a <= b, '>': (a, b) => a > b, '>=': (a, b) => a >= b, '=': (a, b) => a === b
};

export function filterTableItems(items, options) {
  const filter = options.columns[options.filter];
  const term = options.term.toLocaleLowerCase('id');
  const comparison = filter?.numeric && numericCondition(term);
  const filtered = term ? items.filter(item => {
    const value = filter.value(item);
    return value != null && (comparison ? operators[comparison.operator](Number(value), comparison.value)
      : String(value).toLocaleLowerCase('id').includes(term));
  }) : items;
  const sort = options.columns[options.sort];
  if (!sort) return filtered;
  const direction = options.direction === 'desc' ? -1 : 1;
  return [...filtered].sort((a, b) => {
    const first = sort.value(a);
    const second = sort.value(b);
    if (first == null || second == null) return Number(first == null) - Number(second == null);
    return direction * (sort.numeric ? Number(first) - Number(second) : textOrder.compare(first, second));
  });
}
