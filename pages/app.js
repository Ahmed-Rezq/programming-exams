import { API_ORIGIN, PAGES_URL } from './config.js';

const root = document.querySelector('#app');
const nav = document.querySelector('#nav');
const adminPage = location.origin === API_ORIGIN && /^\/admin\/?$/.test(location.pathname);
let session = adminPage ? null : sessionStorage.getItem('programming-exams-session');
function updateSession(value) {
  session = value;
  if (value) sessionStorage.setItem('programming-exams-session', value);
  else sessionStorage.removeItem('programming-exams-session');
}
const format = new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 2 });
const time = new Intl.DateTimeFormat('ar-EG', { dateStyle: 'medium', timeStyle: 'short' });
const n = value => format.format(value);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;',
})[char]);
let user, exams, view = 'home', active, questionIndex, answers, attemptId, unit = 'all', selectedStudent, poll, resultId;
const unitNames = ['تكنولوجيا المعلومات والمجتمع', 'الأمن السيبراني', 'تطبيقات الويب', 'تصميم الويب والوسائط'];
const score = row => `${n(row.score)} / ${n(row.max)}`;
const date = value => time.format(new Date(value));
const art = (id, text, loading = 'eager') => `<img class="question-art" src="${PAGES_URL}questions/${escape(id)}.webp" alt="${escape(text)}" loading="${loading}">`;
const action = (label, name, attrs = '') => `<button class="btn secondary" type="button" data-action="${name}" ${attrs}>${label}</button>`;
const mascot = (pose, style = '') => `<span class="mascot-sprite mascot-${pose} ${style}" aria-hidden="true"></span>`;
let examMode = 'objective';
let revealed = {}, selfMarks = {};
let theme = localStorage.getItem('programming-exams-theme') ||
  (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
document.documentElement.dataset.theme = theme;
function syncThemeToggle() {
  const button = nav.querySelector('[data-action="theme"]');
  button.textContent = theme === 'dark' ? 'الوضع النهاري' : 'الوضع الليلي';
  button.setAttribute('aria-pressed', String(theme === 'dark'));
}

async function api(path, data) {
  const headers = new Headers();
  if (session) headers.set('Authorization', 'Bearer ' + session);
  if (data !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(API_ORIGIN + '/api/' + path, {
    headers, method:data === undefined ? 'GET' : 'POST',
    body:data === undefined ? undefined : JSON.stringify(data),
    credentials:adminPage ? 'same-origin' : 'omit',
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'حصل خطأ.');
  return result;
}
function show(markup) {
  root.innerHTML = markup;
  nav.innerHTML = adminPage
    ? `<a class="btn nav" href="${PAGES_URL}">صفحة الطالب</a><a class="btn nav" href="/signout-with-chatgpt?return_to=%2F">خروج</a>`
    : (user && !user.admin ? '<button class="btn nav" data-action="history">نتائجي</button><button class="btn nav" data-action="account">حسابي</button><button class="btn nav" data-action="logout">خروج</button>' : '<button class="btn nav" data-action="login">دخول الطالب</button>');
  nav.insertAdjacentHTML('afterbegin','<button class="btn nav theme-toggle" type="button" data-action="theme"></button>');
  syncThemeToggle();
}
function showError(error) {
  root.querySelector('.error')?.remove();
  const item = document.createElement('p');
  item.className = 'error';
  item.setAttribute('role','alert');
  item.textContent = error.message;
  (root.querySelector('form') || root).prepend(item);
}
function home() {
  view = 'home';
  const filtered = exams.filter(exam => (exam.mode || 'objective') === examMode &&
    (unit === 'all' || (unit === 'mixed' ? !exam.unit : exam.unit === Number(unit))));
  const questionCount = filtered.reduce((total, exam) => total + exam.count, 0);
  const buttons = [['all','كل الامتحانات'], ...unitNames.map((name,i) => [String(i+1), 'الوحدة ' + n(i+1)]), ['mixed','التراكمي والشامل']];
  show(`<div class="stack more-gap"><section class="hero">
    <div class="hero-copy"><p class="eyebrow">الصف الثاني الثانوي · الترم الأول</p>
      <h1>البرمجة والذكاء الاصطناعي</h1>
      <p class="lead">${user && !user.admin ? 'أهلاً ' + escape(user.name) + '، اختار الامتحان وابدأ الحل.' : 'اختار درسًا أو امتحانًا شاملًا وراجع نتيجتك بعد التسليم.'}</p>
      <a href="#catalog" class="btn">اختار امتحان</a></div>
      <div class="hero-visual">
        <img class="hero-art" src="./assets/exam-mascot-hero.webp" width="760" height="912" alt="" fetchpriority="high">
        <p class="hero-count"><strong>${n(questionCount)}</strong> سؤال في العرض الحالي</p>
      </div>
    </section>
    <section class="stack" id="catalog">
      <div class="row spread"><h2>بنك الامتحانات</h2><span class="muted">${n(filtered.length)} امتحان</span></div>
      <div class="exam-modes" role="group" aria-label="نوع الامتحان">
        <button type="button" class="mode-card" data-action="mode" data-id="objective" aria-pressed="${examMode==='objective'}"><span><strong>الأسئلة الموضوعية</strong><small>اختيار من متعدد، صح وغلط، وتوصيل</small></span>${mascot(2,'mode-art')}</button>
        <button type="button" class="mode-card" data-action="mode" data-id="essay" aria-pressed="${examMode==='essay'}"><span><strong>الأسئلة المقالية</strong><small>اكتب إجابتك وقارنها بنموذج الكتاب</small></span>${mascot(5,'mode-art')}</button>
      </div>
      <div class="filters" aria-label="تصفية حسب الوحدة">${buttons.map(([key,label]) => `<button class="btn secondary filter" data-action="filter" data-id="${key}" aria-pressed="${key === unit}">${label}</button>`).join('')}</div>
      <div class="catalog">${filtered.map((exam,i) => `<button type="button" class="card exam-card" data-action="exam" data-id="${exam.id}">
        <span class="card-copy">
        <small class="tag">${exam.lesson ? 'الدرس ' + escape(exam.lesson) : exam.unit ? 'امتحان الوحدة' : 'امتحان شامل أو تراكمي'}</small>
        <strong>${escape(exam.title)}</strong>
        <span class="exam-count"><strong>${n(exam.count)}</strong> سؤال</span></span>
        ${mascot((i*5 + (examMode==='essay' ? 1 : 4))%12,'card-art')}
      </button>`).join('')}</div>
    </section></div>`);
}
let nextExam;
const codeInput = label => `<label>${label}<input name="accessCode" dir="ltr" required maxlength="24"
  autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="XXXX-XXXX"></label>`;
const codeDisplay = code => `<div class="row"><strong>كود الدخول</strong>
  <output class="question-points" dir="ltr" data-access-code>${escape(code)}</output>
  ${action('نسخ الكود','copy-access-code')}<span role="status" data-copy-status></span></div>`;
function login(mode) {
  view = mode;
  const registration = mode === 'register';
  show(`<section class="card form-card stack"><h2>${registration ? 'حساب طالب جديد' : 'دخول الطالب'}</h2>
    <form class="stack" data-form="${registration ? 'register-code' : 'login-code'}">
    ${registration ? '<label>اسمك<input name="name" autocomplete="name" required minlength="2" maxlength="70"></label>' : codeInput('كود الدخول')}
    <button class="btn" type="submit">${registration ? 'إنشاء الحساب' : 'دخول'}</button>
    </form>
    ${action(registration ? 'عندي حساب' : 'إنشاء حساب',registration ? 'login' : 'register')}
    </section>`);
}
async function continueAfterLogin() {
  if(nextExam) { const id=nextExam; nextExam=null; await openExam(id); }
  else home();
}
async function openExam(id) {
  if (!user || user.admin) { nextExam = id; login('login'); return; }
  if (active?.id === id) { question(); return; }
  if (active && Object.keys(answers).length && !confirm('بدء امتحان آخر هيمسح إجابات المحاولة الحالية. تكمل؟')) return;
  active = await api('exams/' + id);
  questionIndex = 0;
  answers = {};
  revealed = {};
  selfMarks = {};
  attemptId = crypto.randomUUID();
  question();
  window.scrollTo(0,0);
}
const selfOptions = [['full','إجابتي صحيحة'],['partial','صحيحة جزئيًا'],['none','إجابتي غير صحيحة']];
function essayControls(q,answer) {
  const model = revealed[q.id];
  return `<label>إجابتك<textarea id="essay" rows="5" maxlength="3000" placeholder="اكتب الإجابة بأسلوبك" ${model ? 'readonly' : ''}>${escape(answer)}</textarea></label>
    ${model ? `<div class="model" tabindex="-1" id="essay-model"><strong>الإجابة النموذجية من الكتاب · صفحة ${n(model.answerPage)}</strong><div>${escape(model.model)}</div></div>
    <fieldset class="self-assessment"><legend>قارن إجابتك بنموذج الكتاب وحدد درجتك</legend><div class="row">
      ${selfOptions.map(([key,label])=>`<button class="btn secondary option" type="button" data-action="self-mark" data-id="${key}" aria-pressed="${selfMarks[q.id]===key}">${label}</button>`).join('')}
    </div></fieldset>` : `<button class="btn" type="button" data-action="reveal" ${String(answer || '').trim() ? '' : 'disabled'}>صحح إجابتك</button>`}`;
}
function question() {
  view = 'question';
  const q = active.questions[questionIndex];
  const selected = answers[q.id];
  const filled = Object.values(answers).filter(value => Array.isArray(value) ? value.some(Boolean) : String(value || '').trim()).length;
  let controls;
  if (q.kind === 'essay') {
    controls = essayControls(q,selected);
  } else if (q.kind === 'match') {
    controls = `<div class="match-fields">${Array.from({length:q.rows},(_,i) => `<label>البند ${n(i+1)}
      <select data-match="${i}"><option value="">اختار حرف</option>${q.choices.map(ch=>`<option ${selected?.[i]===ch ? 'selected' : ''}>${escape(ch)}</option>`).join('')}</select></label>`).join('')}</div>`;
  } else {
    const opts = q.kind === 'tf' ? [['true','صح'],['false','غلط']] : q.choices.map(value => [value,value]);
    controls = `<div class="row" role="group" aria-label="اختار إجابتك">${opts.map(([v,label]) => `<button class="btn secondary option" type="button" data-answer="${escape(v)}" aria-pressed="${selected===v}">${escape(label)}</button>`).join('')}</div>`;
  }
  show(`<div class="stack"><header class="exam-header stack">
    <div class="row spread"><h1>${escape(active.title)}</h1>${action('الامتحانات','home')}</div>
    <div class="row spread">
      <div class="row"><span class="muted">سؤال ${n(questionIndex+1)} من ${n(active.count)}</span><strong class="question-points">درجة السؤال ${n(q.points)}</strong></div>
      <span class="muted" id="question-progress">${active.mode==='essay' ? 'صححت ' + n(Object.keys(selfMarks).length) : 'جاوبت ' + n(filled)}</span>
    </div>
    <progress max="${active.count}" value="${questionIndex+1}" aria-label="موقعك في الامتحان"></progress>
    </header>
    <div class="exam-grid"><section class="card stack">
      <div class="row spread"><span class="tag">${escape(q.group)}</span><small class="muted">صفحة ${n(q.page)}</small></div>
      <a class="question-zoom" href="${PAGES_URL}questions/${escape(q.id)}.webp" target="_blank" rel="noopener" aria-label="افتح السؤال بالحجم الكامل">${art(q.id,q.text)}<small>تكبير السؤال</small></a>${controls}
      </section><aside aria-hidden="true">${mascot(questionIndex%12,'reaction')}</aside></div>
    <div class="row spread"><div class="row">${questionIndex ? action('السابق','previous') : ''}${questionIndex < active.count-1 ? action('التالي','next') : ''}</div>
      ${action('تسليم الامتحان','submit')}</div></div>`);
}
async function submit(button) {
  if (active.mode==='essay' && Object.keys(selfMarks).length!==active.count) {
    questionIndex = active.questions.findIndex(q=>!selfMarks[q.id]);
    question();
    window.scrollTo(0,0);
    throw new Error('اكتب إجابتك وصحّحها في كل سؤال قبل التسليم.');
  }
  if (!confirm(active.mode==='essay' ? 'تحفظ نتيجة التصحيح الذاتي؟' :
    'تسلّم الامتحان وتعرض النتيجة؟ الأسئلة اللي سبتها هتتحسب من غير درجات.')) return;
  button.disabled = true;
  const data = await api('exams/' + active.id + '/submit', { id:attemptId, answers, selfMarks });
  active = null;
  result(data);
}
function answerText(answer) {
  if (Array.isArray(answer)) return answer.map((value,i) => n(i+1) + ' ← ' + (value || '—')).join(' · ');
  return answer === 'true' ? 'صح' : answer === 'false' ? 'غلط' : answer || 'بدون إجابة';
}
function result(row, admin = false, polling = false) {
  view = admin ? 'admin-result' : 'result';
  resultId = row.id;
  root.dataset.pending = row.pending;
  const expanded = new Set(polling ? [...root.querySelectorAll('details[open]')].map(el=>el.dataset.id) : []);
  const renderReview = (item,i) => `<details class="review" data-id="${item.id}" ${expanded.has(item.id) ? 'open' : ''}>
    <summary>سؤال ${n(i+1)} · ${item.score === null ? 'قيد المراجعة' : n(item.score) + ' / ' + n(item.points)}</summary>
    <div class="stack review-content">${art(item.id,'السؤال ' + n(i+1),'lazy')}
    <p><strong>الإجابة</strong> ${escape(answerText(item.answer))}</p>
    <p>${escape(item.feedback)}</p>
    ${item.model ? `<div class="model"><strong>من نموذج الإجابة · صفحة ${n(item.answerPage)}</strong><br>${escape(item.model)}</div>` : ''}
    ${admin ? `<form class="row" data-form="mark" data-id="${item.id}"><label>الدرجة<input type="number" name="score" min="0" max="${item.points}" step="0.01" value="${item.score ?? ''}" required></label><button class="btn" type="submit">حفظ</button></form>` : ''}
    </div></details>`;
  show(`<div class="stack more-gap"><section class="card stack"><div class="row spread"><h2>${escape(row.exam.title)}</h2>
    ${action(admin ? 'رجوع للوحة التحكم' : 'نتائجي','history')}</div>
    <p class="result-number">${score(row)}</p>
    <p class="muted">${date(row.date)}</p>
    ${row.pending ? `<p class="notice">دي الدرجة الحالية. فيه ${n(row.pending)} إجابة قيد مراجعة المدرّس.</p>` : `<p>${row.exam.mode==='essay' ? 'نتيجة التصحيح الذاتي' : 'النتيجة النهائية'}</p>`}
    </section><section class="stack"><h2>مراجعة الإجابات</h2>${row.results.map(renderReview).join('')}</section></div>`);
  if (!admin && row.pending && !polling) startPolling(row.id);
}
function startPolling(id) {
  let remaining = 50;
  clearInterval(poll);
  poll = setInterval(async () => {
    if (view !== 'result' || resultId !== id || !remaining--) return clearInterval(poll);
    try {
      const latest = await api('attempts/'+id);
      if (view !== 'result' || resultId !== id) return;
      const shown = Number(root.dataset.pending);
      if (shown !== latest.pending) {
        root.dataset.pending = latest.pending;
        result(latest,false,true);
      }
      if (!latest.pending) clearInterval(poll);
    } catch { clearInterval(poll); }
  },5000);
}
function attemptTable(rows, admin = false) {
  if (!rows.length) return '<p class="muted">لسه مفيش محاولات.</p>';
  return `<div class="card table-card"><table><thead><tr><th>الامتحان</th><th>الدرجة</th><th>تاريخ الحل</th><th></th></tr></thead><tbody>
    ${rows.map(row=>`<tr><td>${escape(row.title)}${row.mode==='essay' ? ' · مقالي' : ''}</td><td>${score(row)}${row.pending ? ' · قيد المراجعة' : ''}</td><td>${date(row.time)}</td>
      <td>${action(admin ? 'مراجعة' : 'تفاصيل','result',`data-id="${row.id}"`)}</td></tr>`).join('')}</tbody></table></div>`;
}
async function history() {
  clearInterval(poll);
  if (adminPage) { await dashboard(); return; }
  view='history';
  const rows = await api('attempts');
  show(`<div class="stack"><div class="row spread"><h2>نتائجي</h2>${action('الامتحانات','home')}</div>
    <p class="muted">${n(rows.length)} محاولة · ${n(new Set(rows.map(row=>row.exam)).size)} امتحان مختلف</p>${attemptTable(rows)}</div>`);
}
async function account() {
  clearInterval(poll);
  view='account';
  const profile=user;
  const code=profile.authMethod==='code' ? await api('account/access-code') : null;
  if(view!=='account' || user!==profile) return;
  show(`<section class="card form-card stack"><div class="row spread"><h2>حسابي</h2>${action('الامتحانات','home')}</div>
    <dl class="student-details">
      <div><dt>الاسم</dt><dd>${escape(user.name)}</dd></div>
      <div><dt>معرّف الحساب</dt><dd><bdi>${escape(user.username)}</bdi></dd></div>
    </dl>
    ${code ? codeDisplay(code.accessCode) : '<p class="muted">الحساب مسجّل بنظام الدخول القديم.</p>'}
    <div><button class="btn danger-outline" type="button" data-action="confirm-account-delete">حذف حسابي</button></div>
  </section>`);
}
function confirmAccountDelete(student) {
  const admin = Boolean(student);
  view='confirm-delete';
  show(`<section class="card form-card stack"><h2>${admin ? 'حذف حساب الطالب' : 'حذف حسابي'}</h2>
    ${admin ? `<p><strong>${escape(student.name)}</strong> · <bdi>${escape(student.username)}</bdi></p>` : ''}
    <p class="notice">الحذف نهائي وبيمسح الحساب وكل المحاولات والدرجات المحفوظة.</p>
    <form class="stack" data-form="${admin ? 'delete-student' : 'delete-account'}" ${admin ? `data-id="${student.id}"` : ''}>
      ${admin
        ? '<label>اكتب معرّف الحساب للتأكيد<input name="username" dir="ltr" required minlength="3" maxlength="32" autocomplete="off"></label>'
        : codeInput('كود الدخول للتأكيد')}
      <div class="row"><button class="btn danger" type="submit">حذف نهائي</button>
      ${action('إلغاء',admin ? 'history' : 'account')}</div>
    </form>
  </section>`);
}
function confirmReissueCode(student) {
  view='confirm-reissue';
  show(`<section class="card form-card stack"><h2>إصدار كود دخول جديد</h2>
    <p><strong>${escape(student.name)}</strong> · <bdi>${escape(student.username)}</bdi></p>
    <p class="notice">بعد إصدار الكود الجديد، هتنتهي جلسات دخول الطالب وهيستخدم الكود الجديد في المرة الجاية.</p>
    <form class="stack" data-form="reissue-code" data-id="${student.id}">
      <label>اكتب معرّف الحساب للتأكيد<input name="username" dir="ltr" required minlength="3" maxlength="32" autocomplete="off"></label>
      <div class="row"><button class="btn" type="submit">إصدار الكود</button>${action('إلغاء','history')}</div>
    </form>
  </section>`);
}
let selectedStudentDetails;
async function dashboard() {
  view='dashboard';
  const { students, attempts } = await api('admin/students');
  const student = students.find(row=>row.id===selectedStudent);
  const code = student?.authMethod==='code' ? await api('admin/students/'+student.id+'/access-code') : null;
  if(view!=='dashboard' || (student && selectedStudent!==student.id)) return;
  selectedStudentDetails = student;
  show(`<div class="stack more-gap"><div class="row spread"><h1>لوحة التحكم</h1><p class="muted">${n(students.length)} طالب · ${n(attempts.length)} محاولة</p></div>
    ${students.length ? `<div class="card table-card"><table><thead><tr><th>الطالب</th><th>معرّف الحساب</th><th>طريقة الدخول</th><th>المحاولات</th><th>امتحانات مختلفة</th><th>آخر محاولة</th><th>إجابات للمراجعة</th></tr></thead><tbody>
      ${students.map(row=>`<tr><td>${action(escape(row.name),'student',`data-id="${row.id}"`)}</td><td><bdi>${escape(row.username)}</bdi></td><td>${row.authMethod==='code' ? 'كود دخول' : 'باسورد قديم'}</td><td>${n(row.attempts)}</td><td>${n(row.exams)}</td><td>${row.lastAttempt ? date(row.lastAttempt) : '—'}</td><td>${n(row.pending)}</td></tr>`).join('')}
      </tbody></table></div>` : '<p class="card">لسه مفيش طلاب مسجلين.</p>'}
    ${student ? `<section class="card stack"><h2>${escape(student.name)}</h2><dl class="student-details">
      <div><dt>معرّف الحساب</dt><dd><bdi>${escape(student.username)}</bdi></dd></div>
      <div><dt>المحاولات</dt><dd>${n(student.attempts)}</dd></div>
      <div><dt>امتحانات مختلفة</dt><dd>${n(student.exams)}</dd></div>
      <div><dt>آخر محاولة</dt><dd>${student.lastAttempt ? date(student.lastAttempt) : '—'}</dd></div>
      <div><dt>إجابات للمراجعة</dt><dd>${n(student.pending)}</dd></div>
    </dl>${code ? codeDisplay(code.accessCode) : '<p class="muted">حساب باسورد قديم</p>'}
    <div class="row">${action('إصدار كود جديد','confirm-reissue-code')}<button class="btn danger-outline" type="button" data-action="confirm-student-delete">حذف حساب الطالب</button></div></section>` : ''}
    <section class="stack"><div class="row spread"><h2>${student ? 'محاولات ' + escape(student.name) : 'كل المحاولات'}</h2>${student ? action('عرض الكل','student') : ''}</div>
    ${attemptTable(student ? attempts.filter(row=>row.student===student.id) : attempts,true)}</section></div>`);
}
document.addEventListener('click', async event => {
  const button=event.target.closest('button');
  if (!button || (button.form && button.type === 'submit')) return;
  try {
    if (button.dataset.answer && active) {
      answers[active.questions[questionIndex].id] = button.dataset.answer;
      root.querySelectorAll('[data-answer]').forEach(el=>el.setAttribute('aria-pressed', String(el===button)));
      return;
    }
    const {action: name, id}=button.dataset;
    if (name==='theme') {
      theme = theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = theme;
      localStorage.setItem('programming-exams-theme',theme);
      syncThemeToggle();
    }
    if (name==='home') home();
    if (name==='mode') {
      examMode=id;
      home();
      root.querySelector('[data-action="mode"][aria-pressed="true"]').focus();
    }
    if (name==='filter') { unit=id; home(); document.querySelector('#catalog').scrollIntoView({block:'start'}); root.querySelector('[aria-pressed="true"]')?.focus({preventScroll:true}); }
    if (name==='login' || name==='register') login(name);
    if (name==='exam') await openExam(id);
    if (name==='history') await history();
    if (name==='account' && !adminPage && user) await account();
    if (name==='continue-login') await continueAfterLogin();
    if (name==='confirm-reissue-code' && adminPage && selectedStudentDetails) confirmReissueCode(selectedStudentDetails);
    if (name==='copy-access-code') {
      const codeRow=button.parentElement;
      const output=codeRow.querySelector('[data-access-code]');
      const status=codeRow.querySelector('[data-copy-status]');
      try {
        await navigator.clipboard.writeText(output.textContent);
        status.textContent='تم النسخ';
      } catch {
        status.textContent='حدّد الكود وانسخه يدويًا';
      }
    }
    if (name==='confirm-account-delete' && !adminPage && user) confirmAccountDelete();
    if (name==='confirm-student-delete' && adminPage && selectedStudentDetails) confirmAccountDelete(selectedStudentDetails);
    if (name==='logout') {
      await api('logout', {});
      updateSession(null); user=null; active=null; clearInterval(poll);
      home();
    }
    if (name==='previous' || name==='next') { questionIndex += name==='next' ? 1 : -1; question(); window.scrollTo(0,0); }
    if (name==='submit') await submit(button);
    if (name==='reveal' && active?.mode==='essay') {
      const exam = active;
      const q = exam.questions[questionIndex];
      const answer = answers[q.id];
      if (!String(answer || '').trim()) return;
      const textarea = root.querySelector('#essay');
      button.disabled = true;
      textarea.readOnly = true;
      try {
        const model = await api('exams/' + exam.id + '/reveal', {question:q.id,answer});
        if (active!==exam) return;
        revealed[q.id] = model;
        if (view==='question' && active.questions[questionIndex]===q) {
          question();
          root.querySelector('#essay-model').focus();
        }
      } finally {
        if (textarea.isConnected) textarea.readOnly = false;
      }
    }
    if (name==='self-mark' && active?.mode==='essay') {
      const q = active.questions[questionIndex];
      if (!revealed[q.id]) return;
      selfMarks[q.id] = id;
      root.querySelectorAll('[data-action="self-mark"]').forEach(el=>el.setAttribute('aria-pressed', String(el===button)));
      root.querySelector('#question-progress').textContent = 'صححت ' + n(Object.keys(selfMarks).length);
    }
    if (name==='student') { selectedStudent=id; await dashboard(); }
    if (name==='result') result(await api((adminPage ? 'admin/' : '') + 'attempts/'+id),adminPage);
  } catch(error) { button.disabled=false; showError(error); }
});
root.addEventListener('input',event=>{
  if (!active || view!=='question') return;
  const q=active.questions[questionIndex];
  if (event.target.id==='essay') {
    answers[q.id]=event.target.value;
    const reveal = root.querySelector('[data-action="reveal"]');
    if (reveal) reveal.disabled = !event.target.value.trim();
  }
  if (event.target.dataset.match !== undefined) {
    answers[q.id] ||= Array(q.rows).fill(null);
    answers[q.id][Number(event.target.dataset.match)] = event.target.value || null;
  }
});
root.addEventListener('submit', async event=>{
  event.preventDefault();
  const form=event.target;
  const mode=form.dataset.form;
  const data=Object.fromEntries(new FormData(form));
  const button=form.querySelector('button[type=submit]');
  button.disabled=true;
  try {
    if (mode==='delete-account') {
      await api('account/delete',{accessCode:data.accessCode,confirm:true});
      updateSession(null);
      user=null;
      active=null;
      answers={};
      revealed={};
      selfMarks={};
      nextExam=null;
      resultId=null;
      clearInterval(poll);
      home();
      root.insertAdjacentHTML('afterbegin','<p class="notice" role="status">تم حذف حسابك ومحاولاتك.</p>');
      return;
    }
    if (mode==='delete-student') {
      await api('admin/students/'+form.dataset.id+'/delete',{username:data.username});
      selectedStudent=null;
      await dashboard();
      root.insertAdjacentHTML('afterbegin','<p class="notice" role="status">تم حذف حساب الطالب ومحاولاته.</p>');
      return;
    }
    if (mode==='reissue-code') {
      const changed=await api('admin/students/'+form.dataset.id+'/access-code',{username:data.username});
      view='issued-code';
      show(`<section class="card form-card stack"><h2>الكود الجديد</h2><p>${escape(changed.name)}</p>
        ${codeDisplay(changed.accessCode)}${action('الرجوع للطالب','history')}</section>`);
      return;
    }
    if (mode==='mark') {
      await api('admin/attempts/'+resultId,{question:form.dataset.id,score:Number(data.score)});
      result(await api('admin/attempts/'+resultId),true,true);
      return;
    }
    const signed=await api(mode,data);
    const {accessCode,token,...profile}=signed;
    user=profile;
    updateSession(token);
    if (mode==='register-code') {
      view='issued-code';
      show(`<section class="card form-card stack"><h2>حسابك جاهز يا ${escape(user.name)}</h2>
        <p>احتفظ بالكود عشان تقدر تدخل بيه من أي جهاز.</p>
        ${codeDisplay(accessCode)}${action('متابعة','continue-login')}</section>`);
      return;
    }
    await continueAfterLogin();
  } catch(error) { button.disabled=false; showError(error); }
});
try {
  [user,exams]=await Promise.all([api('me'),adminPage ? [] : api('exams')]);
  if (adminPage) {
    if (!user?.admin) throw new Error('لوحة الإدارة خاصة بالأدمن.');
    await dashboard();
  } else {
    if (!user) updateSession(null);
    home();
  }
} catch(error) { showError(error); }
