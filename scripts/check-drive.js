import { makeDrive } from '../src/drive.js';

let id;
let drive;
try {
  drive = makeDrive(process.env.DRIVE_SCRIPT_URL || '', process.env.DRIVE_SCRIPT_SECRET || '');
  await drive.check();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQioAAAAASUVORK5CYII=', 'base64');
  const { randomUUID } = await import('node:crypto');
  id = await drive.upload(`tugas-${randomUUID()}.png`, png, 'image/png');
  const saved = await drive.read(id, 'image/png');
  if (!saved.equals(png)) throw new Error('Berkas yang terbaca berbeda.');
  await drive.remove(id);
  id = null;
  console.log('Drive siap. Gambar uji berhasil diunggah, dibaca, dan dipindah ke sampah.');
} catch (error) {
  console.error(error.message);
  if (id) console.error('ID gambar uji yang belum dibersihkan:', id);
  process.exitCode = 1;
}
