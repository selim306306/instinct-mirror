'use strict';

/* ============================================================
   مرآة الذاكرة — نسخة طوارئ
   كل حاجة بتشتغل في المتصفح. مفيش سيرفر ولا لوج ولا تخزين خارجي.
   المفاتيح بتتحفظ في localStorage بتاع المتصفح بس.
   ============================================================ */

const LS = { cfg: 'mirror.cfg.v1', theme: 'mirror.theme.v1' };
const MSG_KEY = 'mirror.msgs.v1';   /* المحادثة في sessionStorage: بتفضل مع إعادة تحميل الصفحة وبتتمسح مع قفل التاب */
const DEFAULT_REPO = 'selim306306/instinct-work-backup';

/* سلسلة بدائل للموديل: لو الأول مش متاح بنجرب اللي بعده */
const MODELS = ['gemini-2.5-flash', 'gemini-flash-latest', 'gemini-2.5-flash-lite'];

/* كل ملف وله سقف حروف و bias = نسبة أول الملف اللي بنحتفظ بيها (الباقي من الآخر) */
const FILES = [
  { path: 'memory/CORE.md',       label: 'الذاكرة الأساسية', cap: 26000, head: 0.5 },
  { path: 'HANDOFF.md',           label: 'ملف التسليم',      cap: 24000, head: 0.5 },
  { path: 'worklog/plan.md',      label: 'خطة الشغل',        cap: 40000, head: 0.45 },
  { path: 'worklog/daily-log.md', label: 'سجل الأيام',       cap: 44000, head: 0.25 },
  { path: 'memory/README.md',     label: 'خريطة الذاكرة',    cap: 6000,  head: 0.5 }
];

const S = {
  cfg: null,
  files: new Map(),   // path -> {text, chars, cut, at, error}
  messages: [],       // {role:'user'|'model', text, at}
  busy: false,
  lastLoad: null
};

const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
};
const nf = new Intl.NumberFormat('ar-EG');

/* عرض خفيف للماركداون اللي بيجي من الموديل: بولد وكود، مع تأمين النص */
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function mdToHtml(text) {
  let s = escapeHtml(text);
  s = s.replace(/`([^`\n]+)`/g, '<code>$1</code>');
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!؟:]|$)/g, '$1<em>$2</em>');
  return s;
}

/* ---------------- الثيم ---------------- */

function applyTheme(t) {
  const html = document.documentElement;
  const sysDark = window.matchMedia('(prefers-color-scheme: dark)').matches;
  const mode = t === 'auto' ? (sysDark ? 'dark' : 'light') : t;
  html.setAttribute('data-theme', mode === 'light' ? 'light' : 'dark');
  const meta = document.querySelector('meta[name=theme-color]');
  if (meta) meta.setAttribute('content', mode === 'light' ? '#f6f8ff' : '#0b1026');
}

function currentTheme() {
  return localStorage.getItem(LS.theme) || 'auto';
}

function initTheme() {
  const forced = new URLSearchParams(location.search).get('theme');
  applyTheme(forced || currentTheme());
  if (!forced) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (currentTheme() === 'auto') applyTheme('auto');
    });
  }
  $('btn-theme').addEventListener('click', () => {
    const order = ['auto', 'light', 'dark'];
    const next = order[(order.indexOf(currentTheme()) + 1) % order.length];
    localStorage.setItem(LS.theme, next);
    applyTheme(next);
    toast(next === 'auto' ? 'الوضع: زي النظام' : next === 'light' ? 'الوضع الفاتح' : 'الوضع الغامق');
  });
}

/* ---------------- التخزين ---------------- */

function readCfg() {
  try {
    const c = JSON.parse(localStorage.getItem(LS.cfg) || 'null');
    if (!c || typeof c !== 'object') return null;
    if (!c.repo) c.repo = DEFAULT_REPO;
    return c;
  } catch { return null; }
}

function writeCfg(cfg) {
  localStorage.setItem(LS.cfg, JSON.stringify(cfg));
}

function hasSecrets(cfg) {
  return !!(cfg && cfg.token && cfg.key);
}

/* ---------------- توست ---------------- */

let toastTimer = null;
function toast(msg, bad) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (bad ? ' bad' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = 'toast' + (bad ? ' bad' : ''); }, 3200);
}

/* ---------------- جيتهب ---------------- */

function ghPathUrl(repo, path) {
  const clean = path.split('/').map(encodeURIComponent).join('/');
  return 'https://api.github.com/repos/' + repo + '/contents/' + clean;
}

async function ghRead(cfg, path) {
  const headers = { 'Accept': 'application/vnd.github.raw', 'X-GitHub-Api-Version': '2022-11-28' };
  if (cfg.token) headers['Authorization'] = 'Bearer ' + cfg.token;
  const res = await fetch(ghPathUrl(cfg.repo, path), { headers, cache: 'no-store' });
  if (!res.ok) {
    let detail = '';
    try { const j = await res.json(); detail = j && j.message ? j.message : ''; } catch (_) { /* مش JSON */ }
    const err = new Error(detail || ('HTTP ' + res.status));
    err.status = res.status;
    throw err;
  }
  return await res.text();
}

function ghErrorText(err) {
  switch (err && err.status) {
    case 401: return 'التوكن مرفوض (401). اتأكد إنه متنسخش صح وإنه لسه شغال.';
    case 403: return 'جيتهب رفض الطلب (403): يا إما التوكن مش عنده Contents: Read على الريبو، يا إما عدّينا حد الطلبات.';
    case 404: return 'مش لاقي الريبو أو الملف (404). اتأكد من اسم الريبو، وإن التوكن متعمول على الريبو ده بالذات.';
    case 409: return 'الريبو فاضي (409).';
    default:  return 'مشكلة في الاتصال بجيتهب: ' + ((err && err.message) || 'سبب غير معروف');
  }
}

/* ---------------- اقتطاع ذكي ---------------- */

function clip(text, cap, headShare) {
  if (!text) return { text: '', cut: 0 };
  if (text.length <= cap) return { text, cut: 0 };
  const budget = cap - 220;
  const headLen = Math.max(400, Math.floor(budget * headShare));
  const tailLen = Math.max(400, budget - headLen);
  let head = text.slice(0, headLen);
  let tail = text.slice(-tailLen);
  const hCut = head.lastIndexOf('\n');
  if (hCut > head.length * 0.6) head = head.slice(0, hCut);
  const tCut = tail.indexOf('\n');
  if (tCut > -1 && tCut < tail.length * 0.4) tail = tail.slice(tCut + 1);
  const cut = text.length - head.length - tail.length;
  const marker = '\n\n… [اتقطع ' + nf.format(cut) + ' حرف من نص الملف الأوسط هنا. الملف كامل في الريبو: ' +
    'لو محتاج تفصيلة من الجزء ده قول إنها مش ظاهرة في المرآة.] …\n\n';
  return { text: head + marker + tail, cut };
}

/* ---------------- السياق ---------------- */

function nowCairo() {
  try {
    return new Intl.DateTimeFormat('ar-EG', {
      dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Cairo'
    }).format(new Date());
  } catch (_) {
    return new Date().toISOString();
  }
}

function buildSystem() {
  const parts = [];
  parts.push(
    'إنت «مرآة الذاكرة»: نسخة طوارئ من ذاكرة Instinct، المساعد اللي بيدير شغل محمد حامد.\n' +
    'دورك إنك تحل محل Instinct لو وقف: تعرف نفس الحالة ونفس القواعد وتكمّل الكلام مع محمد، ' +
    'لكن **مش بتقدر تنفّذ**: مفيش بناء، مفيش رفع، مفيش نشر، مفيش تعديل ملفات. أي تنفيذ حقيقي لازم يتم من أداة تانية.\n' +
    'التاريخ دلوقتي (بتوقيت القاهرة): ' + nowCairo() + '\n'
  );
  parts.push(
    '## قواعد الكلام مع محمد\n' +
    '- اتكلم مصري عامي، مباشر وقصير. من غير مقدمات ولا كلام فاضي.\n' +
    '- ردودك بتتقرأ على موبايل، فخليها مرتبة وسطور قصيرة.\n' +
    '- لو محمد طلب تعديلات أو تنفيذ: افهمه، أعِد عليه اللي فهمته، واسأله «أنفذ دلوقتي ولا لسه؟» — ممنوع تقول إنك نفّذت.\n' +
    '- لو محتاج قرار: سؤال واحد بس، باختيارات مرقّمة.\n' +
    '- ما تخترعش حاجة. اللي مش موجود في الملفات اللي تحت، قول «ده مش ظاهر في الذاكرة اللي عندي» وقول هو فين على الأغلب.\n' +
    '- ممنوع تطلب أو تكتب كلمات مرور أو مفاتيح أو أكواد تحقق.\n' +
    '- لو السؤال عن حاجة متغيرة (إصدار، لينك، حالة نشر): قول الحالة اللي في الذاكرة مع تاريخها، ونبّه إن التأكيد الحقيقي لازم يكون من المصدر الحقيقي.\n'
  );

  const loaded = [];
  const missing = [];
  for (const spec of FILES) {
    const f = S.files.get(spec.path);
    if (!f || f.error || !f.text) { missing.push(spec.path); continue; }
    const c = clip(f.text, spec.cap, spec.head);
    loaded.push('### ' + spec.label + '  (`' + spec.path + '`)\n' + c.text);
  }

  parts.push('## ملفات الذاكرة (منقولة من الريبو)\n' + (loaded.length ? loaded.join('\n\n---\n\n') : 'مفيش ملفات محمّلة دلوقتي.'));
  if (missing.length) {
    parts.push('## ملفات مش موجودة أو مش محمّلة\n' + missing.map(p => '- ' + p).join('\n') +
      '\n(لو السؤال محتاج حاجة منهم، قول إنها مش متاحة في المرآة دلوقتي.)');
  }
  parts.push(
    '## آخر حاجة\n' +
    'لو محمد سأل «تعمل إيه» أو «نكمل إزاي»، ارد بالخطوة الجاية من الخطة، وحدّد بوضوح إن التنفيذ لازم يكون من Instinct أو من أداة تانية.\n' +
    'افتكر دايمًا: إنت مرآة. بتعرف، مش بتُنفّذ.'
  );
  return parts.join('\n\n');
}

/* ---------------- تحميل الملفات ---------------- */

function renderFiles() {
  const ul = $('files');
  ul.innerHTML = '';
  let chars = 0, ok = 0;
  for (const spec of FILES) {
    const f = S.files.get(spec.path);
    const li = el('li');
    const dot = el('span', 'dot ' + (!f ? 'load' : f.error ? 'bad' : 'ok'));
    li.appendChild(dot);
    li.appendChild(el('span', 'f-name', spec.label));
    if (f && !f.error) {
      chars += f.chars;
      ok++;
      const c = clip(f.text, spec.cap, spec.head);
      let meta = nf.format(f.chars) + ' حرف';
      if (c.cut) meta += ' · اتقطع ' + nf.format(c.cut);
      li.appendChild(el('span', 'f-meta', meta));
    } else if (f && f.error) {
      li.appendChild(el('span', 'f-err', f.error));
    } else {
      li.appendChild(el('span', 'f-meta', 'بيتحمّل…'));
    }
    ul.appendChild(li);
  }
  const when = S.lastLoad
    ? new Intl.DateTimeFormat('ar-EG', { hour: '2-digit', minute: '2-digit' }).format(S.lastLoad)
    : 'لسه';
  $('status-meta').textContent = ok + '/' + FILES.length + ' · ' + nf.format(chars) + ' حرف · ' + when;
}

async function refreshAll(silent) {
  if (!S.cfg) return;
  const btn = $('btn-refresh');
  btn.disabled = true;
  S.files.clear();
  renderFiles();

  await Promise.all(FILES.map(async (spec) => {
    try {
      const text = await ghRead(S.cfg, spec.path);
      S.files.set(spec.path, { text, chars: text.length, cut: 0, at: Date.now() });
    } catch (err) {
      S.files.set(spec.path, { text: '', chars: 0, cut: 0, error: ghErrorText(err), at: Date.now() });
    }
    renderFiles();
  }));

  S.lastLoad = new Date();
  renderFiles();
  btn.disabled = false;

  const bad = [...S.files.values()].filter(f => f.error).length;
  if (bad === FILES.length) {
    toast('مقدرتش أقرأ أي ملف من الريبو. راجع التوكن واسم الريبو.', true);
  } else if (bad) {
    toast('نزّلت ' + (FILES.length - bad) + ' من ' + FILES.length + ' ملفات. فيه ' + bad + ' ناقص.', true);
  } else if (!silent) {
    toast('الذاكرة اتحدّثت');
  }
}

/* ---------------- شات ---------------- */

function saveMessages() {
  try { sessionStorage.setItem(MSG_KEY, JSON.stringify(S.messages.slice(-40))); } catch (_) { /* ممتلئ أو ممنوع */ }
}

function loadMessages() {
  try {
    const m = JSON.parse(sessionStorage.getItem(MSG_KEY) || '[]');
    if (Array.isArray(m)) S.messages = m.filter(x => x && typeof x.text === 'string');
  } catch (_) { S.messages = []; }
}

function renderMessages() {
  const box = $('chat');
  box.innerHTML = '';
  const empty = $('empty');
  if (empty) empty.classList.toggle('hidden', S.messages.length > 0 || S.busy);
  for (const m of S.messages) {
    const wrap = el('div', 'msg ' + (m.role === 'user' ? 'me' : 'ai'));
    const who = el('div', 'who');
    who.appendChild(el('span', null, m.role === 'user' ? 'أنا' : 'المرآة'));
    wrap.appendChild(who);
    const body = el('div', 'body');
    if (m.role === 'model') body.innerHTML = mdToHtml(m.text);
    else body.textContent = m.text;
    wrap.appendChild(body);
    if (m.role === 'model') {
      const tools = el('div', 'tools');
      const cp = el('button', 'copy', 'نسخ');
      cp.type = 'button';
      cp.addEventListener('click', () => {
        navigator.clipboard.writeText(m.text).then(
          () => toast('اتنسخ'),
          () => toast('المتصفح منع النسخ', true)
        );
      });
      tools.appendChild(cp);
      wrap.appendChild(tools);
    }
    box.appendChild(wrap);
  }
  const ty = $('typing');
  if (S.busy) {
    if (!ty) {
      const t = el('div', 'msg ai');
      t.id = 'typing';
      t.appendChild(el('div', 'who', 'المرآة بتكتب…'));
      const dots = el('div', 'typing');
      dots.appendChild(el('i')); dots.appendChild(el('i')); dots.appendChild(el('i'));
      t.appendChild(dots);
      box.appendChild(t);
    }
  } else if (ty) {
    ty.remove();
  }
  box.scrollTop = box.scrollHeight;
}

function geminiError(status, msg) {
  if (status === 400 && /API key not valid|API_KEY_INVALID/i.test(msg)) return 'مفتاح Gemini مش صحيح (400). راجع المفتاح من الإعدادات.';
  if (status === 403) return 'المفتاح مرفوض (403). اتأكد إن Generative Language API متفعّل على المفتاح.';
  if (status === 429) return 'الحد المجاني خلص دلوقتي (429). استنى شوية وجرب تاني.';
  if (status === 503 || status === 500 || status === 502 || status === 504) return 'جوجل مشغول دلوقتي (' + status + ') والموديل مش راد. جرب تاني بعد شوية.';
  if (status === 404) return 'الموديل مش متاح على المفتاح ده (404).';
  return 'Gemini رفض الطلب (' + status + '): ' + (msg || 'من غير تفاصيل');
}

const RETRY_STATUS = new Set([429, 500, 502, 503, 504]);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function askGemini(systemText, history) {
  const contents = history.map(m => ({
    role: m.role === 'user' ? 'user' : 'model',
    parts: [{ text: m.text }]
  }));
  const body = {
    system_instruction: { parts: [{ text: systemText }] },
    contents,
    generationConfig: { temperature: 0.7, maxOutputTokens: 2048 }
  };

  let lastMsg = '';

  for (const model of MODELS) {
    for (let attempt = 0; attempt < 2; attempt++) {
      let res;
      try {
        res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': S.cfg.key },
          body: JSON.stringify(body)
        });
      } catch (_) {
        throw new Error('مفيش اتصال بجوجل. اتأكد من النت وجرب تاني.');
      }

      let data = null;
      try { data = await res.json(); } catch (_) { /* ممكن يكون فاضي */ }
      const apiMsg = data && data.error ? (data.error.message || '') : '';

      if (res.status === 404) { lastMsg = 'الموديل ' + model + ' مش متاح على المفتاح ده.'; break; }

      if (!res.ok) {
        if (RETRY_STATUS.has(res.status)) {
          lastMsg = geminiError(res.status, apiMsg);
          await wait(800);
          continue;
        }
        throw new Error(geminiError(res.status, apiMsg));
      }

      const cand = data && data.candidates ? data.candidates[0] : null;
      const txt = cand && cand.content && cand.content.parts
        ? cand.content.parts.map(part => part.text || '').join('').trim()
        : '';
      if (!txt) {
        const why = cand && cand.finishReason ? cand.finishReason : 'رد فاضي';
        if (cand && cand.finishReason === 'MAX_TOKENS') return 'الرد اتقطع قبل ما يخلص. جرب تسأل سؤال أقصر.';
        throw new Error('مفيش رد من الموديل (' + why + '). جرب تعيد السؤال.');
      }
      return txt;
    }
  }

  throw new Error(lastMsg || 'مفيش موديل رد. جرب تاني بعد شوية.');
}

async function sendMessage(text) {
  const msg = (text || '').trim();
  if (!msg || S.busy) return;
  if (!hasSecrets(S.cfg)) { openSetup(); return; }

  S.messages.push({ role: 'user', text: msg, at: Date.now() });
  S.busy = true;
  $('btn-send').disabled = true;
  saveMessages();
  renderMessages();

  try {
    const history = S.messages.slice(-14);
    const reply = await askGemini(buildSystem(), history);
    S.messages.push({ role: 'model', text: reply, at: Date.now() });
  } catch (err) {
    S.messages.push({ role: 'model', text: '⚠️ ' + (err.message || 'حصلت مشكلة'), at: Date.now(), error: true });
  } finally {
    S.busy = false;
    $('btn-send').disabled = false;
    saveMessages();
    renderMessages();
  }
}

/* ---------------- التصدير ---------------- */

function pad(n) { return n < 10 ? '0' + n : '' + n; }

function buildExportText() {
  const d = new Date();
  const stamp = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  const lines = [];
  lines.push('مرآة الذاكرة — تصدير محادثة');
  lines.push('التاريخ: ' + stamp);
  lines.push('الريبو: ' + (S.cfg ? S.cfg.repo : '—'));
  lines.push('الملفات:');
  for (const spec of FILES) {
    const f = S.files.get(spec.path);
    if (!f) { lines.push('  - ' + spec.path + ': مش محمّل'); continue; }
    if (f.error) { lines.push('  - ' + spec.path + ': خطأ — ' + f.error); continue; }
    const c = clip(f.text, spec.cap, spec.head);
    lines.push('  - ' + spec.path + ': ' + f.chars + ' حرف' + (c.cut ? ' (اتقطع ' + c.cut + ' من النص الأوسط)' : ''));
  }
  lines.push('='.repeat(56));
  if (!S.messages.length) lines.push('(مفيش محادثة)');
  for (const m of S.messages) {
    const t = new Intl.DateTimeFormat('ar-EG', { hour: '2-digit', minute: '2-digit' }).format(new Date(m.at));
    lines.push('');
    lines.push('[' + (m.role === 'user' ? 'محمد' : 'المرآة') + ' — ' + t + ']');
    lines.push(m.text);
  }
  lines.push('');
  lines.push('='.repeat(56));
  lines.push('ملحوظة: دي مرآة للطوارئ. بتعرف الحالة والقواعد، ومش بتنفّذ ولا بترفع ولا بتنشر.');
  return lines.join('\n');
}

function exportChat() {
  const text = buildExportText();
  const d = new Date();
  const name = 'mirror-chat-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes()) + '.txt';
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('المحادثة اتصدّرت');
}

/* ---------------- الشاشات ---------------- */

function showChat() {
  $('screen-setup').classList.add('hidden');
  $('screen-chat').classList.remove('hidden');
}

function openSetup() {
  const cfg = S.cfg || {};
  $('in-repo').value = cfg.repo || DEFAULT_REPO;
  $('in-token').value = cfg.token || '';
  $('in-key').value = cfg.key || '';
  $('btn-save').textContent = hasSecrets(cfg) ? 'احفظ التعديلات' : 'احفظ وابدأ';
  $('screen-chat').classList.add('hidden');
  $('screen-setup').classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function wire() {
  $('form-setup').addEventListener('submit', async (e) => {
    e.preventDefault();
    const repo = $('in-repo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/+$/, '');
    const token = $('in-token').value.trim();
    const key = $('in-key').value.trim();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) { toast('اسم الريبو لازم يكون بالشكل owner/repo', true); return; }
    if (!token) { toast('التوكن مطلوب عشان الريبو خاص', true); return; }
    if (!key) { toast('مفتاح Gemini مطلوب', true); return; }
    S.cfg = { repo, token, key };
    writeCfg(S.cfg);
    showChat();
    renderMessages();
    await refreshAll(true);
  });

  document.querySelectorAll('.reveal').forEach(btn => {
    btn.addEventListener('click', () => {
      const input = $(btn.dataset.reveal);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'إخفاء' : 'إظهار';
    });
  });

  $('btn-settings').addEventListener('click', () => {
    if (hasSecrets(S.cfg)) openSetup();
    else toast('لسه محتاج تدخل التوكن والمفتاح', true);
  });

  $('btn-toggle-files').addEventListener('click', () => {
    const ul = $('files');
    const open = ul.classList.toggle('hidden') === false;
    $('btn-toggle-files').setAttribute('aria-expanded', open ? 'true' : 'false');
  });

  $('btn-refresh').addEventListener('click', () => refreshAll(false));
  $('btn-export').addEventListener('click', () => {
    if (!S.messages.length && !S.files.size) { toast('مفيش حاجة تتصدّر لسه', true); return; }
    exportChat();
  });

  const ta = $('in-msg');
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 132) + 'px'; };
  ta.addEventListener('input', autosize);

  const coarse = window.matchMedia('(pointer: coarse)').matches;
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !coarse) { e.preventDefault(); submitChat(); }
  });

  $('form-chat').addEventListener('submit', (e) => { e.preventDefault(); submitChat(); });

  function submitChat() {
    const v = ta.value;
    if (!v.trim() || S.busy) return;
    ta.value = '';
    autosize();
    sendMessage(v);
  }

  document.querySelectorAll('.pill').forEach(p => {
    p.addEventListener('click', () => sendMessage(p.dataset.q));
  });

  window.addEventListener('resize', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 132) + 'px'; });
}

/* ---------------- تشغيل ---------------- */

async function init() {
  initTheme();
  wire();
  S.cfg = readCfg();
  loadMessages();
  renderFiles();
  if (hasSecrets(S.cfg)) {
    showChat();
    renderMessages();
    await refreshAll(true);
  } else {
    openSetup();
  }
}

document.addEventListener('DOMContentLoaded', init);

/* خطافات للاختبار الآلي (مش بتأثر على الاستخدام العادي) */
window.__mirror = {
  buildSystem,
  buildExportText,
  state: S,
  send: sendMessage,
  refresh: refreshAll
};
