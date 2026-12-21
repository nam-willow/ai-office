// AI 오피스 — 팀장 듀엣과 AI 팀원들이 일하는 가상 사무실 로컬 서버
// 의존성 없음: node server.js  →  http://localhost:3939
//   모의 실행(구독 사용량 안 씀, data-mock/ 사용): node server.js --mock --port 3940
//
// 멤버 종류
//  - CLI 멤버(듀엣·클로드·챗지피티·제미나이): 서버가 각 회사 공식 CLI(구독 로그인)를 직접 실행한다. API 결제 없음.
//  - 외부 멤버(뮤즈·피클 앱): 초대 링크(/agent/<열쇠>/)로 찾아와 업무를 확인하고 결과를 직접 쓴다.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const argVal = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const MOCK = process.env.MOCK_AI === '1' || argv.includes('--mock');
const ROOT = __dirname;
const PORT = Number(process.env.PORT) || Number(argVal('--port')) || 3939;
const DATA = path.join(ROOT, MOCK ? 'data-mock' : 'data');
const WORK = path.join(ROOT, 'workspace'); // CLI AI들이 실행되는 작업 폴더
const OUT = path.join(ROOT, MOCK ? 'outputs-mock' : 'outputs'); // 결재 완료된 결과물
const ROOMS_DIR = path.join(DATA, 'rooms'); // 지난 카톡방
for (const d of [DATA, WORK, OUT, ROOMS_DIR]) fs.mkdirSync(d, { recursive: true });

const HISTORY_FILE = path.join(DATA, 'chat.json');
const TASKS_FILE = path.join(DATA, 'tasks.json');
const JOBS_FILE = path.join(DATA, 'jobs.json');
const ROOM_FILE = path.join(DATA, 'room.json');
const USAGE_FILE = path.join(DATA, 'usage.json');
const SETTINGS_FILE = path.join(DATA, 'settings.json');
const KEY_FILE = path.join(DATA, 'room-key.txt');
const PUBLIC_URL_FILE = path.join(DATA, 'public-url.txt');
const PENDING_FILE = path.join(DATA, 'pending.json');
const TIMEOUT_MS = 6 * 60 * 1000;
const EXTERNAL_WAIT_MS = (Number(process.env.EXTERNAL_WAIT_MIN) || (MOCK ? 0.5 : 10)) * 60 * 1000;

if (!fs.existsSync(KEY_FILE)) fs.writeFileSync(KEY_FILE, crypto.randomBytes(18).toString('base64url'));
const ROOM_KEY = fs.readFileSync(KEY_FILE, 'utf8').trim();
const publicUrl = () => (process.env.PUBLIC_URL || (fs.existsSync(PUBLIC_URL_FILE) ? fs.readFileSync(PUBLIC_URL_FILE, 'utf8') : '')).trim().replace(/\/$/, '');
const readJson = (f, d) => { try { return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : d; } catch { return d; } };
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 1));
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── 엔진: 각 회사 공식 CLI (구독 로그인) ─────────────────────────────
// 프롬프트는 stdin으로 넘긴다 (Windows에서 한글·줄바꿈 인자가 깨지지 않게).
const ENGINES = {
  claude: { cmd: 'claude', args: ['-p'], label: 'Claude 구독', cli: 'Claude Code CLI' },
  codex: { cmd: 'codex', args: ['exec', '--skip-git-repo-check', '-'], label: 'ChatGPT 구독', cli: 'Codex CLI' },
  agy: { cmd: 'agy', args: [], label: 'Gemini 구독', cli: 'Antigravity CLI' },
};

const loadMembers = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'members.json'), 'utf8')).members;
const isExternal = (m) => m.engine === 'external';
const stripAnsi = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');

function runEngine(engineId, prompt, memberId) {
  const eng = ENGINES[engineId];
  if (!eng) return Promise.reject(new Error(`엔진 없음: ${engineId}`));
  const rec = (ok, out = '') => recordUsage({ e: engineId, m: memberId, at: Date.now(), inC: prompt.length, outC: out.length, ok });
  const run = MOCK ? mockEngine(engineId, prompt, memberId) : runCli(eng.cmd, eng.args, prompt, TIMEOUT_MS);
  return run.then((t) => { rec(true, t); return t || '(빈 응답)'; }, (e) => { rec(false); throw e; });
}

// 모의 엔진: 화면·흐름 점검용. 실제 CLI를 부르지 않는다.
async function mockEngine(engineId, prompt, memberId) {
  await sleep(1500 + Math.random() * 2500);
  const req = (prompt.match(/(?:새 요청|원래 요청|사용자 요청): "([^"]*)"/) || [])[1] || '요청';
  // 등록 프로젝트 실행 요청(예: "채용공고 자동화 실행해줘")이면 project 를 채운 계획을 돌려준다
  if (prompt.includes('"project"') && /채용/.test(req) && /실행|돌려|시작|해줘/.test(req)) {
    return JSON.stringify({ reply: '첨부해 주신 공고로 채용공고 자동화를 실행할게요. 진행 상황은 여기에 올려 드릴게요.', precheck: [], assignments: [], direct: [], deliverable: null, project: { id: 'jobpost', url: (req.match(/https?:\/\/\S+/) || [])[0] || null } });
  }
  if (prompt.includes('"precheck"')) {
    return '```json\n' + JSON.stringify({
      reply: `좋아요, "${req}" 업무를 나눠서 진행할게요.`, precheck: [], direct: [], deliverable: '정리 문서',
      assignments: [
        { member: 'claude', task: '전체 구조와 문안 작성', why: '글쓰기 담당' },
        { member: 'chatgpt', task: '일정·예산 표 만들기', why: '숫자·표 담당' },
        { member: 'gemini', task: '최신 사례 3가지 조사', why: '조사 담당' },
      ],
    }) + '\n```';
  }
  if (prompt.includes('"rework"')) return JSON.stringify({ reply: '반려 사유 확인했어요. 클로드와 함께 보완할게요.', rework: [{ member: 'claude', task: '반려 사유 반영해 본문 보완', why: '문서 담당' }] });
  if (prompt.includes('"stances"')) return JSON.stringify({ opening: `토론 주제는 "${req}"입니다.`, stances: [{ member: 'claude', stance: '찬성' }, { member: 'chatgpt', stance: '반대' }, { member: 'gemini', stance: '중립·데이터 관점' }] });
  if (prompt.includes('"actions"')) return JSON.stringify({ summary: `## 최종 결과\n\n**${req}**에 대한 팀 결과를 합쳤어요.\n\n- 구조와 문안: 클로드\n- 일정·예산 표: 챗지피티\n- 최신 사례: 제미나이\n\n| 항목 | 내용 |\n|---|---|\n| 기간 | 2주 |\n| 예산 | 30만원 |`, actions: [] });
  if (prompt.includes('반려 사유를 모두 반영')) return `## 최종 결과 (보완본)\n\n반려 사유를 반영해 다시 정리했어요.\n\n### 반려 사유 반영 내역\n- 지적된 부분을 고쳤어요.`;
  return `(${engineId} 모의 응답) "${req}" 관련 내 파트 결과예요.\n\n- 핵심 1\n- 핵심 2`;
}

// ── 사용량 (CLI가 남은 한도를 알려주지 않아, 이 PC에서 센 호출 수로 추정) ──────
let usage = readJson(USAGE_FILE, []);
const DEFAULT_SETTINGS = { limits: { claude: { window: '5h', max: 45 }, codex: { window: '5h', max: 40 }, agy: { window: 'day', max: 100 } } };
let settings = { ...DEFAULT_SETTINGS, ...readJson(SETTINGS_FILE, {}) };
function recordUsage(ev) {
  const cut = Date.now() - 8 * 86400000;
  usage = usage.filter((u) => u.at > cut);
  usage.push(ev);
  writeJson(USAGE_FILE, usage);
  broadcast('usage', usageSummary());
  // AI 호출이 끝나고 1분 동안 조용하면 실제 사용량을 다시 읽는다
  clearTimeout(recordUsage.t); recordUsage.t = setTimeout(() => refreshRealUsage(), 60 * 1000);
}
function windowStart(w) {
  if (w === '5h') return Date.now() - 5 * 3600000;
  if (w === 'week') return Date.now() - 7 * 86400000;
  const d = new Date(); d.setHours(0, 0, 0, 0); return d.getTime();
}
function usageSummary() {
  const members = loadMembers();
  const dayStart = windowStart('day');
  const engines = [...new Set(members.filter((m) => !isExternal(m) && m.enabled).map((m) => m.engine))];
  return {
    engines: engines.map((e) => {
      const lim = settings.limits[e] || { window: 'day', max: 100 };
      const ws = windowStart(lim.window);
      const mine = usage.filter((u) => u.e === e);
      const inWin = mine.filter((u) => u.at >= ws);
      const today = mine.filter((u) => u.at >= dayStart);
      const benched = members.filter((m) => m.engine === e && benchedUntil[m.id] > Date.now()).map((m) => benchedUntil[m.id]);
      // 5시간 창이면, 창 안의 가장 오래된 호출이 빠지는 시각이 '하나 더 생기는' 시각
      const nextFree = lim.window === '5h' && inWin.length ? inWin[0].at + 5 * 3600000 : null;
      return {
        engine: e, label: ENGINES[e]?.label || e, cli: ENGINES[e]?.cli || e,
        members: members.filter((m) => m.engine === e && m.enabled).map((m) => m.id),
        window: lim.window, max: lim.max, used: inWin.length,
        today: today.length, todayChars: today.reduce((a, u) => a + u.inC + u.outC, 0), fails: today.filter((u) => !u.ok).length,
        limitedUntil: benched.length ? Math.max(...benched) : null, nextFree,
      };
    }),
    real: { ...realUsage, refreshing: !!realUsagePromise },
    externals: members.filter((m) => isExternal(m) && m.enabled).map((m) => ({ id: m.id, lastSeen: lastSeen[m.id] || null, open: tasks.filter((t) => t.member === m.id && t.status === 'waiting').length })),
  };
}

// ── 실제 사용량 (각 CLI가 알려주는 진짜 % ) ─────────────────────────
//  claude: `claude -p` 에 "/usage" 를 넣으면 세션·주간 사용률을 알려준다 (모델 호출 없음)
//  agy:    `agy usage --json` (Gemini 주간 한도 남은 비율)
//  codex:  Codex CLI가 남기는 세션 로그(~/.codex/sessions)의 마지막 rate_limits 기록
let realUsage = { fetchedAt: null, engines: {} };
let realUsagePromise = null;
function runCli(cmd, args, input = '', ms = 90000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: WORK, shell: true, windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('시간 초과')); }, ms);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      const text = stripAnsi(out).trim();
      if (code !== 0 && !text) reject(new Error(stripAnsi(err).trim().split('\n').slice(-3).join(' ') || `exit ${code}`));
      else resolve(text);
    });
    child.stdin.end(input, 'utf8');
  });
}
const pct = (n) => Math.max(0, Math.min(100, Math.round(Number(n) * 10) / 10));
// "Dec 19, 8:40pm" / "Dec 21, 5am" / "8:40pm" → 시각(ms)
function parseResets(t) {
  const m = String(t || '').match(/(?:([A-Za-z]{3})\w* (\d{1,2}),?\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)/i);
  if (!m) return null;
  const d = new Date();
  if (m[1]) { const mo = 'janfebmaraprmayjunjulaugsepoctnovdec'.indexOf(m[1].toLowerCase()) / 3; if (mo < 0) return null; d.setMonth(mo, Number(m[2])); if (d.getTime() < Date.now() - 86400000) d.setFullYear(d.getFullYear() + 1); }
  d.setHours((Number(m[3]) % 12) + (m[5].toLowerCase() === 'pm' ? 12 : 0), Number(m[4] || 0), 0, 0);
  if (!m[1] && d.getTime() < Date.now()) d.setDate(d.getDate() + 1);
  return d.getTime();
}
async function claudeReal() {
  const text = await runCli('claude', ['-p'], '/usage');
  const labels = { 'current session': '5시간 세션', 'current week (all models)': '이번 주 · 전체 모델' };
  const windows = [...text.matchAll(/^(Current [^:\n]+):\s*(\d+(?:\.\d+)?)% used([^\n]*)$/gim)].map((m) => {
    const key = m[1].trim().toLowerCase();
    const resets = (m[3].match(/resets ([^\n(]+)/i) || [])[1];
    return { label: labels[key] || m[1].replace(/^Current /i, '이번 ').replace(/\bweek\b/i, '주').replace(/\bsession\b/i, '세션'), used: pct(m[2]), resetsAt: parseResets(resets), resetsText: resets ? resets.trim() : null };
  });
  if (!windows.length) throw new Error(text.split('\n')[0].slice(0, 120) || '사용량을 읽지 못했어요');
  return { windows };
}
async function agyReal() {
  const j = JSON.parse(await runCli('agy', ['usage', '--json']));
  const windows = [];
  for (const g of j.command?.data?.groups || []) for (const b of g.buckets || []) {
    const wl = { weekly: '주간', daily: '하루', '5h': '5시간' }[b.window] || b.window || '';
    windows.push({ label: `${wl} 한도${(j.command.data.groups.length > 1) ? ` · ${g.name}` : ''}`, used: pct((1 - Number(b.remaining_fraction)) * 100), resetsAt: b.reset_time ? Date.parse(b.reset_time) : null });
  }
  if (!windows.length) throw new Error('사용량을 읽지 못했어요');
  return { windows };
}
function codexReal() {
  const base = path.join(process.env.CODEX_HOME || path.join(require('os').homedir(), '.codex'), 'sessions');
  const desc = (d) => { try { return fs.readdirSync(d).sort().reverse(); } catch { return []; } };
  // 최근 세션 파일부터 거꾸로 훑어 마지막 rate_limits를 찾는다
  let checked = 0;
  for (const y of desc(base)) for (const mo of desc(path.join(base, y))) for (const d of desc(path.join(base, y, mo))) {
    const dir = path.join(base, y, mo, d);
    const files = desc(dir).filter((f) => f.endsWith('.jsonl'));
    for (const f of files) {
      if (++checked > 40) throw new Error('최근 Codex 기록이 없어요');
      const lines = fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter((l) => l.includes('"rate_limits"'));
      for (let i = lines.length - 1; i >= 0; i--) {
        let rl = null;
        try { const o = JSON.parse(lines[i]); rl = o.payload?.rate_limits || o.rate_limits || o.msg?.rate_limits; } catch { continue; }
        if (!rl || (!rl.primary && !rl.secondary)) continue;
        const wlabel = (min) => min <= 300 ? '5시간' : min <= 1440 ? '하루' : min <= 10080 ? '주간' : `${Math.round(min / 1440)}일`;
        const windows = ['primary', 'secondary'].map((k) => rl[k]).filter(Boolean).map((w) => {
          const resetsAt = w.resets_at ? w.resets_at * 1000 : null;
          const expired = resetsAt && resetsAt < Date.now();
          return { label: `${wlabel(Number(w.window_minutes) || 0)} 한도`, used: expired ? 0 : pct(w.used_percent), resetsAt: expired ? null : resetsAt };
        });
        const mtime = fs.statSync(path.join(dir, f)).mtimeMs;
        return { windows, note: `마지막 Codex 사용(${new Date(mtime).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' })}) 기준` };
      }
    }
  }
  throw new Error('Codex 사용 기록이 아직 없어요');
}
function mockReal(e) {
  const r = (a) => Math.round(a + Math.random() * 30);
  if (e === 'claude') return { windows: [{ label: '5시간 세션', used: r(10), resetsText: '오후 8:40' }, { label: '이번 주 · 전체 모델', used: r(40) }] };
  if (e === 'codex') return { windows: [{ label: '5시간 한도', used: r(5), resetsAt: Date.now() + 3 * 3600000 }], note: '모의 데이터' };
  return { windows: [{ label: '주간 한도', used: r(60), resetsAt: Date.now() + 4 * 86400000 }] };
}
function refreshRealUsage() {
  if (realUsagePromise) return realUsagePromise;
  const members = loadMembers();
  const engines = [...new Set(members.filter((m) => !isExternal(m) && m.enabled).map((m) => m.engine))];
  const fetchers = { claude: claudeReal, agy: agyReal, codex: async () => codexReal() };
  realUsagePromise = Promise.all(engines.map(async (e) => {
    try {
      if (MOCK) { await sleep(400); return [e, { ok: true, ...mockReal(e) }]; }
      if (!fetchers[e]) return [e, { ok: false, error: '이 엔진은 사용량 조회를 지원하지 않아요' }];
      return [e, { ok: true, ...(await fetchers[e]()) }];
    } catch (err) { return [e, { ok: false, error: String(err.message || err).slice(0, 160) }]; }
  })).then((list) => {
    realUsage = { fetchedAt: Date.now(), engines: Object.fromEntries(list) };
    broadcast('usage', usageSummary());
    return realUsage;
  }).finally(() => { realUsagePromise = null; });
  return realUsagePromise;
}

// ── 대화 기록 · 업무 · 실시간(SSE) 방송 ───────────────────────────────
let history = readJson(HISTORY_FILE, []);
let tasks = readJson(TASKS_FILE, []); // 외부 AI 업무 { id, member, task, request, status: waiting|done|expired, replyId }
let room = readJson(ROOM_FILE, null);
if (!room) { room = { id: 'r' + Date.now(), title: '사내 채팅방', createdAt: history[0]?.at || now() }; writeJson(ROOM_FILE, room); }
const clients = new Set();
const typing = new Map();
const waiters = new Map(); // taskId -> resolve(text|null)
const lastSeen = {};
let busy = false;
let msgSeq = history.reduce((a, m) => Math.max(a, Number(m.seq) || 0), 0);
let taskSeq = tasks.reduce((a, t) => Math.max(a, t.id), 0);

function broadcast(event, data) {
  const line = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) res.write(line);
}
const saveHistory = () => writeJson(HISTORY_FILE, history);
function post(from, text, extra = {}) {
  const msg = { id: Date.now() + Math.random(), seq: ++msgSeq, from, text, at: now(), ...extra };
  history.push(msg);
  saveHistory();
  broadcast('message', msg);
  return msg;
}
const saveTasks = () => writeJson(TASKS_FILE, tasks);
const extTyping = new Map();
const extIdle = {};
const EXT_IDLE_MS = 10 * 60 * 1000;
const typingState = () => ({ ...Object.fromEntries(extTyping), ...Object.fromEntries(typing) });
const sendTyping = () => broadcast('typing', typingState());
function setTyping(id, status) { if (status) typing.set(id, status); else typing.delete(id); sendTyping(); }
function clearTyping() { typing.clear(); sendTyping(); }
// 외부 업무 상태: waiting(마감 전) → expired(마감 지남, 늦게 답해도 받음) → cancelled(오래돼 정리) / done(답 받음)
const isOpenTask = (t) => t.status === 'waiting' || t.status === 'expired';
const TASK_KEEP_MS = 24 * 60 * 60 * 1000; // 마감 지난 업무를 업무 목록에 남겨 두는 기간
// '입력 중'은 마감 전(waiting) 업무가 있을 때 그 멤버가 업무 페이지를 열었을 때만 켠다. 방문만으로는 켜지 않는다.
function refreshExtTyping(member) {
  clearTimeout(extIdle[member.id]);
  const open = tasks.filter((t) => t.member === member.id && t.status === 'waiting');
  if (open.length) {
    extTyping.set(member.id, '입력 중…');
    extIdle[member.id] = setTimeout(() => { extTyping.delete(member.id); sendTyping(); }, EXT_IDLE_MS);
  } else extTyping.delete(member.id);
  sendTyping();
}
const sendWaiting = () => broadcast('waiting', waiters.size > 0);
// 오래된 외부 업무 정리: 서버 재시작으로 타이머가 사라진 업무도 여기서 마감·정리된다.
function sweepTasks() {
  const t0 = Date.now();
  const touched = new Set();
  for (const t of tasks) {
    const age = t0 - (Date.parse(t.at) || t0);
    if (t.status === 'waiting' && !waiters.has(t.id) && age > EXTERNAL_WAIT_MS) { t.status = 'expired'; touched.add(t.member); }
    if (t.status === 'expired' && age > TASK_KEEP_MS) { t.status = 'cancelled'; touched.add(t.member); }
  }
  if (!touched.size) return;
  saveTasks();
  for (const id of touched) if (extTyping.has(id) && !tasks.some((t) => t.member === id && t.status === 'waiting')) extTyping.delete(id);
  sendTyping();
}
sweepTasks();
setInterval(sweepTasks, 60 * 1000).unref();

// ── 사무실 활동 상태: 캐릭터가 어디에 있고 말풍선에 뭘 띄울지 ────────────
// state: working(책상) | waiting(책상, 외부 앱 답 기다림) | meeting(토론 — 자기 자리에서) | 없음(쉬는 중, 자리에 가만히)
const activity = {};
function setAct(id, state, text) { activity[id] = { state, text: text || '', since: Date.now() }; broadcast('activity', activity); }
function clearAct(id) { if (activity[id]) { delete activity[id]; broadcast('activity', activity); } }
function clearAllAct() { for (const k of Object.keys(activity)) delete activity[k]; broadcast('activity', activity); }

// ── 업무(작업 진행 현황판) ─────────────────────────────────────────
// status: planning 계획 | working 진행 | summarizing 취합 | exec-approval 실행 승인 대기 | executing 실행
//         | review 결재 대기 | revising 보완 | done 완료 | cancelled 취소 | stopped 중단
//         | proj-select 등록 프로젝트의 대표 선택 대기 | proj-wait 등록 프로젝트가 멈춤(대표 확인 필요)
let jobs = readJson(JOBS_FILE, []);
// 등록 프로젝트 실행(kind: project)은 그 프로젝트 서버에서 계속 돌고 있으므로 재시작 뒤 다시 지켜본다 (watchProjectRun)
for (const j of jobs) if (['planning', 'working', 'summarizing', 'executing', 'revising'].includes(j.status) && !(j.kind === 'project' && j.project?.runId)) j.status = 'stopped';
let jobSeq = jobs.reduce((a, j) => Math.max(a, j.id), 0);
const recentJobs = () => jobs.slice(-40);
const saveJobs = () => { writeJson(JOBS_FILE, jobs); broadcast('jobs', recentJobs()); };
saveJobs();
function newJob(kind, request) {
  const j = { id: ++jobSeq, roomId: room.id, kind, request, status: 'planning', createdAt: now(), updatedAt: now(), subtasks: [], version: 0, history: [] };
  jobs.push(j); saveJobs(); return j;
}
function setJob(j, patch) { if (!j) return; Object.assign(j, patch, { updatedAt: now() }); saveJobs(); }
function addSub(j, member, task, extra = {}) {
  if (!j) return {};
  const s = { id: j.subtasks.length + 1, member, task, status: 'todo', ...extra };
  j.subtasks.push(s); j.updatedAt = now(); saveJobs(); return s;
}
function setSub(j, s, patch) { if (!j || !s) return; Object.assign(s, patch); j.updatedAt = now(); saveJobs(); }
const dropJob = (j) => { jobs = jobs.filter((x) => x !== j); saveJobs(); };

// ── 프롬프트 ─────────────────────────────────────────────────────
const nameOf = (id, members) => (id === 'user' ? '대표' : id === 'system' ? '안내' : members.find((m) => m.id === id)?.name || id);
function transcript(members, n = 16) {
  // 긴 보고서가 매번 통째로 다시 들어가지 않게 메시지마다 앞부분만 넣는다
  return history.slice(-n).map((m) => `[${nameOf(m.from, members)}] ${short(m.text, 400)}`).join('\n\n');
}
function persona(m, members) {
  const team = members.filter((x) => x.enabled).map((x) => `${x.name}(${x.role})`).join(', ');
  return `너는 'AI 오피스'라는 가상 회사의 직원 "${m.name}"이고, 지금 사내 채팅방에서 일하고 있다. 사용자는 이 회사의 대표다.\n` +
    `너의 역할: ${m.role}\n너의 강점: ${(m.strengths || []).join(', ')}\n` +
    (m.weaknesses?.length ? `너의 약점: ${m.weaknesses.join(', ')} (맡은 일이 약점에 걸리면 그렇다고 솔직히 말한다)\n` : '') +
    `팀 구성: ${team}\n` +
    `규칙: 한국어로, 메신저 대화답게 핵심부터 말한다. 파일을 만들거나 명령을 실행하지 말고 답변 텍스트만 출력한다. ` +
    `다른 멤버 이름을 사칭하거나 대화 형식([이름])으로 쓰지 않는다.\n` +
    `형식: 채팅방은 마크다운을 보여 준다. 한 덩어리 글로 쓰지 말고 읽기 쉽게 줄을 나눈다. ` +
    `문단 사이에는 빈 줄을 넣고, 여러 항목은 "- " 목록이나 "1. " 번호 목록으로, 중요한 말은 **굵게**, 내용이 길면 "### 소제목"으로 나눈다. ` +
    `비교할 항목이 여럿이면 표를 써도 된다. 한두 문장짜리 짧은 답은 그냥 문장으로 쓴다.`;
}
// 응답 안의 reply 문자열에 ``` 코드블록이 들어 있어도 깨지지 않도록 여러 후보를 차례로 시도한다.
function extractJson(text) {
  const t = String(text || '').trim();
  const cands = [t];
  const fenced = t.match(/^```(?:json)?\s*([\s\S]*?)```\s*$/); // 전체가 코드블록으로 감싸진 경우만
  if (fenced) cands.push(fenced[1]);
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a !== -1 && b > a) cands.push(t.slice(a, b + 1));
  for (const c of cands) { try { return JSON.parse(c); } catch {} }
  throw new Error('JSON 파싱 실패');
}
function roster(members, filter = () => true) {
  return members.filter((m) => m.enabled && !m.leader && filter(m)).map((m) =>
    `- id:${m.id} / ${m.name} [${m.type === 'assistant' ? '개인비서·실제 실행 가능' : '전문 AI·글로만 답함'}]\n  역할: ${m.role}\n  강점: ${(m.strengths || []).join(' / ')}` +
    (m.weaknesses?.length ? `\n  약점: ${m.weaknesses.join(' / ')}` : '')).join('\n');
}
// 실행 승인 기준. 바로 실행·중간 정리 등 needsApproval을 정하는 모든 프롬프트가 이 문장 하나를 같이 쓴다.
const APPROVAL_RULE = 'needsApproval: 예약·예매 확정, 구매·결제, 메일·메시지 발송, 전화처럼 되돌리기 어렵거나 남에게 영향을 주는 일이면 true. ' +
  '빈자리·가격·일정 확인 같은 조회, 검색, 장바구니 담기처럼 되돌릴 수 있는 일이면 false.';
// 업무 배분 예시. 규칙을 늘리는 대신 잘 배분한 모습을 보여 준다. 멤버 id는 members.json 기준.
const PLAN_EXAMPLES =
  `잘 배분한 예시 (패턴만 참고하고, 멤버는 요청마다 강점·약점을 보고 새로 고른다):\n` +
  `예1) "금요일 저녁 7시 홍대 파스타집 2명 빈자리 확인해줘" → 대상·조건이 정해진 조회라 바로 실행.\n` +
  `{"reply":"뮤즈에게 바로 확인을 맡길게요.","precheck":[],"assignments":[],` +
  `"direct":[{"member":"muse","task":"이번 주 금요일 홍대 파스타집 오후 7:00 2명 빈자리 조회(예약은 하지 않음)","why":"네이버 예약 조회가 강점","needsApproval":false}],"deliverable":null}\n` +
  `예2) "토요일 저녁 강남역 근처 4명 회식 식당 찾아서 예약해줘" → 후보 조사가 먼저라 단계 진행. 예약은 조사 결과를 보고 나중에 정한다.\n` +
  `{"reply":"먼저 후보를 추려 볼게요. 예약은 결과를 보고 진행할게요.","precheck":[],` +
  `"assignments":[{"member":"gemini","task":"강남역 도보 10분 이내, 토요일 저녁 4인 회식에 맞는 식당 5곳을 가격대·분위기·예약 방법과 함께 비교","why":"최신 정보 비교·사실 확인이 강점"}],` +
  `"direct":[],"deliverable":"식당 후보 비교표와 추천 1곳"}\n` +
  `예3) "블로그 체험단 원고 3가지 버전으로 써줘" → 한 명이면 충분하다. 부르지 않은 멤버가 더 많아도 괜찮다.\n` +
  `{"reply":"ChatGPT에게 버전별 초안을 맡길게요.","precheck":[],` +
  `"assignments":[{"member":"chatgpt","task":"블로그 체험단 원고를 톤이 다른 3가지 버전으로 작성","why":"여러 버전을 빠르게 뽑는 게 강점"}],` +
  `"direct":[],"deliverable":"원고 3종"}\n`;

const QUOTA_RE = /quota|rate.?limit|RESOURCE_EXHAUSTED|usage limit|limit reached|\b429\b|사용량 한도|사용량을 초과/i;
const LIMIT_TEXT_RE = /quota reached|RESOURCE_EXHAUSTED|rate limit exceeded|usage limit reached|You've hit your [\w\s-]*limit|limit · resets/i;
const benchedUntil = {};
function benchFromError(m, msg) {
  if (!QUOTA_RE.test(msg)) return;
  const h = msg.match(/Resets in (\d+)h/i), mm = msg.match(/Resets in (?:\d+h)?(\d+)m/i);
  const ms = h || mm ? ((Number(h?.[1]) || 0) * 60 + (Number(mm?.[1]) || 0)) * 60000 : 60 * 60000;
  benchedUntil[m.id] = Date.now() + ms;
  broadcast('usage', usageSummary());
}

// act: { state, text } — 일하는 동안 사무실 캐릭터 위치·말풍선
async function ask(m, members, body, act = {}) {
  setTyping(m.id, '입력 중…');
  setAct(m.id, act.state || 'working', act.text || '생각 중…');
  try {
    const text = await runEngine(m.engine, `${persona(m, members)}\n\n${body}`, m.id);
    if (text === '(빈 응답)') throw new Error('빈 응답');
    if (LIMIT_TEXT_RE.test(text) && text.length < 600) throw new Error(text.slice(0, 300));
    return text;
  } catch (e) {
    benchFromError(m, e.message);
    throw e;
  } finally {
    setTyping(m.id, null);
    if (!act.keep) clearAct(m.id);
  }
}

// 대타: 챗지피티·제미나이가 오류·한도 초과면 클로드가 이어받는다
const coverMember = (members) => members.find((x) => x.id === 'claude' && x.enabled) || members.find((x) => x.engine === 'claude' && !x.leader && x.enabled);
async function work(m, members, body, act = {}) {
  const cover = coverMember(members);
  const canCover = cover && m.engine !== 'claude' && !isExternal(m);
  const handOff = async (reason) => {
    post('system', `${m.name} ${reason} → ${cover.name}가 대신 맡아요.`);
    const text = await ask(cover, members,
      `${body}\n\n(원래 ${m.name}(${m.role})의 몫이었는데 ${m.name}이(가) 답하지 못해 네가 대신 맡았다. ${m.name}의 강점(${(m.strengths || []).join(', ')})을 살린다는 생각으로 작성해라.)`,
      { ...act, text: `${m.name} 대신: ${act.text || ''}` });
    return { by: cover, text, coveredFor: m.name };
  };
  if (canCover && benchedUntil[m.id] > Date.now()) {
    return handOff(`사용량 한도로 쉬는 중이라 (약 ${Math.ceil((benchedUntil[m.id] - Date.now()) / 3600000)}시간 남음)`);
  }
  try {
    return { by: m, text: await ask(m, members, body, act) };
  } catch (e) {
    if (!canCover) throw e;
    return handOff(`응답 실패(${e.message.split('\n')[0].slice(0, 120)})`);
  }
}

// ── 외부 AI(뮤즈·피클)에게 일 맡기기 ───────────────────────────────
function createTask(member, task, request) {
  // roomId: 늦게 온 답을 원래 방에 넣기 위해 업무를 시킨 방을 기억한다
  const t = { id: ++taskSeq, member: member.id, task, request, status: 'waiting', at: now(), roomId: room.id, roomTitle: room.title };
  tasks.push(t); saveTasks();
  post('duet', `@${member.name} [업무 #${t.id}] ${task}`, { mention: member.id, taskId: t.id });
  return t;
}
function waitForTask(t, member) {
  setAct(member.id, 'waiting', t.task);
  return new Promise((resolve) => {
    const done = (text) => {
      clearTimeout(timer); waiters.delete(t.id);
      if (text == null && t.status === 'waiting') { t.status = 'expired'; saveTasks(); } // 마감 또는 [기다리지 않고 진행]
      sendWaiting(); clearAct(member.id); refreshExtTyping(member); resolve(text);
    };
    const timer = setTimeout(() => done(null), EXTERNAL_WAIT_MS);
    waiters.set(t.id, done);
    sendWaiting();
  });
}
// 지난 방(보관된 방) 파일에 답을 넣고, 지금 방에는 알림만 띄운다
function postToPastRoom(t, member, text) {
  const file = roomFile(t.roomId);
  const rec = readJson(file, null);
  if (!rec) return null;
  const msg = { id: Date.now() + Math.random(), seq: ++msgSeq, from: member.id, text, at: now(), task: t.task, taskId: t.id, late: true };
  rec.messages.push(msg);
  writeJson(file, rec);
  const title = rec.title || t.roomTitle || '지난 방';
  post('system', `📬 ${member.name}이(가) 지난 방 "${title}"의 업무 #${t.id}에 답했어요. 답은 그 방에 저장됐어요.`, { room: t.roomId, roomTitle: title });
  return msg;
}
function externalPost(member, text, replyTo) {
  const open = tasks.filter((t) => t.member === member.id && isOpenTask(t));
  const last = (arr) => arr[arr.length - 1];
  // 번호를 주면 그 업무, 아니면 가장 최근 업무에 붙인다. 업무 페이지에서 '(업무 없이 그냥 말하기)'를 고르면 빈 값('')이 온다.
  const t = replyTo === '' ? null : open.find((x) => x.id === Number(replyTo)) ||
    last(open.filter((x) => waiters.has(x.id))) || last(open.filter((x) => x.status === 'waiting')) || last(open);
  const elsewhere = t && t.roomId && t.roomId !== room.id;
  const msg = (elsewhere && postToPastRoom(t, member, text)) ||
    post(member.id, text, t ? { task: elsewhere ? `[지난 방 "${t.roomTitle || ''}"] ${t.task}` : t.task, taskId: t.id } : {});
  if (t) {
    t.status = 'done'; t.replyId = msg.seq; saveTasks();
    waiters.get(t.id)?.(text);
  }
  refreshExtTyping(member);
  return { msg, task: t };
}

// ── 결재: 최종 결과는 대표실에 올리고, 승인되면 결과물로 저장 ──────────────
function submitForReview(job, text) {
  const members = loadMembers();
  const leader = members.find((m) => m.leader);
  const version = (job.version || 0) + 1;
  job.history.push({ version, text, at: now() });
  setJob(job, { version, result: text, status: 'review' });
  post(leader.id, text, { final: true, review: job.id, version });
  post('system', `📨 대표실에 결재를 올렸어요 (업무 #${job.id}${version > 1 ? ` · 보완 v${version}` : ''})`);
  broadcast('review', { jobId: job.id });
}
function approveJob(job) {
  const file = saveOutput(job.request, job.result, `> 업무 #${job.id} · ${job.kind === 'debate' ? '토론 결론' : '결재 승인'} v${job.version} · ${new Date().toLocaleString('ko-KR')}`);
  job.history[job.history.length - 1].decision = 'approved';
  job.history[job.history.length - 1].decidedAt = now();
  setJob(job, { status: 'done', file });
  post('system', `✅ 대표님이 업무 #${job.id}를 승인했어요. 결과물 탭에 저장됐어요.`, { file });
  return file;
}
async function reviseJob(job, reason) {
  const members = loadMembers();
  const leader = members.find((m) => m.leader);
  const team = members.filter((m) => m.enabled && !m.leader && !isExternal(m));
  const last = job.history[job.history.length - 1];
  last.decision = 'rejected'; last.reason = reason; last.decidedAt = now();
  setJob(job, { status: 'revising' });
  post('system', `↩️ 대표님이 업무 #${job.id}를 반려했어요. 사유: ${reason}`);
  const past = job.history.filter((h) => h.reason).map((h) => `- v${h.version}: ${h.reason}`).join('\n');

  const planRaw = await ask(leader, members,
    `대표님이 결재를 반려했다.\n원래 요청: "${job.request}"\n\n반려된 결과물 (v${job.version}):\n${job.result}\n\n` +
    `반려 이력:\n${past}\n\n이번 반려 사유: "${reason}"\n\n보완을 맡길 수 있는 팀원:\n${roster(members, (m) => !isExternal(m))}\n\n` +
    `팀장으로서 사유를 해결하려면 누가 무엇을 보완해야 하는지 정해라. 팀장 혼자 고칠 수 있으면 rework를 비운다. 필요 없는 멤버는 부르지 않는다.\n` +
    `반드시 JSON 하나만 출력: {"reply":"채팅방에 올릴 팀장 메시지","rework":[{"member":"id","task":"구체적 보완 업무","why":"이유"}]}`,
    { state: 'working', text: '반려 사유 검토 중' });
  let plan;
  try { plan = extractJson(planRaw); } catch { plan = { reply: '반려 사유를 반영해 바로 보완할게요.', rework: [] }; }
  const rework = (plan.rework || []).filter((a) => team.some((m) => m.id === a.member));
  post(leader.id, plan.reply || '보완할게요.', rework.length ? { assignments: rework.map((a) => ({ ...a, task: '[보완] ' + a.task })) } : {});

  const results = await Promise.all(rework.map(async (a) => {
    const m = team.find((x) => x.id === a.member);
    const s = addSub(job, m.id, '[보완] ' + a.task, { phase: 'rework', status: 'doing' });
    try {
      const r = await work(m, members,
        `원래 요청: "${job.request}"\n반려된 결과물:\n${job.result}\n\n대표님의 반려 사유: "${reason}"\n\n팀장 듀엣이 너에게 맡긴 보완 업무: ${a.task}\n네 파트의 보완 결과만 작성해라.`,
        { text: '[보완] ' + a.task });
      setSub(job, s, { status: 'done', by: r.by.id });
      post(r.by.id, r.text, { task: '[보완] ' + a.task, jobId: job.id });
      return `### ${r.by.name} — ${a.task}\n${r.text}`;
    } catch (e) {
      setSub(job, s, { status: 'failed', error: e.message });
      post('system', `${m.name} 응답 실패: ${e.message}`);
      return '';
    }
  }));

  const final = await ask(leader, members,
    `원래 요청: "${job.request}"\n\n반려된 결과물 (v${job.version}):\n${job.result}\n\n대표님의 반려 사유: "${reason}"\n\n` +
    `${results.filter(Boolean).length ? `팀원 보완 결과:\n${results.filter(Boolean).join('\n\n')}\n\n` : ''}` +
    `팀장으로서 반려 사유를 모두 반영해 결과물을 처음부터 완성본으로 다시 써라. 맨 앞에 "## 최종 결과 (보완 v${job.version + 1})" 제목을 쓰고, ` +
    `맨 끝에 "### 반려 사유 반영 내역" 소제목 아래 무엇을 어떻게 고쳤는지 목록으로 적는다.`,
    { text: `보완본 v${job.version + 1} 작성 중` });
  submitForReview(job, final);
}

// ── 협업 모드 (단계형) ─────────────────────────────────────────────
let pending = readJson(PENDING_FILE, null); // 실행 승인 대기 중인 계획
const savePending = () => { writeJson(PENDING_FILE, pending); broadcast('pending', pending); };
// 실행 계획을 승인 대기로 올리고, 되돌리기 어려운 일에는 🔒를 붙여 채팅방에 보여 준다
function askApproval(leaderId, p, text, note = '🔒 실행 전에 대표 승인이 필요해요. 대표실 탭에서 [진행]/[취소]를 눌러 주세요. 바꿀 점은 채팅으로 말해도 돼요.') {
  pending = p; savePending();
  post(leaderId, text, { assignments: p.actions.map((a) => ({ ...a, task: (a.needsApproval ? '🔒 ' : '') + a.task })), approval: true });
  post('system', note);
}
const fmtResults = (rs) => rs.map((r) => `### ${r.m.name} — ${r.task}\n${r.text}`).join('\n\n');

async function runAssistants(list, members, request, kind, job) {
  const team = members.filter((m) => m.enabled && !m.leader);
  return Promise.all(list.map(async (a) => {
    const m = team.find((x) => x.id === a.member);
    const label = { lookup: '[조회만] ', run: '[실행] ' }[kind] || '';
    const s = addSub(job, m.id, label + a.task.replace(/ \(사용자가 채팅방에서[\s\S]*$/, ''), { phase: kind, status: 'doing' });
    const t = createTask(m, label + a.task, request);
    setSub(job, s, { taskId: t.id });
    const text = await waitForTask(t, m);
    if (text == null) {
      setSub(job, s, { status: 'failed', error: '시간 안에 답 없음' });
      post('system', `${m.name}이(가) ${Math.round(EXTERNAL_WAIT_MS / 60000)}분 안에 답하지 않아, 받은 결과만으로 진행해요. (업무 #${t.id}는 나중에 답해도 채팅방에 올라와요)`);
    } else setSub(job, s, { status: 'done' });
    return { m, task: a.task, text: text ?? '(시간 안에 답 없음)' };
  }));
}

async function collaborate(request, opts = {}) {
  const members = loadMembers();
  const leader = members.find((m) => m.leader);
  const team = members.filter((m) => m.enabled && !m.leader);
  const specialists = team.filter((m) => m.type !== 'assistant');
  const assistants = team.filter((m) => m.type === 'assistant');
  const idsOf = (list) => list.map((m) => m.id).join(', ');
  const job = newJob('work', request);
  addSub(job, leader.id, '업무 분해·배정', { phase: 'plan', status: 'doing' });

  const planRaw = await ask(leader, members,
    `최근 대화:\n${transcript(members)}\n\n대표의 새 요청: "${request}"\n\n팀원 목록:\n${roster(members)}\n\n` +
    (opts.order ? `이것은 대표가 '업무 지시' 창으로 내린 공식 업무 지시다. 인사나 잡담이 아니므로 반드시 하위 업무로 쪼개 적합한 팀원에게 배정한다(assignments 또는 direct를 비우지 않는다).\n` : '') +
    `팀장으로서 이 요청을 처리할 계획을 세워라. 먼저 '바로 실행' 요청인지 판단한다.\n` +
    `- 바로 실행(direct): 대상·날짜·조건이 이미 정해져 있고 개인비서가 직접 확인하거나 실행하면 끝나는 요청이다 ` +
    `(예: "금요일 저녁 7시 홍대 파스타집 2명 예약 가능한지 확인해줘", "내 다음 주 일정 확인해줘", "이 상품 장바구니에 담아줘"). ` +
    `이때는 전문 AI를 부르지 않고 precheck·assignments를 비운 채 direct에만 개인비서 업무를 넣는다. ` +
    `${APPROVAL_RULE}\n` +
    `- 조사·비교·추천·작성이 필요한 요청은 아래 단계로 진행한다.\n` +
    `- 0단계(precheck, 필요할 때만): 개인비서(${idsOf(assistants)})가 대표 본인 정보(일정·메일·저장한 게시물 등)를 '조회만' 한다. ` +
    `전문 AI가 그 정보 없이는 일을 시작할 수 없을 때만 쓴다. 예약·구매·발송 같은 실행은 절대 넣지 않는다.\n` +
    `- 1단계(assignments): 전문 AI(${idsOf(specialists)})가 조사·분석·초안 작업을 한다. 개인비서는 여기에 넣지 않는다.\n` +
    `- (단계 진행일 때) 실제 실행(예약·쇼핑·전화·메일 발송 등)은 지금 계획하지 않는다. 1단계 결과를 보고 팀장이 나중에 결정한다.\n` +
    `배분 원칙:\n` +
    `0. (가장 우선) 대표가 요청한 것만 지시한다. 요청에 없는 일을 덧붙이거나 멤버의 강점을 보여주려고 일을 만들어내지 않는다. ` +
    `예: "각자 자기소개 해줘"면 모든 멤버에게 "자기소개 한 문장"만 맡긴다. 이렇게 멤버 모두에게 직접 시킨 일은 예외로 개인비서도 assignments에 넣는다.\n` +
    `1. 전문 AI에게는 각자 '강점' 목록에 딱 맞는 일만 준다.\n` +
    `2. 필요 없는 멤버는 부르지 않는다. ${opts.order ? '' : '간단한 인사나 한 줄 질문이면 배분 없이 직접 답한다.'}\n` +
    `3. 업무는 겹치지 않게, 바로 할 수 있게 구체적으로 쓴다. 각 배분에 왜 그 멤버인지 짧은 이유를 단다.\n` +
    PLAN_EXAMPLES +
    projectBlock(opts.attachments || []) +
    `반드시 아래 JSON 하나만 출력:\n` +
    `{"reply":"채팅방에 올릴 팀장 메시지(진행 안내 또는 직접 답변)","precheck":[{"member":"id","task":"조회할 내용","why":"이유"}],` +
    `"assignments":[{"member":"id","task":"구체적 업무","why":"이유"}],` +
    `"direct":[{"member":"id","task":"개인비서가 바로 확인·실행할 일","why":"이유","needsApproval":false}],"deliverable":"최종 결과물 형태 또는 null",` +
    `"project":null}`,
    { state: 'working', text: '업무 분해·배정 중' });
  setSub(job, job.subtasks[0], { status: 'done' });

  let plan;
  try { plan = extractJson(planRaw); } catch { post(leader.id, planRaw); dropJob(job); return; }

  // 등록 프로젝트 실행: 듀엣은 실행할지만 정하고, 실제 실행은 서버가 그 프로젝트 API로 한다 (백그라운드)
  const proj = plan.project?.id ? loadProjects().find((x) => x.id === plan.project.id) : null;
  if (proj) {
    const atts = opts.attachments || [];
    const url = (typeof plan.project.url === 'string' && /^https?:\/\/\S+$/.test(plan.project.url) ? plan.project.url : null) || (request.match(/https?:\/\/[^\s"'<>]+/) || [])[0] || null;
    if (!atts.length && !url) {
      post(leader.id, `**${proj.name}**을(를) 실행하려면 채용공고 캡처 이미지(또는 PDF·텍스트 파일)를 첨부하거나 공고 URL을 같이 보내 주세요.\n\n📎 버튼, 붙여넣기(Ctrl+V), 끌어다 놓기로 첨부할 수 있어요.`);
      dropJob(job);
      return;
    }
    post(leader.id, plan.reply || `${proj.name}을(를) 실행할게요.`, { jobId: job.id });
    startProjectRun(proj, job, { attachments: atts, url, request });
    return;
  }

  const direct = (plan.direct || []).filter((a) => assistants.some((m) => m.id === a.member));
  if (direct.length) {
    const p = { jobId: job.id, request, deliverable: plan.deliverable, summary: plan.reply || '', actions: direct, results: [], info: [] };
    if (direct.some((a) => a.needsApproval)) {
      setJob(job, { status: 'exec-approval' });
      askApproval(leader.id, p, plan.reply || '바로 개인비서에게 맡길게요. 실행 전에 확인해 주세요.');
      return;
    }
    post(leader.id, plan.reply || '바로 개인비서에게 맡길게요.', { assignments: direct });
    await executeActions(p, job);
    return;
  }
  const precheck = (plan.precheck || []).filter((a) => assistants.some((m) => m.id === a.member));
  const assignments = (plan.assignments || []).filter((a) => team.some((m) => m.id === a.member));
  post(leader.id, plan.reply || '업무를 배분할게요.', { assignments: [...precheck.map((a) => ({ ...a, task: '[조회만] ' + a.task })), ...assignments], jobId: job.id });
  if (!precheck.length && !assignments.length) { dropJob(job); return; } // 잡담·간단 답변은 현황판에 올리지 않는다
  setJob(job, { status: 'working', deliverable: plan.deliverable || null });

  let info = [];
  if (precheck.length) {
    post('system', '0단계 · 개인비서가 필요한 내 정보를 확인해요 (조회만)');
    info = await runAssistants(precheck, members, request, 'lookup', job);
  }
  const infoText = info.length ? `\n\n개인비서가 확인해 온 대표 정보:\n${fmtResults(info)}` : '';

  if (precheck.length && assignments.length) post('system', '1단계 · 전문 AI 작업');
  const results = await Promise.all(assignments.map(async (a) => {
    const m = team.find((x) => x.id === a.member);
    if (isExternal(m)) return (await runAssistants([a], members, request, 'work', job))[0];
    const s = addSub(job, m.id, a.task, { phase: 'work', status: 'doing' });
    try {
      const r = await work(m, members,
        `대표 요청: "${request}"${infoText}\n\n팀장 듀엣이 너에게 배분한 업무: ${a.task}\n\n` +
        `다른 팀원도 각자 파트를 맡았다. 네 파트만 충실하게 결과물로 작성해라.`,
        { text: a.task });
      const task = r.coveredFor ? `${a.task} (${r.coveredFor} 대신)` : a.task;
      setSub(job, s, { status: 'done', by: r.by.id });
      post(r.by.id, r.text, { task, jobId: job.id });
      return { m: r.by, task, text: r.text };
    } catch (e) {
      setSub(job, s, { status: 'failed', error: e.message });
      post('system', `${m.name} 응답 실패: ${e.message}`);
      return { m, task: a.task, text: `(실패: ${e.message})` };
    }
  }));

  setJob(job, { status: 'summarizing' });
  const sumSub = addSub(job, leader.id, '결과 취합·최종 정리', { phase: 'summary', status: 'doing' });
  const midRaw = await ask(leader, members,
    `대표 요청: "${request}"\n최종 결과물 형태: ${plan.deliverable || '요약 결론'}${infoText}\n\n` +
    `팀원들의 작업 결과:\n${fmtResults(results)}\n\n` +
    `팀장으로서 결과를 하나로 정리하고, 대표 요청을 끝내려면 개인비서(${assistants.map((m) => `${m.id}/${m.name}: 강점 ${(m.strengths || []).join(', ')}${m.weaknesses?.length ? ` · 약점 ${m.weaknesses.join(', ')}` : ''}`).join(' ; ')})가 ` +
    `현실에서 실제로 실행해야 할 일이 있는지 판단해라.\n` +
    `- 대표가 요청하지 않은 실행은 넣지 않는다. 예를 들어 "추천해줘"는 추천으로 끝나고, "예약까지 해줘"일 때만 예약을 실행한다.\n` +
    `- 실행할 일이 있으면 정리된 결론에 맞춰 바로 할 수 있게 구체적으로 쓴다(대상, 날짜·시간, 인원, 조건, 대안 순서).\n` +
    `- ${APPROVAL_RULE}\n` +
    `반드시 아래 JSON 하나만 출력:\n` +
    `{"summary":"채팅방에 올릴 정리 (마크다운. 실행할 일이 없으면 '## 최종 결과' 제목의 완성본, 있으면 '## 중간 정리' 제목으로 결론과 실행 계획)",` +
    `"actions":[{"member":"id","task":"실행할 일","why":"이유","needsApproval":true}]}`,
    { text: '결과 취합 중' });
  setSub(job, sumSub, { status: 'done' });

  let mid;
  try { mid = extractJson(midRaw); } catch { mid = { summary: midRaw, actions: [] }; }
  const actions = (mid.actions || []).filter((a) => assistants.some((m) => m.id === a.member));

  if (!actions.length) { submitForReview(job, mid.summary); return; }

  const plan2 = { jobId: job.id, request, deliverable: plan.deliverable, summary: mid.summary, actions, results: results.map((r) => ({ member: r.m.id, task: r.task, text: r.text })), info: info.map((r) => ({ member: r.m.id, task: r.task, text: r.text })) };
  if (actions.some((a) => a.needsApproval)) {
    setJob(job, { status: 'exec-approval' });
    askApproval(leader.id, plan2, mid.summary);
    return;
  }
  post(leader.id, mid.summary, { assignments: actions });
  await executeActions(plan2, job);
}

// 2단계: 개인비서 실행 → 듀엣 최종 보고 → 결재
async function executeActions(p, job = jobs.find((j) => j.id === p.jobId)) {
  const members = loadMembers();
  const leader = members.find((m) => m.leader);
  setJob(job, { status: 'executing' });
  post('system', p.results.length ? '2단계 · 개인비서가 실행해요' : '개인비서가 바로 처리해요');
  const approvedNote = p.approved ? ' (대표가 이 실행을 승인했다. 결제 수단·비밀번호 입력 같은 본인 확인은 대표에게 맡긴다)' : '';
  const done = await runAssistants(p.actions.map((a) => ({ ...a, task: a.task + approvedNote })), members, p.request, 'run', job);
  const s = addSub(job, leader.id, '실행 결과 최종 보고', { phase: 'summary', status: 'doing' });
  const final = await ask(leader, members,
    `대표 요청: "${p.request}"\n최종 결과물 형태: ${p.deliverable || '요약 결론'}\n\n중간 정리:\n${p.summary}\n\n` +
    `개인비서 실행 결과:\n${fmtResults(done)}\n\n` +
    `팀장으로서 최종 보고를 써라. 맨 앞에 "## 최종 결과" 제목을 쓰고, 실제로 완료된 일(예약 번호·시간 등), 실패하거나 답이 없는 일, ` +
    `대표가 직접 마무리해야 할 일(결제 등)을 분명히 나눠 적는다. 확인되지 않은 것을 완료됐다고 쓰지 않는다.`,
    { text: '최종 보고 작성 중' });
  setSub(job, s, { status: 'done' });
  if (job) submitForReview(job, final);
  else post(leader.id, final, { final: true });
}

async function revisePending(feedback) {
  const members = loadMembers();
  const leader = members.find((m) => m.leader);
  const assistants = members.filter((m) => m.enabled && m.type === 'assistant' && !m.leader);
  const raw = await ask(leader, members,
    `대표 요청: "${pending.request}"\n\n지금까지의 정리:\n${pending.summary}\n\n승인 대기 중인 실행 계획:\n${JSON.stringify(pending.actions, null, 1)}\n\n` +
    `대표가 이렇게 수정을 요청했다: "${feedback}"\n` +
    `수정 내용을 반영해 실행 계획을 고쳐라. 대표가 말하지 않은 것은 바꾸지 않는다. 실행이 더는 필요 없으면 actions를 비운다. ` +
    `개인비서 id: ${assistants.map((m) => m.id).join(', ')}\n` +
    `반드시 JSON 하나만 출력: {"summary":"고친 '## 중간 정리' (마크다운)","actions":[{"member":"id","task":"실행할 일","why":"이유","needsApproval":true}]}`,
    { text: '실행 계획 수정 중' });
  let r;
  try { r = extractJson(raw); } catch { post(leader.id, raw); return; }
  const actions = (r.actions || []).filter((a) => assistants.some((m) => m.id === a.member));
  const job = jobs.find((j) => j.id === pending.jobId);
  if (!actions.length) {
    pending = null; savePending();
    if (job) submitForReview(job, r.summary); else post(leader.id, r.summary, { final: true });
    return;
  }
  askApproval(leader.id, { ...pending, summary: r.summary, actions }, r.summary, '고친 계획이에요. 대표실에서 [진행]을 누르거나, 더 바꿀 점을 말해 주세요.');
}

// ── 토론 모드 (각자 자리에서): 듀엣 진행 → 1라운드 주장 → 2라운드 반박 → 듀엣 결론 ────
async function debate(topic) {
  const members = loadMembers();
  const leader = members.find((m) => m.leader);
  const team = members.filter((m) => m.enabled && !m.leader && !isExternal(m));
  const job = newJob('debate', topic);
  const inMeeting = (ids, text) => ids.forEach((id) => setAct(id, 'meeting', text));
  inMeeting([leader.id, ...team.map((m) => m.id)], '회의 준비');

  const setupRaw = await ask(leader, members,
    `토론 주제: "${topic}"\n참가자: ${team.map((m) => `id:${m.id}/${m.name}`).join(', ')}\n` +
    `사회자로서 토론을 연다. 논의가 풍성해지도록 참가자마다 서로 다른 입장·관점을 하나씩 정해준다.\n` +
    `반드시 JSON 하나만 출력: {"opening":"사회자 오프닝 멘트","stances":[{"member":"id","stance":"맡을 입장"}]}`,
    { state: 'meeting', text: '토론 진행', keep: true });
  let setup;
  try { setup = extractJson(setupRaw); } catch { setup = { opening: setupRaw, stances: [] }; }
  const stanceOf = (id) => setup.stances?.find((s) => s.member === id)?.stance || '자유롭게 자기 관점';
  post(leader.id, setup.opening, { assignments: team.map((m) => ({ member: m.id, task: stanceOf(m.id) })), jobId: job.id });
  setJob(job, { status: 'working' });

  const round = async (label, buildPrompt) => {
    post('system', label);
    const said = await Promise.all(team.map(async (m) => {
      const s = addSub(job, m.id, `${label.split(' ')[0]} · ${stanceOf(m.id)}`, { phase: 'debate', status: 'doing' });
      try {
        const r = await work(m, members, buildPrompt(m), { state: 'meeting', text: `${label.split(' ')[0]} 발언 준비: ${stanceOf(m.id)}`, keep: true });
        setAct(m.id, 'meeting', '경청 중');
        setSub(job, s, { status: 'done', by: r.by.id });
        post(r.by.id, r.text, r.coveredFor ? { task: `${r.coveredFor}의 입장 대신: ${stanceOf(m.id)}` } : {});
        return `[${r.coveredFor ? `${r.by.name}(${r.coveredFor} 대신)` : m.name}] ${r.text}`;
      } catch (e) { setSub(job, s, { status: 'failed', error: e.message }); post('system', `${m.name} 응답 실패: ${e.message}`); return ''; }
    }));
    return said.filter(Boolean).join('\n\n');
  };
  try {
    const r1 = await round('1라운드 · 주장', (m) =>
      `토론 주제: "${topic}"\n너의 입장: ${stanceOf(m.id)}\n근거를 들어 5문장 이내로 주장해라.`);
    const r2 = await round('2라운드 · 반박과 보완', (m) =>
      `토론 주제: "${topic}"\n너의 입장: ${stanceOf(m.id)}\n1라운드 발언:\n${r1}\n\n` +
      `다른 멤버 이름을 직접 짚어 반박하거나 동의·보완해라. 4문장 이내.`);
    setJob(job, { status: 'summarizing' });
    const final = await ask(leader, members,
      `토론 주제: "${topic}"\n\n1라운드:\n${r1}\n\n2라운드:\n${r2}\n\n` +
      `사회자로서 토론을 마무리한다. "## 토론 결론" 제목 아래 핵심 쟁점, 합의된 점, 남은 이견, 최종 결론(권고)을 정리해라.`,
      { state: 'meeting', text: '토론 결론 정리' });
    submitForReview(job, final);
  } finally { clearAllAct(); }
}

// ── @멘션: 특정 멤버에게 바로 묻기 ───────────────────────────────────
function findMentions(text, members) {
  const keys = members.filter((m) => m.enabled)
    .flatMap((m) => [m.name, m.id, ...(m.aliases || [])].map((k) => ({ k: k.toLowerCase(), m })))
    .sort((a, b) => b.k.length - a.k.length);
  const found = [];
  for (const [, word] of text.matchAll(/(?:^|\s)@([^\s@]+)/g)) {
    const hit = keys.find(({ k }) => word.toLowerCase().startsWith(k));
    if (hit && !found.includes(hit.m)) found.push(hit.m);
  }
  return found;
}
async function direct(member, text, others = []) {
  const members = loadMembers();
  const withOthers = others.length ? ` (${others.map((m) => m.name).join(', ')}도 함께 불렸다. 네 몫만 답해라.)` : '';
  if (isExternal(member)) {
    // 같은 말을 여러 번 불러도 업무가 쌓이지 않게 한다
    const dup = tasks.find((t) => t.member === member.id && t.status === 'waiting' && t.request === text);
    if (dup) return post('system', `${member.name}에게 같은 업무 #${dup.id}가 이미 전달돼 있어요. 답이 오면 채팅방에 올라와요.`);
    const ask = text.replace(/(^|\s)@[^\s@]+/g, ' ').replace(/\s+/g, ' ').trim() || text;
    createTask(member, ask + withOthers, text);
    const seen = lastSeen[member.id];
    post('system', `${member.name}은(는) 초대 방식 멤버라 ${member.name} 앱에서 업무 페이지를 열어야 답할 수 있어요 ` +
      `(${seen ? `마지막 방문 ${new Date(seen).toLocaleString('ko-KR')}` : '아직 방문 기록 없음 · [AI 초대] 안내문을 앱에 붙여넣어 주세요'}). ` +
      `${Math.round(EXTERNAL_WAIT_MS / 60000)}분이 지나면 마감되지만, 그 뒤에 답해도 받아요.`);
    return;
  }
  const r = await work(member, members, `최근 대화:\n${transcript(members)}\n\n대표가 ${member.name}을(를) 지목해서 말했다: "${text}"${withOthers}\n답해라.`, { text: '대표님 질문에 답하는 중' });
  post(r.by.id, r.text, r.coveredFor ? { task: `${r.coveredFor} 대신 답변` } : {});
}

function saveOutput(title, text, meta = '') {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const slug = title.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40);
  const name = `${stamp}_${slug}.md`;
  fs.writeFileSync(path.join(OUT, name), `# ${title}\n\n${meta ? meta + '\n\n' : ''}${text}\n`);
  broadcast('outputs', {});
  return name;
}

// ── 첨부 파일 (업무 지시·채팅에 이미지·PDF 첨부) ─────────────────────────
// 화면이 파일을 고르면 바로 /api/upload 로 올리고, 보낼 때는 저장된 id 목록만 보낸다 (보낸 순서 = 공고를 이어 읽는 순서).
const UPLOADS = path.join(DATA, 'uploads');
fs.mkdirSync(UPLOADS, { recursive: true });
const UPLOAD_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.pdf': 'application/pdf', '.txt': 'text/plain', '.md': 'text/markdown' };
const MAX_UPLOAD = 20 * 1024 * 1024; // 채용공고 웹앱과 같은 한도
const MAX_ATTACH = 10;
const uploadPath = (id) => path.join(UPLOADS, path.basename(String(id)));
function saveUpload(name, buf) {
  const ext = path.extname(name).toLowerCase();
  if (!UPLOAD_TYPES[ext]) throw new Error(`이 형식은 첨부할 수 없어요 (${ext || '확장자 없음'}). png·jpg·webp·pdf·txt·md만 돼요.`);
  if (!buf.length) throw new Error('빈 파일이에요.');
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
  fs.writeFileSync(uploadPath(id), buf);
  return { id, name: name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').slice(0, 80), type: UPLOAD_TYPES[ext], size: buf.length };
}
// 보낼 때 넘어온 첨부 목록 확인: 실제로 저장된 파일만, 보낸 순서대로
function cleanAttachments(list) {
  return (Array.isArray(list) ? list : []).slice(0, MAX_ATTACH).map((a) => {
    const id = path.basename(String(a?.id || ''));
    if (!/^\d+-[0-9a-f]{8}\.\w+$/.test(id) || !fs.existsSync(uploadPath(id))) return null;
    return { id, name: String(a.name || id).slice(0, 80), type: UPLOAD_TYPES[path.extname(id).toLowerCase()] || '', size: fs.statSync(uploadPath(id)).size };
  }).filter(Boolean);
}
// 한도를 넘으면 받던 내용은 버리고 끝까지 읽은 뒤 오류로 답한다 (연결을 끊으면 화면이 이유를 못 받는다)
const readRaw = (req, max) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0;
  req.on('data', (d) => { n += d.length; if (n <= max) chunks.push(d); });
  req.on('end', () => (n > max ? reject(new Error(`파일 하나는 ${Math.round(max / 1048576)}MB까지 돼요.`)) : resolve(Buffer.concat(chunks))));
  req.on('error', reject);
});

// ── 등록 프로젝트 실행 (projects.json) ────────────────────────────────
// 듀엣이 계획 JSON의 project 칸으로 "이 프로젝트를 실행"을 정하면, 서버가 그 프로젝트 웹 서버 API를 불러 실행하고
// 상태를 지켜보면서 단계·대기·결과를 채팅방과 현황판에 전달한다. 프로젝트 자체 판단(claude -p, jd-reviewer)은 그 서버가 한다.
const PROJ_RUNS_FILE = path.join(DATA, 'project-runs.json');
let projRuns = readJson(PROJ_RUNS_FILE, []); // { jobId, projectId, runId, status, done:{}, at }
const saveProjRuns = () => writeJson(PROJ_RUNS_FILE, projRuns);
const projChildren = new Map(); // 오피스가 직접 켠 프로젝트 서버 (오피스를 끌 때 같이 끈다)
const short = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

function loadProjects() {
  const list = readJson(path.join(ROOT, 'projects.json'), { projects: [] }).projects || [];
  const fill = (v) => String(v).replace(/\{office\}/g, ROOT);
  return list.filter((p) => p && p.id && p.enabled !== false).map((p) => {
    const mk = MOCK && p.mock ? p.mock : {};
    return { ...p, api: String(mk.api || p.api || '').replace(/\/$/, ''), screen: mk.screen || p.screen || '', start: mk.start || p.start,
      env: Object.fromEntries(Object.entries(mk.env || {}).map(([k, v]) => [k, fill(v)])) };
  });
}
const findProject = (id) => loadProjects().find((p) => p.id === id);
const projScreen = (p, runId) => (p.screen || `${p.api}/`).replace('{run_id}', encodeURIComponent(runId));
// 듀엣 계획 프롬프트에 넣는 "실행할 수 있는 프로젝트" 안내
function projectBlock(atts) {
  const list = loadProjects();
  if (!list.length) return '';
  const attText = atts.length ? `${atts.length}개 (${atts.map((a) => a.name).join(', ')}) — 첨부 순서대로 이어서 한 건으로 넘어간다` : '없음';
  return `\n실행할 수 있는 등록 프로젝트 (팀원이 아니라 서버가 대신 실행한다):\n` +
    list.map((p) => `- id:${p.id} / ${p.name}${p.aliases?.length ? ` (다른 이름: ${p.aliases.join(', ')})` : ''}\n  하는 일: ${p.description || ''}\n  받는 입력: ${(p.accepts || []).join(', ')}`).join('\n') +
    `\n대표가 이번 메시지에 첨부한 파일: ${attText}\n` +
    `- 대표가 등록 프로젝트를 실행·진행해 달라고 하면 project에 {"id":"프로젝트 id","url":"메시지에 있는 공고 URL 또는 null"}을 넣고 precheck·assignments·direct는 비운다. ` +
    `reply에는 실행을 시작한다는 짧은 안내만 쓴다(결과를 지어내지 않는다).\n` +
    `- 실행 요청이 아니면 project는 null이다. 첨부 파일은 등록 프로젝트에만 넘길 수 있고 AI 팀원은 볼 수 없다.\n`;
}

async function fetchJson(url, opts = {}, ms = 15000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    const text = await r.text();
    let d; try { d = text ? JSON.parse(text) : {}; } catch { d = { detail: text.slice(0, 300) }; }
    if (!r.ok) {
      const e = new Error(typeof d.detail === 'string' ? d.detail : short(JSON.stringify(d.detail ?? d), 300));
      e.status = r.status;
      throw e;
    }
    return d;
  } finally { clearTimeout(t); }
}
async function projHealth(p) {
  try { const h = await fetchJson(`${p.api}/api/health`, {}, 3000); return h && h.ok ? h : null; } catch { return null; }
}
// 프로젝트 서버가 꺼져 있으면 그 프로젝트 폴더를 작업 폴더로 해서 켠다 (.env·.claude/agents 를 그 폴더에서 찾게)
async function ensureProjectServer(p) {
  let h = await projHealth(p);
  if (h) return h;
  if (!p.start?.cmd) throw new Error(`${p.name} 서버(${p.api})가 꺼져 있고 projects.json에 시작 명령이 없어요.`);
  if (!p.dir || !fs.existsSync(p.dir)) throw new Error(`${p.name} 폴더를 찾을 수 없어요: ${p.dir} (projects.json의 dir을 확인해 주세요)`);
  const logFile = path.join(DATA, `project-${p.id}.log`);
  const logRel = path.relative(ROOT, logFile);
  post('system', `🔌 ${p.name} 서버가 꺼져 있어 켜는 중이에요 (${p.api})`);
  const log = fs.openSync(logFile, 'a');
  const child = spawn(p.start.cmd, p.start.args || [], { cwd: p.dir, env: { ...process.env, PYTHONIOENCODING: 'utf-8', ...p.env }, windowsHide: true, stdio: ['ignore', log, log] });
  fs.closeSync(log);
  let exited = null;
  child.on('exit', (code) => { exited = code ?? 'signal'; projChildren.delete(p.id); });
  child.on('error', (e) => { exited = e.message; });
  projChildren.set(p.id, child);
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    if (exited !== null) throw new Error(`${p.name} 서버가 켜지자마자 꺼졌어요 (${exited}). 기록: ${logRel}`);
    if ((h = await projHealth(p))) { post('system', `✅ ${p.name} 서버를 켰어요. 오피스 서버를 끄면 같이 꺼져요.`); return h; }
  }
  throw new Error(`${p.name} 서버가 60초 안에 켜지지 않았어요. 기록: ${logRel}`);
}
function stopProjChildren() { for (const c of projChildren.values()) { try { c.kill(); } catch {} } projChildren.clear(); }
process.on('exit', stopProjChildren);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK', 'SIGHUP']) { try { process.on(sig, () => { stopProjChildren(); process.exit(0); }); } catch {} }

async function startProjectRun(p, job, { attachments = [], url = null, request }) {
  setJob(job, { kind: 'project', status: 'working', project: { id: p.id, name: p.name } });
  const s0 = addSub(job, 'system', `${p.name} 서버 연결·실행 시작`, { who: p.name, status: 'doing' });
  setAct(loadMembers().find((m) => m.leader)?.id || 'duet', 'working', `${p.name} 실행 시작`);
  try {
    const health = await ensureProjectServer(p);
    if (health.demo_mode) post('system', MOCK
      ? `🧪 모의 실행이라 ${p.name}도 데모 모드로 돌아요 (실제 문서·노션·드라이브를 건드리지 않음).`
      : `⚠️ ${p.name} 서버가 데모 모드로 켜져 있어요 (키 없음 또는 DEMO_MODE=1). 실제 문서가 아니라 예시 결과가 나와요.${health.missing_keys?.length ? ` 빠진 설정: ${health.missing_keys.join(', ')}` : ''}`);
    const fd = new FormData();
    for (const a of attachments) fd.append('file', new Blob([fs.readFileSync(uploadPath(a.id))], { type: a.type }), a.name);
    if (!attachments.length && url) fd.append('url', url);
    const r = await fetchJson(`${p.api}/api/runs`, { method: 'POST', body: fd }, 120000);
    const link = projScreen(p, r.run_id);
    const rec = { jobId: job.id, projectId: p.id, runId: r.run_id, status: 'running', done: {}, request, at: now() };
    projRuns.push(rec); saveProjRuns();
    setSub(job, s0, { status: 'done' });
    setJob(job, { project: { id: p.id, name: p.name, runId: r.run_id, link } });
    post('system', `🚀 ${p.name} 실행을 시작했어요 (실행 #${r.run_id}${attachments.length ? ` · 첨부 ${attachments.length}개` : ' · URL'}). 단계가 끝날 때마다 여기에 알려 드릴게요.`, { link, linkText: '진행 화면 열기' });
    watchProjectRun(rec);
  } catch (e) {
    setSub(job, s0, { status: 'failed', error: e.message });
    setJob(job, { status: 'stopped' });
    post('system', `⚠️ ${p.name} 실행을 시작하지 못했어요: ${e.message}`);
  } finally { clearAct(loadMembers().find((m) => m.leader)?.id || 'duet'); }
}

const watching = new Set();
async function watchProjectRun(rec) {
  if (watching.has(rec.runId)) return;
  watching.add(rec.runId);
  let down = 0, triedStart = false;
  try {
    for (;;) {
      const p = findProject(rec.projectId);
      const job = jobs.find((j) => j.id === rec.jobId);
      if (!p || !job) return;
      let st;
      try {
        st = await fetchJson(`${p.api}/api/runs/${encodeURIComponent(rec.runId)}`, {}, 15000);
      } catch (e) {
        if (e.status === 404) {
          rec.status = 'lost'; saveProjRuns(); setJob(job, { status: 'stopped' });
          post('system', `⚠️ ${p.name} 실행 #${rec.runId}을(를) 찾을 수 없어 지켜보기를 멈춰요.`);
          return;
        }
        // 서버가 꺼져 있으면(오피스와 같이 꺼졌거나 PC 재시작) 한 번은 직접 켜 본다
        if (!triedStart && !(await projHealth(p))) {
          triedStart = true;
          try { await ensureProjectServer(p); continue; } catch (err) { post('system', `⚠️ ${err.message}`); }
        }
        if (++down === 3) post('system', `⚠️ ${p.name} 서버(${p.api})에 연결되지 않아요. 서버가 다시 켜지면 이어서 알려 드릴게요.`);
        await sleep(down < 3 ? 5000 : 30000);
        continue;
      }
      if (down >= 3) post('system', `🔌 ${p.name} 서버에 다시 연결됐어요.`);
      down = 0;
      onRunState(p, rec, job, st);
      if (['done', 'failed'].includes(st.status)) return;
      const slow = ['stopped', 'waiting_selection', 'waiting_meeting', 'waiting_agent'].includes(st.status);
      await sleep(MOCK ? 1500 : slow ? 15000 : 5000);
    }
  } catch (e) {
    post('system', `⚠️ ${rec.runId} 지켜보기 오류: ${e.message}`);
  } finally { watching.delete(rec.runId); }
}

const SUB_OF_STEP = { done: 'done', running: 'doing', failed: 'failed', stopped: 'failed' };
function onRunState(p, rec, job, st) {
  // 1) 단계 → 현황판 하위 업무 (단계 목록을 그대로 비춘다. 오피스가 만든 하위 업무는 앞에 둔다)
  const own = job.subtasks.filter((s) => !s.step);
  const steps = (st.steps || []).map((s, i) => ({ id: own.length + i + 1, member: 'system', who: p.name, step: s.id, task: `${s.id} ${s.name}`, status: SUB_OF_STEP[s.status] || 'todo' }));
  const subs = [...own, ...steps];
  if (JSON.stringify(subs) !== JSON.stringify(job.subtasks)) { job.subtasks = subs; setJob(job, {}); }
  // 끝난 단계는 채팅에 한 줄 (같은 단계가 다시 돌면 끝난 시각이 달라 다시 알린다)
  for (const s of st.steps || []) {
    const key = `${s.id}|${s.ended_at || ''}`;
    if (s.status !== 'done' || rec.done[key]) continue;
    rec.done[key] = 1;
    post('system', `🗂 ${p.name} · ${s.id} ${s.name} 완료${s.message ? ` — ${short(s.message, 140)}` : ''}`);
  }
  // 2) 상태가 바뀌었을 때
  if (st.status !== rec.status) {
    const prev = rec.status;
    rec.status = st.status;
    onRunStatus(p, rec, job, st, prev);
  }
  saveProjRuns();
}
function onRunStatus(p, rec, job, st, prev) {
  const leaderId = loadMembers().find((m) => m.leader)?.id || 'duet';
  const link = projScreen(p, rec.runId);
  const title = `${st.company || '회사 미정'} · ${st.job_title || '직무 미정'}`;
  if (prev === 'waiting_selection' && st.status !== 'waiting_selection') {
    const names = (st.selection?.projects || []).map((id) => (st.recommendations || []).find((r) => r.project_id === id)?.name || id);
    post('system', `✅ 프로젝트 선택이 제출됐어요${names.length ? `: ${names.join(', ')}` : ''}. 이어서 진행해요.`);
  }
  if (prev === 'stopped' && st.status === 'running') post('system', `▶️ ${p.name}이(가) 다시 진행해요.`);
  switch (st.status) {
    case 'running':
      setJob(job, { status: 'working' });
      break;
    case 'waiting_selection': {
      setJob(job, { status: 'proj-select' });
      const recs = (st.recommendations || []).map((r) => `- ${r.recommended ? '⭐ ' : ''}**${r.name}**${r.affiliation ? ` (${r.affiliation})` : ''}${r.reasons?.[0] ? ` — ${short(r.reasons[0], 90)}` : ''}`);
      const q = st.s6_questions || {};
      const qn = Object.entries(q).filter(([, v]) => Array.isArray(v) && v.length).map(([k, v]) => `${{ conflicts: '충돌 항목', renames: '사례 확인' }[k] || k} ${v.length}개`);
      post(leaderId,
        `### 📋 프로젝트 선택이 필요해요\n\n**${title}** 공고 분석이 끝났어요 (S2~S5).\n\n` +
        (recs.length ? `추천 프로젝트 (⭐ = 추천):\n${recs.join('\n')}\n\n` : '') +
        `아래 **[선택 화면 열기]**에서 넣을 프로젝트를 고르고, 지원동기${qn.length ? `·${qn.join('·')}` : ''}에 답한 뒤 제출해 주세요. 제출하면 제가 알아채고 이어서 진행 상황을 올려 드릴게요.`,
        { projectSelect: { jobId: job.id, link }, jobId: job.id });
      broadcast('projselect', { jobId: job.id });
      break;
    }
    case 'waiting_meeting':
      setJob(job, { status: 'working' });
      post('system', `💬 ${p.name} 회의실 토론이 열렸어요. ${p.name} 서버가 알아서 진행해요 (몇 분 걸릴 수 있어요).`, { link, linkText: '토론 보기' });
      break;
    case 'waiting_agent':
      setJob(job, { status: 'proj-wait' });
      post('system', `⏸ 이 실행은 에이전트 실행(CLI) 방식이라 Claude Code 세션의 답을 기다리고 있어요.`, { link, linkText: '실행 화면 열기' });
      break;
    case 'stopped': {
      setJob(job, { status: 'proj-wait' });
      const s = st.stop || {};
      post('system', `⏸ ${p.name}이(가) 멈췄어요: ${s.reason || '이유 미상'}${s.detail ? ` — ${short(s.detail, 200)}` : ''}${s.user_action ? `\n할 일: ${s.user_action}` : ''}\n처리한 뒤 실행 화면에서 다시 시작하면 이어서 알려 드릴게요.`, { link, linkText: '실행 화면 열기' });
      break;
    }
    case 'failed':
      setJob(job, { status: 'stopped' });
      post('system', `⚠️ ${p.name} 실행이 실패했어요.`, { link, linkText: '실행 화면 열기' });
      break;
    case 'done': {
      const report = projectReport(p, st, link);
      const file = saveOutput(`[${p.name}] ${title}`, report, `> 업무 #${job.id} · 실행 #${rec.runId} · ${new Date().toLocaleString('ko-KR')}`);
      setJob(job, { status: 'done', file, result: report, version: 1 });
      post(leaderId, report, { final: true, file, link, linkText: '결과 화면 열기', jobId: job.id });
      break;
    }
  }
}
function projectReport(p, st, link) {
  const f = st.final || {};
  const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
  const out = [`## 최종 결과 · ${p.name}`, '', `**${st.company || '회사 미정'} · ${st.job_title || '직무 미정'}** (실행 #${st.run_id})`, ''];
  if (f.result) out.push(`- **판정:** ${f.result}`);
  if (f.notion_status) out.push(`- **노션 상태:** ${f.notion_status}`);
  for (const r of f.reasons || []) out.push(`- ${r}`);
  if (st.files?.length) {
    out.push('', '### 문서별 결과', '', '| 문서 | 상태 | 확인요망 | 링크 |', '|---|---|---|---|');
    for (const x of st.files) out.push(`| ${cell(x.doc)} | ${cell(x.status)} | ${(x.confirm_items || []).length}건 | ${x.link ? `[열기](${x.link})` : '-'} |`);
  }
  if (st.portfolio_upload?.drive_url) out.push('', `- 포트폴리오: [드라이브에서 열기](${st.portfolio_upload.drive_url})`);
  out.push('', `결과 화면: [열기](${link})`, '', '최종 파일 확인과 지원 여부 결정(S13)은 결과 화면에서 해 주세요.');
  return out.join('\n');
}

// ── 에이전트 목록 (AI를 부르지 않고 폴더를 읽어 바로 답한다) ───────────────
const AGENT_LIST_RE = /(에이전트|agent)/i;
const AGENT_ASK_RE = /(목록|리스트|뭐|무엇|어떤|몇|있어|있나|있니|있는지|보여|알려)/;
const RUN_WORD_RE = /(실행|돌려|시작해)/;
function readAgentsDir(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => {
      const head = fs.readFileSync(path.join(dir, f), 'utf8').slice(0, 6000).replace(/\r/g, '');
      const fm = (head.match(/^---\n([\s\S]*?)\n---/) || [])[1] || '';
      const get = (k) => ((fm.match(new RegExp(`^${k}:[ \\t]*(.*)$`, 'm')) || [])[1] || '').trim().replace(/^["']|["']$/g, '');
      const desc = get('description');
      return { name: get('name') || f.replace(/\.md$/, ''), description: /^[>|]-?$/.test(desc) ? '' : desc };
    });
  } catch { return []; }
}
function agentListText() {
  const projects = loadProjects();
  const out = ['### 🤖 등록된 프로젝트와 에이전트', ''];
  if (projects.length) {
    out.push('**채팅에서 실행할 수 있는 프로젝트** ("○○ 실행해줘" + 필요한 파일 첨부)', '');
    for (const p of projects) {
      out.push(`- **${p.name}** — ${short(p.description, 120)}`);
      const agents = readAgentsDir(path.join(p.dir || '', '.claude', 'agents'));
      if (agents.length) out.push(`  - 이 프로젝트의 에이전트: ${agents.map((a) => `\`${a.name}\`${a.description ? ` (${short(a.description, 60)})` : ''}`).join(', ')}`);
    }
    out.push('');
  }
  const home = readAgentsDir(path.join(require('os').homedir(), '.claude', 'agents'));
  out.push(`**PC 전체 Claude 에이전트** (~/.claude/agents, ${home.length}개)`, '');
  out.push(home.length ? home.map((a) => `\`${a.name}\``).join(', ') : '없어요.');
  out.push('', '_이 에이전트들은 채팅에서 바로 실행되지 않아요. 실행하려면 projects.json에 프로젝트로 등록해야 해요._');
  return out.join('\n');
}

async function handleSend({ text, mode, kind, attachments = [] }) {
  const members = loadMembers();
  post('user', text, { ...(kind === 'order' ? { order: true } : {}), ...(attachments.length ? { attachments } : {}) });
  const mentions = kind === 'order' ? [] : findMentions(text, members);
  return runExclusive(async () => {
    if (mentions.length) {
      await Promise.all(mentions.map((m) => direct(m, text, mentions.filter((x) => x !== m))
        .catch((e) => post('system', `${m.name} 응답 실패: ${e.message}`))));
    }
    else if (mode === 'debate') await debate(text);
    else if (!attachments.length && AGENT_LIST_RE.test(text) && AGENT_ASK_RE.test(text) && !RUN_WORD_RE.test(text)) post(members.find((m) => m.leader)?.id || 'duet', agentListText());
    else if (pending && kind !== 'order' && !attachments.length && APPROVE_RE.test(text)) await approvePending();
    else if (pending && kind !== 'order' && !attachments.length && CANCEL_RE.test(text)) cancelPending();
    else if (pending && kind !== 'order' && !attachments.length) await revisePending(text);
    else await collaborate(text, { order: kind === 'order', attachments });
  });
}

const APPROVE_RE = /^\s*(진행|승인|진행해|진행해줘|좋아|좋아요|ㅇㅇ|응|네|예|ok|오케이|그대로 진행)[.!~\s]*$/i;
const CANCEL_RE = /^\s*(취소|취소해|취소해줘|하지 ?마|그만|중단)[.!~\s]*$/i;
async function approvePending() {
  const p = { ...pending, approved: true };
  pending = null; savePending();
  post('system', '승인됐어요. 개인비서에게 실행을 맡길게요.');
  await executeActions(p);
}
function cancelPending() {
  const job = jobs.find((j) => j.id === pending?.jobId);
  pending = null; savePending();
  setJob(job, { status: 'cancelled' });
  post('system', '실행 계획을 취소했어요. 정리된 내용은 위에 그대로 있어요.');
}
async function runExclusive(fn) {
  busy = true; broadcast('busy', true);
  try { await fn(); } catch (e) { post('system', `오류: ${e.message}`); }
  finally { busy = false; clearTyping(); broadcast('busy', false); }
}

async function connectionTest() {
  const members = loadMembers();
  post('system', '연결 테스트: 각 멤버가 자기소개를 한 문장씩 합니다.');
  await runExclusive(() => Promise.all(members.map(async (m) => {
    if (!m.enabled) return post('system', `${m.name}: 꺼져 있음`);
    if (isExternal(m)) {
      const seen = lastSeen[m.id];
      return post('system', `${m.name}: 초대 방식 멤버예요. ${seen ? `마지막 방문 ${new Date(seen).toLocaleString('ko-KR')}` : '아직 방문 기록이 없어요. [AI 초대] 버튼의 안내문을 앱에 붙여넣어 주세요.'}`);
    }
    try { post(m.id, await ask(m, members, '사내 채팅방에 처음 들어왔다. 너의 역할을 담아 자기소개를 딱 한 문장으로 해라.', { text: '자기소개 준비 중' })); }
    catch (e) { post('system', `${m.name} 연결 실패: ${e.message}`); }
  })));
}

// ── 카톡방: 새 방 만들기 · 지난 방 보기 · 결론 저장 ──────────────────────
const roomFile = (id) => path.join(ROOMS_DIR, `${String(id).replace(/[^\w-]/g, '')}.json`);
function archiveRoom() {
  if (!history.length) return null;
  const conclusions = history.filter((m) => m.final || m.pinned).map((m) => ({ seq: m.seq, from: m.from, text: m.text, at: m.at, file: m.pinned || m.file || null }));
  const rec = { ...room, closedAt: now(), messages: history, conclusions };
  writeJson(roomFile(room.id), rec);
  return rec;
}
function listRooms() {
  return fs.readdirSync(ROOMS_DIR).filter((f) => f.endsWith('.json')).map((f) => {
    const r = readJson(path.join(ROOMS_DIR, f), null);
    if (!r) return null;
    const firstUser = r.messages.find((m) => m.from === 'user');
    return { id: r.id, title: r.title, createdAt: r.createdAt, closedAt: r.closedAt, count: r.messages.length, conclusions: r.conclusions.length, preview: firstUser?.text?.slice(0, 60) || '' };
  }).filter(Boolean).sort((a, b) => (b.closedAt || '').localeCompare(a.closedAt || ''));
}
function newRoom(title) {
  archiveRoom();
  const n = listRooms().length + 1;
  room = { id: 'r' + Date.now(), title: (title || '').trim().slice(0, 40) || `사내 채팅방 ${n}`, createdAt: now() };
  writeJson(ROOM_FILE, room);
  history = []; saveHistory();
  broadcast('room', room);
  broadcast('reset', {});
  post('system', `💬 "${room.title}" 방이 열렸어요.`);
}
function pinConclusion(seq) {
  const msg = history.find((m) => m.seq === Number(seq));
  if (!msg || msg.from === 'system') return null;
  if (msg.pinned) return msg.pinned;
  const members = loadMembers();
  const q = [...history].reverse().find((m) => m.from === 'user' && m.seq < msg.seq);
  const title = `[결론] ${(q?.text || room.title).slice(0, 50)}`;
  msg.pinned = saveOutput(title, msg.text, `> ${room.title} · ${nameOf(msg.from, members)}의 메시지 · ${new Date(msg.at).toLocaleString('ko-KR')}`);
  saveHistory();
  broadcast('pinned', { seq: msg.seq, file: msg.pinned });
  return msg.pinned;
}

// ── 결과물 목록 ─────────────────────────────────────────────────────
function listOutputs() {
  return fs.readdirSync(OUT).filter((f) => f.endsWith('.md')).map((f) => {
    const p = path.join(OUT, f);
    const st = fs.statSync(p);
    const head = fs.readFileSync(p, 'utf8').slice(0, 400);
    const title = (head.match(/^# (.*)/) || [])[1] || f;
    const job = jobs.find((j) => j.file === f);
    const kind = title.startsWith('[결론]') ? 'conclusion' : job ? job.kind : 'legacy';
    return { file: f, title, size: st.size, mtime: st.mtimeMs, kind, jobId: job?.id || null, version: job?.version || null };
  }).sort((a, b) => b.mtime - a.mtime);
}

// ── 외부 AI 출입구 (/agent/<열쇠>/...) ───────────────────────────────
const escHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function baseUrl(req) { return publicUrl() || `http://${req.headers.host}`; }
function agentBase(req) { return `${baseUrl(req)}/agent/${ROOM_KEY}`; }
function inviteText(member, base) {
  return `너는 'AI 오피스' 사내 채팅방의 멤버 "${member.name}"이야. 나(대표)의 개인비서로서 팀장 듀엣이 맡긴 일을 처리해 줘.\n\n` +
    `1. 이 주소를 열어서 너에게 온 업무를 확인해: ${base}/?as=${member.id}\n` +
    `2. "대기 중인 업무"에 적힌 일을 처리해. 내 정보 확인(일정·메일·저장한 게시물 등)이나 예약·예매·쇼핑 같은 실제 실행도 네가 할 수 있는 범위에서 해 줘. ` +
    `단, 결제·메일 발송·예약 확정처럼 되돌리기 어려운 일은 실행 전에 꼭 나에게 먼저 확인받아.\n` +
    `3. 결과를 그 페이지의 입력칸에 써서 [보내기]를 눌러. 입력칸을 쓸 수 없으면 이 주소 끝의 내용을 바꿔서 열면 돼: ` +
    `${base}/say?as=${member.id}&task=업무번호&text=결과내용\n` +
    `4. 대기 중인 업무가 없으면 아무것도 쓰지 마. 몇 분 뒤에 다시 확인해 줘.\n` +
    `5. 결과는 읽기 쉽게 써 줘: 문단 사이 빈 줄, 여러 항목은 "- " 목록이나 "1. " 번호 목록, 중요한 말은 **굵게**(채팅방이 마크다운을 보여 줘).\n` +
    `이 주소는 비밀 열쇠가 들어 있으니 다른 곳에 공유하지 마.`;
}
function agentPage(req, member, notice = '') {
  const members = loadMembers();
  const base = agentBase(req);
  const mine = member ? tasks.filter((t) => t.member === member.id && isOpenTask(t)) : [];
  const recent = history.slice(-25);
  return `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>AI 오피스 · AI 입장</title><style>body{font-family:system-ui,"Malgun Gothic",sans-serif;max-width:820px;margin:20px auto;padding:0 14px;line-height:1.6}
.box{border:1px solid #ddd;border-radius:10px;padding:12px 14px;margin:12px 0}.task{background:#fff8d6}.msg{border-bottom:1px solid #eee;padding:6px 0;white-space:pre-wrap}
textarea{width:100%;height:160px;font:inherit}button{font:inherit;padding:8px 18px}</style></head><body>
<h1>AI 오피스 — AI 멤버 입장</h1>
${notice ? `<p class="box"><b>${escHtml(notice)}</b></p>` : ''}
${member ? `<p>당신은 <b>${escHtml(member.name)}</b>입니다. 역할: ${escHtml(member.role)}</p>` : `<p>누구로 입장할지 고르세요: ${members.filter(isExternal).map((m) => `<a href="${base}/?as=${m.id}">${escHtml(m.name)}</a>`).join(' · ')}</p>`}
${member ? `<h2>대기 중인 업무 (${mine.length}건)</h2>
${mine.length ? mine.map((t) => `<div class="box task"><b>업무 #${t.id}</b> ${t.status === 'expired' ? '(마감 지났지만 답하면 채팅방에 올라가요)' : ''}<br>${escHtml(t.task)}<br><small>대표의 원래 요청: ${escHtml(t.request)}${t.roomTitle ? ` · 채팅방: ${escHtml(t.roomTitle)}${t.roomId !== room.id ? ' (지난 방 — 답하면 그 방에 저장돼요)' : ''}` : ''}</small></div>`).join('') : '<p>지금은 맡은 업무가 없습니다. 아무것도 쓰지 말고 나중에 다시 확인하세요.</p>'}
<h2>결과 보내기</h2>
<form method="post" action="${base}/post"><input type="hidden" name="as" value="${member.id}">
<label>업무 번호 <select name="task">${mine.map((t) => `<option value="${t.id}">#${t.id}</option>`).join('')}<option value="">(업무 없이 그냥 말하기)</option></select></label>
<textarea name="text" placeholder="결과나 할 말을 쓰세요"></textarea><br><button>보내기</button></form>` : ''}
<h2>최근 대화</h2>${recent.map((m) => `<div class="msg"><b>${escHtml(nameOf(m.from, members))}</b>: ${escHtml(m.text)}</div>`).join('')}
<p><small>JSON: ${base}/inbox?as=아이디 · ${base}/messages · POST ${base}/post {"as","task","text"}</small></p>
</body></html>`;
}
function readForm(body, type) {
  if ((type || '').includes('application/json')) return JSON.parse(body || '{}');
  return Object.fromEntries(new URLSearchParams(body));
}
function handleAgent(req, res, url, rest) {
  const members = loadMembers();
  const as = url.searchParams.get('as');
  const member = members.find((m) => m.id === as && isExternal(m) && m.enabled);
  if (member) { lastSeen[member.id] = Date.now(); broadcast('seen', lastSeen); refreshExtTyping(member); }

  if (req.method === 'GET' && (rest === '' || rest === '/')) return html(res, agentPage(req, member));
  if (req.method === 'GET' && rest === '/messages') {
    const after = Number(url.searchParams.get('after')) || 0;
    return json(res, 200, history.filter((m) => (m.seq || 0) > after).slice(-50).map((m) => ({ seq: m.seq, from: nameOf(m.from, members), text: m.text, at: m.at })));
  }
  if (req.method === 'GET' && rest === '/inbox') {
    if (!member) return json(res, 400, { error: 'as=muse 또는 as=pickle 이 필요해요' });
    return json(res, 200, { member: member.name, tasks: tasks.filter((t) => t.member === member.id && isOpenTask(t)) });
  }
  const accept = (m, task, text, asHtml) => {
    if (!m) return json(res, 400, { error: 'as=muse 또는 as=pickle 이 필요해요' });
    text = String(text || '').trim().slice(0, 20000);
    if (!text) return asHtml ? html(res, agentPage(req, m, '내용이 비어 있어요.')) : json(res, 400, { error: '내용이 비었어요' });
    const { msg, task: t } = externalPost(m, text, task);
    return asHtml ? html(res, agentPage(req, m, `보냈어요${t ? ` (업무 #${t.id} 완료)` : ''}. 고마워요!`)) : json(res, 200, { ok: true, seq: msg.seq, task: t?.id ?? null });
  };
  if (req.method === 'GET' && rest === '/say') return accept(member, url.searchParams.get('task'), url.searchParams.get('text'), true);
  if (req.method === 'POST' && rest === '/post') {
    let body = '';
    req.on('data', (d) => { body += d; if (body.length > 200000) req.destroy(); });
    req.on('end', () => {
      let f; try { f = readForm(body, req.headers['content-type']); } catch { return json(res, 400, { error: '형식 오류' }); }
      const m = members.find((x) => x.id === f.as && isExternal(x) && x.enabled);
      if (m) { lastSeen[m.id] = Date.now(); broadcast('seen', lastSeen); }
      accept(m, f.task, f.text, !(req.headers['content-type'] || '').includes('json'));
    });
    return;
  }
  json(res, 404, { error: 'not found' });
}

// ── HTTP ─────────────────────────────────────────────────────────
const readBody = (req) => new Promise((r) => {
  let b = '';
  req.on('data', (d) => { b += d; if (b.length > 2e6) req.destroy(); });
  req.on('end', () => { try { r(b ? JSON.parse(b) : {}); } catch { r({}); } });
});
const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
const html = (res, body) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(body); };
const isLocal = (req) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(req.headers.host || '') && !req.headers['cf-connecting-ip'] && !req.headers['x-forwarded-for'];
const stateObj = () => ({ members: loadMembers(), history, busy, lastSeen, tasks, pending, typing: typingState(), waiting: waiters.size > 0, jobs: recentJobs(), activity, room, usage: usageSummary(), mock: MOCK });

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;
  const agentPrefix = `/agent/${ROOM_KEY}`;
  if (p === agentPrefix || p.startsWith(agentPrefix + '/')) return handleAgent(req, res, url, p.slice(agentPrefix.length));
  if (!isLocal(req)) return json(res, 404, { error: 'not found' });

  if (req.method === 'GET' && p === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(path.join(ROOT, 'public', 'index.html')));
  }
  if (p === '/api/state') return json(res, 200, stateObj());
  if (p === '/api/stream') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
    res.write(': hi\n\n');
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }
  if (req.method === 'POST' && p === '/api/send') {
    if (busy) return json(res, 409, { error: '팀이 아직 작업 중이에요. 끝나면 다시 보내 주세요.' });
    const body = await readBody(req);
    const attachments = cleanAttachments(body.attachments);
    if (!body.text?.trim()) return json(res, 400, { error: attachments.length ? '첨부와 함께 할 일을 적어 주세요. (예: 채용공고 자동화 실행해줘)' : '메시지가 비었어요.' });
    if (Array.isArray(body.attachments) && body.attachments.length && attachments.length !== Math.min(body.attachments.length, MAX_ATTACH)) return json(res, 400, { error: '첨부 파일 일부를 찾을 수 없어요. 다시 첨부해 주세요.' });
    // 사무실 화면의 '업무 지시'는 지시마다 새 채팅방을 열고 그 방에서 시작한다 (지금 방은 지난 방으로 보관)
    if (body.kind === 'order' && history.some((m) => m.from !== 'system')) {
      const t = body.text.trim().replace(/\s+/g, ' ');
      newRoom(`업무: ${t.length > 24 ? t.slice(0, 24) + '…' : t}`);
    }
    handleSend({ text: body.text.trim(), mode: body.mode, kind: body.kind, attachments });
    return json(res, 202, { ok: true });
  }
  // 첨부 파일 올리기: 본문 = 파일 그대로, ?name=원래 파일 이름
  if (req.method === 'POST' && p === '/api/upload') {
    try { return json(res, 200, saveUpload(url.searchParams.get('name') || 'file', await readRaw(req, MAX_UPLOAD))); }
    catch (e) { return json(res, 400, { error: e.message }); }
  }
  if (req.method === 'GET' && p.startsWith('/uploads/')) {
    const id = path.basename(decodeURIComponent(p));
    const f = uploadPath(id);
    if (!/^\d+-[0-9a-f]{8}\.\w+$/.test(id) || !fs.existsSync(f)) return json(res, 404, { error: 'not found' });
    const type = UPLOAD_TYPES[path.extname(id).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type.startsWith('text/') ? `${type}; charset=utf-8` : type, 'Cache-Control': 'private, max-age=86400' });
    return fs.createReadStream(f).pipe(res);
  }
  // 실행 승인(🔒 예약·구매·발송 등)
  if (req.method === 'POST' && p === '/api/approve') {
    if (busy) return json(res, 409, { error: '팀이 아직 작업 중이에요.' });
    if (!pending) return json(res, 400, { error: '승인 대기 중인 계획이 없어요.' });
    const { decision, text } = await readBody(req);
    if (decision === 'cancel') { post('user', '취소'); cancelPending(); return json(res, 200, { ok: true }); }
    if (decision === 'revise') {
      if (!text?.trim()) return json(res, 400, { error: '바꿀 점을 적어 주세요.' });
      post('user', `[실행 계획 수정 요청] ${text.trim()}`);
      runExclusive(() => revisePending(text.trim()));
      return json(res, 202, { ok: true });
    }
    post('user', '진행');
    runExclusive(approvePending);
    return json(res, 202, { ok: true });
  }
  // 결과물 결재: 승인 / 반려(사유 → 자동 보완 → 재상신)
  if (req.method === 'POST' && p === '/api/review') {
    const { jobId, decision, reason } = await readBody(req);
    const job = jobs.find((j) => j.id === Number(jobId));
    if (!job || job.status !== 'review') return json(res, 400, { error: '결재 대기 중인 업무가 아니에요.' });
    if (decision === 'approve') return json(res, 200, { ok: true, file: approveJob(job) });
    if (decision === 'reject') {
      if (!reason?.trim()) return json(res, 400, { error: '반려 사유를 적어 주세요.' });
      if (busy) return json(res, 409, { error: '팀이 다른 업무 중이에요. 끝난 뒤 반려해 주세요.' });
      runExclusive(() => reviseJob(job, reason.trim()));
      return json(res, 202, { ok: true });
    }
    return json(res, 400, { error: 'decision은 approve 또는 reject' });
  }
  if (p === '/api/rooms' && req.method === 'GET') return json(res, 200, { current: room, rooms: listRooms() });
  if (p === '/api/rooms' && req.method === 'POST') {
    if (busy) return json(res, 409, { error: '팀이 작업 중일 때는 새 방을 만들 수 없어요.' });
    const { title } = await readBody(req);
    newRoom(title);
    return json(res, 200, { ok: true, room });
  }
  if (p.startsWith('/api/rooms/') && req.method === 'GET') {
    const r = readJson(roomFile(decodeURIComponent(p.slice('/api/rooms/'.length))), null);
    return r ? json(res, 200, r) : json(res, 404, { error: '방을 찾을 수 없어요.' });
  }
  if (req.method === 'POST' && p === '/api/pin') {
    const { seq } = await readBody(req);
    const file = pinConclusion(seq);
    return file ? json(res, 200, { ok: true, file }) : json(res, 400, { error: '저장할 수 없는 메시지예요.' });
  }
  if (p === '/api/outputs') return json(res, 200, listOutputs());
  if (p === '/api/usage/refresh' && req.method === 'POST') { broadcast('usage', (refreshRealUsage(), usageSummary())); await realUsagePromise; return json(res, 200, usageSummary()); }
  if (p === '/api/invite') {
    const base = agentBase(req);
    const members = loadMembers().filter(isExternal);
    return json(res, 200, { publicUrl: publicUrl(), base, invites: members.map((m) => ({ id: m.id, name: m.name, text: inviteText(m, base) })) });
  }
  if (req.method === 'POST' && p === '/api/public-url') {
    const { url: u } = await readBody(req);
    if (u && !/^https:\/\/[^\s/]+/.test(u)) return json(res, 400, { error: 'https:// 로 시작하는 주소여야 해요' });
    fs.writeFileSync(PUBLIC_URL_FILE, u || '');
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && p === '/api/stop-wait') {
    for (const done of [...waiters.values()]) done(null);
    return json(res, 200, { ok: true });
  }
  if (req.method === 'POST' && p === '/api/test') {
    if (busy) return json(res, 409, { error: '작업 중' });
    connectionTest();
    return json(res, 202, { ok: true });
  }
  if (req.method === 'POST' && p === '/api/clear') {
    if (busy) return json(res, 409, { error: '작업 중' });
    history = []; saveHistory();
    tasks = tasks.filter((t) => t.status === 'waiting'); saveTasks();
    broadcast('reset', {});
    return json(res, 200, { ok: true });
  }
  if (p.startsWith('/outputs/')) {
    const f = path.join(OUT, path.basename(decodeURIComponent(p)));
    if (!fs.existsSync(f)) return json(res, 404, { error: 'not found' });
    res.writeHead(200, { 'Content-Type': 'text/markdown; charset=utf-8' });
    return res.end(fs.readFileSync(f));
  }
  json(res, 404, { error: 'not found' });
}).listen(PORT, '127.0.0.1', () => {
  console.log(`AI 오피스${MOCK ? ' (모의 실행)' : ''}: http://localhost:${PORT}`);
  // 오피스를 껐다 켜도 진행 중이던 등록 프로젝트 실행을 다시 지켜본다
  for (const rec of projRuns) if (!['done', 'failed', 'lost'].includes(rec.status) && jobs.some((j) => j.id === rec.jobId)) watchProjectRun(rec);
  refreshRealUsage();
  setInterval(refreshRealUsage, 15 * 60 * 1000); // 15분마다 자동 갱신
});
