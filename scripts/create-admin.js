import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { makePool, rows, transaction } from '../src/db.js';
import { hashPassword } from '../src/domain.js';

async function askPassword() {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  if (!process.stdin.isTTY) throw new Error('Gunakan terminal atau isi variabel ADMIN_PASSWORD.');
  const hidden = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const input = createInterface({ input: process.stdin, output: hidden, terminal: true });
  input.on('SIGINT', () => input.close());
  try {
    process.stdout.write('Kata sandi (12–200 karakter, input tersembunyi): ');
    const first = await input.question('');
    process.stdout.write('\nUlangi kata sandi: ');
    const second = await input.question('');
    process.stdout.write('\n');
    if (first !== second) throw new Error('Kedua kata sandi berbeda.');
    return first;
  } finally {
    input.close();
  }
}

let db;
try {
  const [username, option, previous, ...extra] = process.argv.slice(2);
  const valid = name => /^[A-Za-z0-9_.-]{3,60}$/.test(name ?? '');
  const update = option === '--reset' || option === '--rename-from';
  if (!valid(username) || extra.length || (option && !update) ||
      (option === '--rename-from' ? !valid(previous) : previous !== undefined)) {
    throw new Error('Gunakan npm run admin:create -- <username> [--reset | --rename-from <username-lama>].');
  }
  const password = await askPassword();
  if (password.length < 12 || password.length > 200) throw new Error('Gunakan 12–200 karakter.');
  db = makePool();
  const hash = await hashPassword(password);
  if (update) {
    await transaction(db, async conn => {
      const result = await rows(conn, 'UPDATE admins SET username = ?, password_hash = ? WHERE username = ?',
        [username, hash, previous ?? username]);
      if (!result.affectedRows) throw new Error('Username lama tidak ditemukan.');
      await rows(conn, "DELETE FROM web_sessions WHERE JSON_UNQUOTE(JSON_EXTRACT(data, '$.user.role')) = 'admin'");
    });
    console.log(option === '--rename-from'
      ? 'Username dan kata sandi diperbarui. Sesi admin perlu masuk ulang.'
      : 'Kata sandi diperbarui. Sesi admin perlu masuk ulang.');
  } else {
    await rows(db, 'INSERT INTO admins (username, password_hash) VALUES (?, ?)', [username, hash]);
    console.log('Admin berhasil dibuat.');
  }
} catch (error) {
  console.error(error.code === 'ER_DUP_ENTRY' ? 'Username sudah ada. Gunakan --reset untuk ganti kata sandi.' : error.code || error.message);
  process.exitCode = 1;
} finally {
  await db?.end();
}
