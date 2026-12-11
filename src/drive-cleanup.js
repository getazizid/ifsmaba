import { rows } from './db.js';

export async function queueDriveRemoval(db, id) {
  if (id) {
    await rows(db, `INSERT IGNORE INTO drive_cleanup (drive_id, retry_at)
      VALUES (?, UTC_TIMESTAMP())`, [id]);
  }
}

export function driveCleanup(db, drive) {
  let running = false;
  return async function processQueue() {
    if (running) return;
    running = true;
    try {
      const queue = await rows(db, `SELECT drive_id FROM drive_cleanup
        WHERE retry_at <= UTC_TIMESTAMP() ORDER BY retry_at LIMIT 8`);
      for (const { drive_id: id } of queue) {
        try {
          await drive.remove(id);
          await rows(db, 'DELETE FROM drive_cleanup WHERE drive_id = ?', [id]);
        } catch {
          await rows(db, 'UPDATE drive_cleanup SET retry_at = UTC_TIMESTAMP() + INTERVAL 2 MINUTE WHERE drive_id = ?', [id]);
          console.error('Penghapusan gambar dijadwalkan ulang:', id);
        }
      }
    } catch (error) {
      console.error('Antrean penghapusan Drive gagal:', error.code || error.name);
    } finally {
      running = false;
    }
  };
}
