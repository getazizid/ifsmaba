import { UserError } from './domain.js';
import multer from 'multer';

export const maxImageBytes = 5 * 1024 * 1024;
export const maxSubmissionImages = 10;
export const imageExtensions = new Map([
  ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp']
]);
export const validDriveId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{10,200}$/.test(value);

export const uploadImageForm = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: maxImageBytes + 1,
    files: maxSubmissionImages,
    fields: 4,
    fieldSize: 8000,
    parts: maxSubmissionImages + 6
  }
}).array('image', maxSubmissionImages);

export function imageType(bytes) {
  if (!bytes || bytes.length < 16 || bytes.length > maxImageBytes) return null;
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 &&
      bytes[bytes.length - 2] === 255 && bytes[bytes.length - 1] === 217) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
      bytes.subarray(12, 16).toString('ascii') === 'IHDR') return 'image/png';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' &&
      bytes.readUInt32LE(4) === bytes.length - 8) return 'image/webp';
  return null;
}

export function makeDrive(url, secret, send = fetch) {
  if (url && !/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
    throw new Error('DRIVE_SCRIPT_URL harus URL deployment Apps Script yang berakhiran /exec.');
  }
  if (url && secret.length < 32) throw new Error('DRIVE_SCRIPT_SECRET harus minimal 32 karakter acak.');

  async function call(action, data = {}) {
    if (!url) throw new UserError('Penyimpanan Drive belum dikonfigurasi. Hubungi admin.');
    try {
      const response = await send(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret, action, ...data }),
        signal: AbortSignal.timeout(35_000)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const result = await response.json();
      if (result.ok !== true) throw new Error('Apps Script menolak permintaan.');
      return result;
    } catch (error) {
      console.error('Jembatan Drive gagal:', error.message);
      throw new UserError('Google Drive tidak dapat diakses. Coba lagi atau hubungi admin.');
    }
  }

  return {
    async upload(name, bytes, type) {
      const result = await call('upload', { name, type, base64: bytes.toString('base64') });
      if (!validDriveId(result.id)) throw new UserError('Google Drive tidak mengembalikan ID berkas.');
      return result.id;
    },
    async read(id, type) {
      const result = await call('read', { id });
      const bytes = Buffer.from(result.base64 || '', 'base64');
      if (imageType(bytes) !== type) throw new UserError('Isi berkas di Drive tidak valid.');
      return bytes;
    },
    async remove(id) {
      await call('remove', { id });
    },
    async check() {
      await call('ping');
    }
  };
}
