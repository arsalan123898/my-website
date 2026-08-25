require('dotenv').config();

const express = require('express');
const session = require('express-session');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const root = __dirname;
const dataDir = path.join(root, 'data');
const uploadDir = path.join(root, 'uploads');
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadDir, { recursive: true });

const db = new Database(path.join(dataDir, 'car-wallpaper-gallery.db'));
db.pragma('journal_mode = WAL');
db.exec(`
  CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK(type IN ('feedback', 'support')),
    name TEXT NOT NULL DEFAULT '',
    contact TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL,
    reply TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'new',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    replied_at TEXT
  );
  CREATE TABLE IF NOT EXISTS images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    filename TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'change-this-session-secret',
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 1000 * 60 * 60 * 8 }
}));
app.use('/uploads', express.static(uploadDir));
app.use(express.static(root, { index: 'index.html' }));

const publicLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false });
app.use('/api/messages', publicLimiter);

const upload = multer({
  storage: multer.diskStorage({
    destination: uploadDir,
    filename: (_, file, cb) => cb(null, `${Date.now()}-${Math.random().toString(36).slice(2)}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (_, file, cb) => cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype))
});

function sendError(res, message, status = 400) { return res.status(status).json({ ok: false, message }); }
function adminOnly(req, res, next) { return req.session.admin ? next() : sendError(res, 'ورود مدیر لازم است.', 401); }

app.get('/api/setup/status', (_, res) => {
  res.json({ setupRequired: db.prepare('SELECT COUNT(*) AS count FROM admins').get().count === 0 });
});

app.post('/api/setup', async (req, res) => {
  if (db.prepare('SELECT COUNT(*) AS count FROM admins').get().count > 0) return sendError(res, 'مدیر قبلاً ساخته شده است.', 409);
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username) || password.length < 8) return sendError(res, 'نام کاربری معتبر و رمز حداقل ۸ کاراکتری وارد کنید.');
  const hash = await bcrypt.hash(password, 12);
  db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run(username, hash);
  res.status(201).json({ ok: true, message: 'مدیر ساخته شد.' });
});

app.post('/api/admin/login', publicLimiter, async (req, res) => {
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  const admin = db.prepare('SELECT * FROM admins WHERE username = ?').get(username);
  if (!admin || !(await bcrypt.compare(password, admin.password_hash))) return sendError(res, 'نام کاربری یا رمز عبور نادرست است.', 401);
  req.session.admin = { id: admin.id, username: admin.username };
  res.json({ ok: true, admin: req.session.admin });
});
app.post('/api/admin/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/api/admin/me', (req, res) => res.json({ authenticated: Boolean(req.session.admin), admin: req.session.admin || null }));

function saveMessage(type, req, res) {
  const body = String(req.body.body || req.body.content || '').trim();
  const name = String(req.body.name || '').trim().slice(0, 100);
  const contact = String(req.body.contact || '').trim().slice(0, 160);
  if (body.length < 3 || body.length > 5000) return sendError(res, 'متن پیام باید بین ۳ تا ۵۰۰۰ کاراکتر باشد.');
  db.prepare('INSERT INTO messages (type, name, contact, body) VALUES (?, ?, ?, ?)').run(type, name, contact, body);
  return res.status(201).json({ ok: true, message: 'پیام شما ثبت شد.' });
}
app.post('/api/messages/feedback', (req, res) => saveMessage('feedback', req, res));
app.post('/api/messages/support', (req, res) => saveMessage('support', req, res));
app.get('/api/images', (req, res) => {
  const category = ['car', 'truck', 'motor'].includes(req.query.category) ? req.query.category : null;
  const rows = category ? db.prepare('SELECT * FROM images WHERE category = ? ORDER BY id DESC').all(category) : db.prepare('SELECT * FROM images ORDER BY id DESC').all();
  res.json({ ok: true, images: rows.map(x => ({ ...x, url: `/uploads/${x.filename}` })) });
});

app.get('/api/admin/messages', adminOnly, (req, res) => {
  const type = ['feedback', 'support'].includes(req.query.type) ? req.query.type : null;
  const rows = type ? db.prepare('SELECT * FROM messages WHERE type = ? ORDER BY id DESC').all(type) : db.prepare('SELECT * FROM messages ORDER BY id DESC').all();
  res.json({ ok: true, messages: rows });
});
app.patch('/api/admin/messages/:id', adminOnly, (req, res) => {
  const id = Number(req.params.id);
  const status = ['new', 'in_progress', 'answered', 'closed'].includes(req.body.status) ? req.body.status : 'new';
  const reply = String(req.body.reply || '').trim().slice(0, 5000);
  const result = db.prepare('UPDATE messages SET status = ?, reply = ?, replied_at = CASE WHEN ? <> "" THEN CURRENT_TIMESTAMP ELSE replied_at END WHERE id = ?').run(status, reply, reply, id);
  if (!result.changes) return sendError(res, 'پیام پیدا نشد.', 404);
  res.json({ ok: true });
});

app.get('/api/admin/images', adminOnly, (_, res) => res.json({ ok: true, images: db.prepare('SELECT * FROM images ORDER BY id DESC').all() }));
app.post('/api/admin/images', adminOnly, upload.single('image'), (req, res) => {
  if (!req.file) return sendError(res, 'فایل تصویر معتبر انتخاب کنید.');
  const title = String(req.body.title || path.parse(req.file.originalname).name).trim().slice(0, 120);
  const category = ['car', 'truck', 'motor'].includes(req.body.category) ? req.body.category : 'car';
  db.prepare('INSERT INTO images (title, category, filename) VALUES (?, ?, ?)').run(title, category, req.file.filename);
  res.status(201).json({ ok: true, image: { title, category, filename: req.file.filename, url: `/uploads/${req.file.filename}` } });
});

app.delete('/api/admin/images/:id', adminOnly, (req, res) => {
  const image = db.prepare('SELECT * FROM images WHERE id = ?').get(Number(req.params.id));
  if (!image) return sendError(res, 'تصویر پیدا نشد.', 404);
  db.prepare('DELETE FROM images WHERE id = ?').run(image.id);
  const file = path.join(uploadDir, image.filename);
  if (fs.existsSync(file)) fs.unlinkSync(file);
  res.json({ ok: true });
});

app.get('/admin', (_, res) => res.sendFile(path.join(root, 'admin.html')));
app.listen(PORT, () => console.log(`Car Wallpaper Gallery running at http://localhost:${PORT}`));
