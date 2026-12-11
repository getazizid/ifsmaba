import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback);
const hoursWib = 7 * 60 * 60 * 1000;
const timestamp = new Intl.DateTimeFormat('id-ID', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta'
});

export class UserError extends Error {}

export function textValue(value, max, label, required = true) {
  const result = typeof value === 'string' ? value.trim() : '';
  if ((required && !result) || result.length > max) {
    throw new UserError(`${label} harus ${required ? 'diisi dan ' : ''}maksimal ${max} karakter.`);
  }
  return result;
}

export function nisnValue(value) {
  const nisn = typeof value === 'string' ? value.trim() : '';
  if (!/^\d{10}$/.test(nisn)) throw new UserError('NISN harus berisi 10 digit.');
  return nisn;
}

export function genderValue(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!raw) return null;
  if (raw === 'l' || raw === 'laki-laki' || raw === 'laki laki' || raw === 'pria') return 'L';
  if (raw === 'p' || raw === 'perempuan' || raw === 'wanita') return 'P';
  throw new UserError('Jenis kelamin harus Laki-laki (L) atau Perempuan (P).');
}

export function formatGender(value) {
  if (value === 'L') return 'Laki-laki';
  if (value === 'P') return 'Perempuan';
  return '—';
}

export function idValue(value) {
  if (!/^[1-9]\d{0,9}$/.test(String(value)) || Number(value) > 4294967295) return null;
  return Number(value);
}

export function parseDate(value) {
  if (!value) return null;
  if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\dT\d\d:\d\d$/.test(value)) {
    throw new UserError('Tenggat tidak valid.');
  }
  const date = new Date(`${value}:00Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 16) !== value) {
    throw new UserError('Tenggat tidak valid.');
  }
  return new Date(date.getTime() - hoursWib);
}

export function dateInput(date) {
  return date ? new Date(date.getTime() + hoursWib).toISOString().slice(0, 16) : '';
}

export function formatDate(date) {
  return date ? `${timestamp.format(date)} WIB` : 'Tanpa tenggat';
}

export function hundredths(value) {
  return Math.round(Number(value) * 100);
}

export function mark(value, label, minimum = 0) {
  if (typeof value !== 'string' || !/^\d{1,3}(?:[.,]\d{1,2})?$/.test(value.trim())) {
    throw new UserError(`${label} harus berupa angka dengan maksimal dua desimal.`);
  }
  const result = Number(value.trim().replace(',', '.'));
  if (result < minimum || result > 100) {
    throw new UserError(`${label} harus antara ${minimum} dan 100.`);
  }
  return result;
}

export function gradeSummary(components) {
  let weight = 0;
  let assessed = 0;
  let points = 0;
  for (const component of components) {
    const componentWeight = hundredths(component.weight);
    weight += componentWeight;
    if (component.score != null) {
      assessed += componentWeight;
      points += hundredths(component.score) * componentWeight;
    }
  }
  return { weight: weight / 100, assessed: assessed / 100, total: points / 1e6 };
}

export const formatNumber = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 2 }).format;

const submissionModes = new Set(['image_required', 'image_or_note', 'note_only']);

export function submissionModeValue(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return 'image_or_note';
  if (!submissionModes.has(raw)) throw new UserError('Opsi pengumpulan tidak valid.');
  return raw;
}

export function formatSubmissionMode(mode) {
  if (mode === 'image_required') return 'Wajib gambar';
  if (mode === 'note_only') return 'Catatan / tautan saja';
  return 'Gambar atau catatan';
}

export function linkifyText(text) {
  const escaped = String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
  return escaped.replace(/https?:\/\/[^\s<>"']+/g, raw => {
    const match = raw.match(/^(.*?)([.,);]+)$/);
    const url = match ? match[1] : raw;
    const trailing = match ? match[2] : '';
    return url ? `<a href="${url}" rel="noopener noreferrer">${url}</a>${trailing}` : raw;
  });
}

export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = await scrypt(password, salt, 64);
  return `${salt}:${hash.toString('hex')}`;
}

export async function verifyPassword(password, stored) {
  const [salt, digest] = (stored || '').split(':');
  const key = await scrypt(password, salt || 'ruang-tugas-login', 64);
  return Boolean(digest && /^[a-f0-9]{128}$/.test(digest) && timingSafeEqual(key, Buffer.from(digest, 'hex')));
}
