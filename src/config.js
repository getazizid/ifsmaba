function integer(value, fallback, min, max) {
  const result = Number(value || fallback);
  if (!Number.isInteger(result) || result < min || result > max) {
    throw new Error('Konfigurasi angka tidak valid.');
  }
  return result;
}

export function databaseConfig(env = process.env) {
  if (!env.DB_USER || !env.DB_NAME) throw new Error('Isi DB_USER dan DB_NAME di .env.');
  return {
    host: env.DB_HOST || '127.0.0.1',
    port: integer(env.DB_PORT, 3306, 1, 65535),
    user: env.DB_USER,
    password: env.DB_PASSWORD ?? '',
    database: env.DB_NAME,
    timezone: 'Z',
    charset: 'utf8mb4'
  };
}

export function loadConfig(env = process.env) {
  const secret = env.SESSION_SECRET || '';
  if (secret.length < 32) throw new Error('SESSION_SECRET harus minimal 32 karakter acak.');
  const production = env.NODE_ENV === 'production';
  return {
    appName: env.APP_NAME || 'Informatika',
    schoolName: env.SCHOOL_NAME || 'SMAN 1 Batu',
    secret,
    production,
    host: env.HOST || '127.0.0.1',
    port: integer(env.PORT, 3000, 1, 65535),
    trustProxy: integer(env.TRUST_PROXY, 0, 0, 2),
    driveUrl: env.DRIVE_SCRIPT_URL || '',
    driveSecret: env.DRIVE_SCRIPT_SECRET || ''
  };
}
