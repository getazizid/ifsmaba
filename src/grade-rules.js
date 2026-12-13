import { rows } from './db.js';
import { formatNumber, hundredths, UserError } from './domain.js';
import { classCondition } from './class-scope.js';

export async function componentWeight(db, classNames, exclude = null) {
  const scope = classCondition('class_name', classNames);
  const totals = await rows(db, `SELECT class_name, SUM(weight) AS weight FROM grade_components
    WHERE (class_name = '' OR ${scope.sql}) AND (? IS NULL OR id <> ?) GROUP BY class_name`,
  [...scope.params, exclude, exclude]);
  const common = hundredths(totals.find(item => item.class_name === '')?.weight ?? 0);
  return common + Math.max(0, ...totals.filter(item => item.class_name !== '').map(item => hundredths(item.weight)));
}

export async function checkComponentRules(db, { className, weight, assignment, exclude = null }) {
  const scope = className ? ` untuk kelas ${className}` : '';
  const used = await componentWeight(db, className ? [className] : null, exclude);
  if (used + hundredths(weight) > 10000) {
    const remaining = (10000 - used) / 100;
    throw new UserError(`Total bobot maksimal 100%. Bobot yang tersedia${scope} ${formatNumber(remaining)}%.`);
  }
  if (!assignment) return;
  const [exists] = await rows(db, "SELECT id FROM assignments WHERE id = ? AND (class_name IS NULL OR class_name = ? OR ? = '')",
    [assignment, className, className]);
  if (!exists) throw new UserError(`Tugas terhubung tidak ditemukan${scope}. Cek menu Sampah.`);
  const [overlap] = await rows(db, `SELECT id FROM grade_components WHERE assignment_id = ?
    AND (class_name = '' OR ? = '' OR class_name = ?) AND (? IS NULL OR id <> ?) LIMIT 1`,
  [assignment, className, className, exclude, exclude]);
  if (overlap) throw new UserError(`Tugas ini sudah terhubung ke komponen${scope || ' untuk kelas tersebut'}.`);
}
