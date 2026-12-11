import mysql from 'mysql2/promise';
import session from 'express-session';
import { randomInt } from 'node:crypto';
import { databaseConfig } from './config.js';

export function makePool(options = databaseConfig()) {
  return mysql.createPool({ ...options, connectionLimit: 12, queueLimit: 60 });
}

export async function rows(db, sql, params = []) {
  const [result] = await db.execute(sql, params);
  return result;
}

export async function transaction(db, operation) {
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const result = await operation(conn);
    await conn.commit();
    return result;
  } catch (error) {
    await conn.rollback().catch(() => {});
    throw error;
  } finally {
    conn.release();
  }
}

export class SessionStore extends session.Store {
  constructor(db) {
    super();
    this.db = db;
  }

  get(id, callback) {
    rows(this.db, 'SELECT data FROM web_sessions WHERE sid = ? AND expires > ?', [id, Date.now()])
      .then(([record]) => record ? JSON.parse(record.data) : null)
      .then(value => callback(null, value), callback);
  }

  set(id, data, callback = () => {}) {
    const expires = new Date(data.cookie.expires).getTime();
    rows(this.db, `INSERT INTO web_sessions (sid, expires, data) VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE expires = ?, data = ?`,
    [id, expires, JSON.stringify(data), expires, JSON.stringify(data)])
      .then(() => callback(null), callback);
    if (randomInt(100) === 0) {
      rows(this.db, 'DELETE FROM web_sessions WHERE expires <= ? LIMIT 1000', [Date.now()])
        .catch(error => console.error('Pembersihan sesi gagal:', error.code));
    }
  }

  destroy(id, callback = () => {}) {
    rows(this.db, 'DELETE FROM web_sessions WHERE sid = ?', [id])
      .then(() => callback(null), callback);
  }

  touch(id, data, callback = () => {}) {
    const expires = new Date(data?.cookie?.expires || Date.now() + 30 * 24 * 60 * 60 * 1000).getTime();
    rows(this.db, 'UPDATE web_sessions SET expires = ? WHERE sid = ?', [expires, id])
      .then(() => callback(null), callback);
  }
}
