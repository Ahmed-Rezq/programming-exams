import { createServer } from 'node:http';
import { randomBytes, randomUUID, createHash, timingSafeEqual, scrypt as derive } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { initialGrade, gradeEssays } from './grade.js';

const scrypt = promisify(derive);
const root = new URL('../', import.meta.url);
const exams = JSON.parse(readFileSync(new URL('content/bank.json', root)));
const byId = new Map(exams.map(exam => [exam.id, exam]));
const labels = { mc: 'اختيار من متعدد', tf: 'صح أو غلط', match: 'توصيل', essay: 'مقالي', textbook: 'الكتاب المدرسي', assessment: 'الأداءات والتقييمات' };
const examSummary = exam => ({ id: exam.id, title: exam.title, unit: exam.unit, lesson: exam.lesson, count: exam.questions.length });
const totals = rows => ({ score: Math.round(rows.reduce((a, row) => a + (row.score ?? 0), 0) * 100) / 100,
  max: rows.reduce((a, row) => a + row.points, 0), pending: rows.filter(row => row.score === null).length });
const secret = process.env.ADMIN_PASSWORD;
const runtime = new URL('runtime/', root);
mkdirSync(runtime, { recursive: true, mode: 0o700 });
const db = new DatabaseSync(fileURLToPath(new URL('exams.sqlite', runtime)));
db.exec(`
  PRAGMA journal_mode=WAL;
  PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT UNIQUE NOT NULL, hash TEXT NOT NULL, salt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY, student TEXT REFERENCES students(id), expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS attempts (
    id TEXT PRIMARY KEY, student TEXT NOT NULL REFERENCES students(id), exam TEXT NOT NULL, time TEXT NOT NULL,
    answers TEXT NOT NULL, score REAL NOT NULL, max REAL NOT NULL, pending INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS attempts_by_student ON attempts(student,time DESC);
`);
const DAY = 86400;
const cookieName = 'exam_session';
const seen = new Map();
const running = new Set();
const hash = value => createHash('sha256').update(value).digest('hex');
const secureEqual = (a, b) => timingSafeEqual(Buffer.from(hash(a), 'hex'), Buffer.from(hash(b), 'hex'));
const parseCookies = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith(cookieName + '='))?.split('=')[1];
const mime = { html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', webp: 'image/webp', png: 'image/png' };

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function fail(status, message) { throw new HttpError(status, message); }
function send(res, value, status = 200) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function setCookie(req, res, value, age) {
  const secure = req.socket.encrypted || process.env.SECURE_COOKIE === '1';
  res.setHeader('Set-Cookie', `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`);
}
function signIn(req, res, student) {
  const token = randomBytes(32).toString('hex');
  const age = student ? 7 * DAY : 8 * 3600;
  db.prepare('DELETE FROM sessions WHERE expires <= ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(hash(token), student, Date.now() + age * 1000);
  setCookie(req, res, token, age);
}
function sessionFor(req) {
  const token = parseCookies(req);
  if (!/^[0-9a-f]{64}$/.test(token || '')) return null;
  return db.prepare(`SELECT sessions.student, students.name, sessions.hash FROM sessions
    LEFT JOIN students ON students.id=sessions.student WHERE sessions.hash=? AND sessions.expires>?`)
    .get(hash(token), Date.now());
}
async function readJson(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'الطلب لازم يكون بصيغة JSON.');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 900_000) fail(413, 'حجم الإجابات كبير.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch { fail(400, 'الطلب غير صالح.'); }
}
function authLimit(req) {
  const key = req.socket.remoteAddress;
  const now = Date.now();
  if (seen.size >= 4096) for (const [ip, record] of seen) if (record.until <= now) seen.delete(ip);
  const old = seen.get(key);
  const record = old?.until > now ? old : { count: 0, until: now + 10 * 60_000 };
  if (record.count >= 30) fail(429, 'محاولات كثيرة. جرّب بعد دقائق.');
  record.count++;
  seen.set(key, record);
}
function safeAnswer(question, value) {
  if (question.kind === 'match' && Array.isArray(value)) {
    return Array.from({ length: question.rows }, (_, i) => question.choices.includes(value[i]) ? value[i] : null);
  }
  if (typeof value !== 'string') return null;
  if (question.kind === 'essay') return value.trim().slice(0, 3000) || null;
  if (question.kind === 'tf') return ['true','false'].includes(value) ? value : null;
  return question.choices.includes(value) ? value : null;
}
function resultFor(row, exam) {
  const results = JSON.parse(row.answers);
  return { id: row.id, exam: examSummary(exam), date: row.time, score: row.score, max: row.max,
    pending: row.pending, results: results.map(item => {
      const question = exam.questions.find(q => q.id === item.id);
      return { ...item, kind: question.kind, model: item.score === null ? null : question.model,
        page: question.page, answerPage: question.answerPage };
    }) };
}
async function submit(req, res, student, exam) {
  const { id, answers } = await readJson(req);
  if (!/^[0-9a-f-]{36}$/.test(id || '') || !answers || Array.isArray(answers) || typeof answers !== 'object') {
    fail(400, 'محاولة غير صالحة.');
  }
  const existing = db.prepare('SELECT * FROM attempts WHERE id=? AND student=? AND exam=?').get(id, student, exam.id);
  if (existing) return send(res, resultFor(existing, exam));
  if (running.has(student) || running.size >= 12) fail(429, 'في تصحيح شغال. جرّب بعد شوية.');
  running.add(student);
  try {
    const results = exam.questions.map(question => {
      const answer = safeAnswer(question, answers[question.id]);
      return { id: question.id, answer, points: question.points, ...initialGrade(question, answer) };
    });
    const now = new Date().toISOString();
    const tally = totals(results);
    db.prepare('INSERT INTO attempts VALUES (?,?,?,?,?,?,?,?)')
      .run(id, student, exam.id, now, JSON.stringify(results), tally.score, tally.max, tally.pending);
    send(res, resultFor(db.prepare('SELECT * FROM attempts WHERE id=?').get(id), exam));
    const items = results.flatMap((item, i) => {
      const question = exam.questions[i];
      return item.score === null && item.answer && question.kind === 'essay' && question.correct
        ? [{ id: item.id, answer: item.answer, prompt: question.text, reference: question.correct, points: question.points }] : [];
    });
    const grades = await gradeEssays(items);
    if (!grades.size) return;
    const current = JSON.parse(db.prepare('SELECT answers FROM attempts WHERE id=?').get(id).answers);
    const updated = current.map(item => item.score === null && grades.has(item.id) ? { ...item, ...grades.get(item.id) } : item);
    const next = totals(updated);
    db.prepare('UPDATE attempts SET answers=?, score=?, pending=? WHERE id=?')
      .run(JSON.stringify(updated), next.score, next.pending, id);
  } finally { running.delete(student); }
}

async function api(req, res, path) {
  const session = sessionFor(req);
  const method = req.method;
  if (method === 'GET' && path === '/api/me') return send(res, session ? { name: session.name, admin: session.student === null } : null);
  if (method === 'POST' && ['/api/register','/api/login','/api/admin/login'].includes(path)) {
    authLimit(req);
    const payload = await readJson(req);
    const username = typeof payload.username === 'string' ? payload.username.trim().toLowerCase() : '';
    const password = payload.password;
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) fail(400, 'كلمة المرور من ٨ إلى ١٢٨ حرفًا.');
    if (path === '/api/admin/login') {
      if (!secret || secret.length < 12 || !secureEqual(password, secret)) fail(401, 'بيانات الدخول غير صحيحة.');
      signIn(req, res, null);
      return send(res, { admin: true });
    }
    if (!/^[a-z0-9._-]{3,32}$/.test(username)) fail(400, 'اسم المستخدم من ٣ إلى ٣٢ حرفًا إنجليزيًا أو رقمًا.');
    if (path === '/api/register') {
      const name = typeof payload.name === 'string' ? payload.name.trim() : '';
      if (name.length < 2 || name.length > 70) fail(400, 'اكتب اسمًا من حرفين إلى ٧٠ حرفًا.');
      const id = randomUUID();
      const salt = randomBytes(16).toString('hex');
      const key = (await scrypt(password, salt, 32)).toString('hex');
      const saved = db.prepare('INSERT INTO students VALUES (?,?,?,?,?) ON CONFLICT(username) DO NOTHING')
        .run(id, name, username, key, salt);
      if (!saved.changes) fail(409, 'اسم المستخدم موجود بالفعل.');
      signIn(req, res, id);
      return send(res, { name });
    }
    const student = db.prepare('SELECT * FROM students WHERE username=?').get(username);
    const key = (await scrypt(password, student?.salt || 'exam-login-fallback-salt', 32)).toString('hex');
    if (!student || !secureEqual(student.hash, key)) fail(401, 'بيانات الدخول غير صحيحة.');
    signIn(req, res, student.id);
    return send(res, { name: student.name });
  }
  if (method === 'POST' && path === '/api/logout') {
    if (session) db.prepare('DELETE FROM sessions WHERE hash=?').run(session.hash);
    setCookie(req, res, '', 0);
    return send(res, { ok: true });
  }
  if (method === 'GET' && path === '/api/exams') return send(res, exams.map(examSummary));
  const [, examId, action] = path.match(/^\/api\/exams\/(exam-\d\d)(?:\/(submit))?$/) || [];
  if (examId && byId.has(examId)) {
    if (!session?.student) fail(401,'سجّل دخولك كطالب.');
    const exam = byId.get(examId);
    if (method === 'GET' && !action) return send(res, { ...examSummary(exam), questions: exam.questions.map(
      ({id,n,group,kind,choices,rows,text,page,points}) => ({id,n,group:labels[group],kind,choices,rows,text,page,points})) });
    if (method === 'POST' && action) return submit(req, res, session.student, exam);
  }
  if (method === 'GET' && path === '/api/attempts') {
    if (!session?.student) fail(401,'سجّل دخولك كطالب.');
    return send(res, db.prepare('SELECT id,exam,time,score,max,pending FROM attempts WHERE student=? ORDER BY time DESC').all(session.student)
      .map(item => ({ ...item, title: byId.get(item.exam)?.title })));
  }
  const attemptId = path.match(/^\/api\/(?:admin\/)?attempts\/([0-9a-f-]{36})$/)?.[1];
  if (path.startsWith('/api/admin/')) {
    if (!session || session.student !== null) fail(403,'لوحة الإدارة خاصة بالأدمن.');
    if (method === 'GET' && path === '/api/admin/students') {
      const students = db.prepare(`SELECT students.id, students.name, students.username, COUNT(attempts.id) AS attempts,
        COUNT(DISTINCT attempts.exam) AS exams, COALESCE(SUM(attempts.pending),0) AS pending
        FROM students LEFT JOIN attempts ON attempts.student=students.id GROUP BY students.id ORDER BY students.name`).all();
      const attempts = db.prepare('SELECT id, student, exam, time, score, max, pending FROM attempts ORDER BY time DESC').all()
        .map(row => ({ ...row, title: byId.get(row.exam)?.title }));
      return send(res, { students, attempts });
    }
    if (attemptId) {
      const row = db.prepare('SELECT * FROM attempts WHERE id=?').get(attemptId);
      if (!row) fail(404,'المحاولة غير موجودة.');
      const exam = byId.get(row.exam);
      if (method === 'GET') {
        const data = resultFor(row, exam);
        for (const item of data.results) item.model = exam.questions.find(question => question.id === item.id).model;
        return send(res, data);
      }
      if (method === 'POST') {
        const { question, score, feedback } = await readJson(req);
        const stored = JSON.parse(row.answers);
        const item = stored.find(answer => answer.id === question);
        if (!item || !Number.isFinite(score) || score < 0 || score > item.points) fail(400,'درجة غير صالحة.');
        item.score = Math.round(score * 100) / 100;
        item.feedback = typeof feedback === 'string' && feedback.trim() ? feedback.trim().slice(0,350) : 'تمت المراجعة بواسطة المدرّس.';
        const next = totals(stored);
        db.prepare('UPDATE attempts SET answers=?, score=?, pending=? WHERE id=?')
          .run(JSON.stringify(stored), next.score, next.pending, row.id);
        return send(res, { ok: true });
      }
    }
  }
  if (method === 'GET' && attemptId && session?.student) {
    const row = db.prepare('SELECT * FROM attempts WHERE id=? AND student=?').get(attemptId, session.student);
    if (row) return send(res, resultFor(row, byId.get(row.exam)));
  }
  fail(404,'الصفحة غير موجودة.');
}

const server = createServer(async (req,res) => {
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  try {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path.startsWith('/api/')) {
      if (req.method === 'POST' && req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site'])) {
        fail(403,'الطلب من عنوان غير مسموح.');
      }
      await api(req,res,path);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') fail(405,'الطريقة غير مسموحة.');
    const file = path === '/' || path === '/admin' ? 'index.html' : path.slice(1);
    if (!/^(?:index\.html|styles\.css|app\.js|character\.webp|reactions\.webp|questions\/exam-\d\d-\d{3}\.webp)$/.test(file)) {
      fail(404,'الصفحة غير موجودة.');
    }
    const src = new URL('public/' + file,root);
    const stats = statSync(src,{ throwIfNoEntry:false });
    if (!stats?.isFile()) fail(404,'الملف غير موجود.');
    res.writeHead(200, { 'Content-Type': mime[file.split('.').pop()], 'Content-Length': stats.size,
      'Cache-Control': file.endsWith('.webp') ? 'public, max-age=3600' : 'no-cache' });
    if (req.method === 'HEAD') return res.end();
    createReadStream(src).pipe(res);
  } catch (error) {
    if (res.headersSent) return;
    const message = error instanceof HttpError ? error.message : 'حصل خطأ. جرّب تاني.';
    if (!(error instanceof HttpError)) console.error(error.name, error.code || '');
    send(res,{ error:message },error instanceof HttpError ? error.status : 500);
  }
});
server.listen(Number(process.env.PORT || 3000),process.env.HOST || '127.0.0.1',() => {
  const address = server.address();
  console.log(`http://${address.address}:${address.port}`);
});
