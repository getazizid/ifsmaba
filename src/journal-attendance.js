import { createHash } from 'node:crypto';
import { rows } from './db.js';
import { idValue, UserError } from './domain.js';

export const absenceLabels = { sakit: 'Sakit', izin: 'Izin', alpa: 'Alpa' };

export function attendanceTotals(students) {
  const totals = { hadir: 0, sakit: 0, izin: 0, alpa: 0 };
  for (const { status } of students) totals[status]++;
  return totals;
}

export async function journalRoster(db, className, entry = null) {
  let students;
  if (entry?.class_name === className && entry.attendance !== null) {
    students = JSON.parse(entry.attendance);
  } else {
    const roster = await rows(db, `SELECT id, nisn, name FROM students
      WHERE class_name = ? AND active = 1 ORDER BY name, id`, [className]);
    students = roster.map(student => ({ ...student, status: 'hadir' }));
  }
  const version = createHash('sha256').update(JSON.stringify([className, students])).digest('hex');
  return { students, version, totals: attendanceTotals(students) };
}

export async function journalAttendance(db, className, body, entry) {
  const roster = await journalRoster(db, className, entry);
  if (!roster.students.length && className !== entry?.class_name) {
    throw new UserError('Pilih kelas yang memiliki siswa aktif.');
  }
  if (body.attendance_version !== roster.version) {
    throw new UserError('Muat kembali daftar siswa sebelum menyimpan absensi.');
  }
  const eligible = new Set(roster.students.map(student => student.id));
  const absent = new Map();
  for (const status of Object.keys(absenceLabels)) {
    const selected = body[status];
    if (selected === undefined) continue;
    for (const value of Array.isArray(selected) ? selected : [selected]) {
      const id = idValue(value);
      if (!eligible.has(id) || absent.has(id)) {
        throw new UserError('Tandai maksimal satu status per siswa di daftar kelas ini.');
      }
      absent.set(id, status);
    }
  }
  return roster.students.length ? JSON.stringify(roster.students.map(student => ({
    ...student, status: absent.get(student.id) || 'hadir'
  }))) : null;
}
