import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import multer from 'multer';
import { rows, SessionStore } from './db.js';
import { formatDate, formatGender, formatNumber, formatSubmissionMode, idValue, linkifyText, UserError } from './domain.js';
import { adminRoutes } from './admin.js';
import { studentRoutes } from './student.js';
import { driveCleanup } from './drive-cleanup.js';
import { createLiveUpdates } from './live.js';

export const cookieName = 'ruang_tugas';
export const fieldToken = '<input type="hidden" name="_csrf" value="%token%">';

export function flash(req, type, message) {
  req.session.flash = { type, message };
}

export function failForm(req, res, error, back) {
  if (error instanceof UserError) flash(req, 'error', error.message);
  else if (error.code === 'ER_DUP_ENTRY') flash(req, 'error', 'Data tersebut sudah digunakan.');
  else throw error;
  res.redirect(303, back);
}

export const loginLimit = (options = {}) => rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 15,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode === 303,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  handler: (_req, res) => res.status(429).render('error', {
    title: 'Terlalu banyak percobaan',
    message: 'Tunggu 15 menit sebelum mencoba kembali.'
  }),
  ...options
});

export async function signIn(req, user) {
  await new Promise((resolve, reject) => req.session.regenerate(error => error ? reject(error) : resolve()));
  req.session.user = user;
  await new Promise((resolve, reject) => req.session.save(error => error ? reject(error) : resolve()));
}

export function requireRole(role) {
  return (req, res, next) => {
    if (req.session.user?.role === role) return next();
    res.redirect(303, role === 'admin' ? '/admin/masuk' : '/');
  };
}

export function findId(req, res, next) {
  req.recordId = idValue(req.params.id);
  if (req.recordId) return next();
  res.status(404).render('error', { title: 'Data tidak ditemukan', message: 'Periksa alamat halaman.' });
}

export function csrf(req, res, next) {
  const token = req.body?._csrf;
  const expected = req.session.csrf;
  if (typeof token === 'string' && /^[a-f0-9]{64}$/.test(token) && expected &&
      timingSafeEqual(Buffer.from(expected), Buffer.from(token))) return next();
  res.status(403).render('error', { title: 'Formulir kedaluwarsa', message: 'Buka ulang halaman sebelum mengirim formulir.' });
}

export function createApp(config, db, drive, cleanup = driveCleanup(db, drive)) {
  const app = express();
  const publicDir = new URL('../public/', import.meta.url);
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy || false);
  app.set('view engine', 'ejs');
  app.set('views', fileURLToPath(new URL('../views/', import.meta.url)));
  app.locals.appName = config.appName;
  app.locals.schoolName = config.schoolName;
  app.locals.formatDate = formatDate;
  app.locals.formatGender = formatGender;
  app.locals.formatNumber = formatNumber;
  app.locals.formatSubmissionMode = formatSubmissionMode;
  app.locals.linkifyText = linkifyText;
  app.locals.live = createLiveUpdates();
  app.locals.assets = Object.fromEntries(['app.css', 'admin.js', 'password.js', 'student.js', 'live.js'].map(file => {
    const version = createHash('sha256').update(readFileSync(new URL(file, publicDir))).digest('hex').slice(0, 12);
    return [file, `/assets/${file}?v=${version}`];
  }));

  app.use(helmet({
    contentSecurityPolicy: { directives: { upgradeInsecureRequests: config.production ? [] : null } },
    strictTransportSecurity: config.production
  }));
  app.use('/assets', express.static(fileURLToPath(publicDir), { maxAge: '1h' }));
  app.get('/health', async (_req, res) => {
    try {
      await rows(db, 'SELECT 1 FROM web_sessions LIMIT 1');
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });
  app.use(express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 2000 }));
  app.use(session({
    name: cookieName,
    secret: config.secret,
    store: new SessionStore(db),
    resave: false,
    rolling: true,
    saveUninitialized: false,
    cookie: { maxAge: 30 * 24 * 60 * 60 * 1000, httpOnly: true, sameSite: 'lax', secure: config.production }
  }));
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (req.method === 'GET' && !req.session.csrf) req.session.csrf = randomBytes(32).toString('hex');
    res.locals.csrfField = fieldToken.replace('%token%', req.session.csrf || '');
    res.locals.user = req.session.user;
    res.locals.activePath = req.path;
    res.locals.addOpen = req.query.tambah === '1';
    const liveRequest = req.get('X-Portal-Live') === '1' || req.accepts(['html', 'text/event-stream']) === 'text/event-stream';
    res.locals.flash = liveRequest ? null : req.session.flash;
    if (req.method === 'GET' && !liveRequest && req.session.flash) delete req.session.flash;
    if (req.method === 'POST' && req.get('Sec-Fetch-Site') === 'cross-site') {
      return res.status(403).render('error', {
        title: 'Permintaan ditolak', message: 'Kirim formulir dari halaman aplikasi.'
      });
    }
    next();
  });
  app.post('/keluar', csrf, async (req, res) => {
    const back = req.session.user?.role === 'admin' ? '/admin/masuk' : '/';
    await new Promise((resolve, reject) => req.session.destroy(error => error ? reject(error) : resolve()));
    res.clearCookie(cookieName, { secure: config.production, httpOnly: true, sameSite: 'lax' });
    res.redirect(303, back);
  });
  app.use('/admin', adminRoutes(db, drive, cleanup));
  app.use(studentRoutes(db, drive, cleanup));
  app.use((_req, res) => res.status(404).render('error', {
    title: 'Halaman tidak ditemukan', message: 'Periksa alamat halaman atau kembali ke beranda.'
  }));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof multer.MulterError) {
      flash(req, 'error', error.code === 'LIMIT_FILE_SIZE'
        ? req.uploadErrors?.size || 'Gambar maksimal 5 MB.'
        : req.uploadErrors?.other || 'Unggah maksimal 10 gambar dalam formulir.');
      return res.redirect(303, req.uploadBack || '/siswa');
    }
    if (error instanceof UserError) {
      return res.status(400).render('error', { title: 'Permintaan gagal', message: error.message });
    }
    if (error.status === 413 || error.status === 400) {
      return res.status(error.status).render('error', {
        title: 'Formulir tidak dapat diproses', message: 'Periksa ukuran dan isi formulir.'
      });
    }
    console.error('Permintaan gagal:', error.code || error.name);
    res.status(500).render('error', {
      title: 'Terjadi gangguan', message: 'Coba kembali dalam beberapa saat.'
    });
  });
  return app;
}
