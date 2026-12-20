/**
 * 방명록 + 축하 꽃다발 + 축하 불빛 백엔드 — Google Apps Script (구글 시트에 저장)
 *
 * 설치 방법은 tools/GUESTBOOK.md 참고.
 * 코드를 바꾼 뒤에는 [배포] → [배포 관리] → 연필(수정) → 버전 "새 버전" → [배포] 를 눌러야 반영됩니다. (주소는 그대로)
 *
 * 방명록 시트 열: A 시간 | B 이름 | C 메시지 | D 숨김(아무 글자나 적으면 목록에서 제외)
 * 방명록은 두 권입니다. 서로의 글은 보이지 않습니다.
 *   - 'guestbook'      : 길드용 (요청에 book=guild 가 붙어 올 때). 처음부터 쓰던 탭이며 길드원 글이 이미 있음
 *   - 'guestbook-main' : 젊은 하객용 + 어르신용 (기본)
 *
 * 꽃다발·불빛 (요청에 kind 가 붙어 올 때만 동작. 탭은 처음 쓰일 때 자동으로 생깁니다)
 *   - 'bouquet' : A 시간 | B 이름 | C 리본 문구 | D 꽃 종류 | E 숨김
 *   - 'cheer'   : A2 칸에 축하 불빛 누적 횟수
 *   - 'cake-rank' : 케이크 쌓기 순위. A 시간(최고 기록을 세운 때) | B 이름 | C 최고 단수 | D 기기 번호 | E 숨김
 *                   기기마다 한 줄이고, 더 높은 기록이 오면 그 줄이 바뀝니다. C열로 내림차순 정렬하면 순위가 보입니다.
 *                   청첩장 화면에는 1~3등의 단수만 보이고 이름은 이 시트에서만 볼 수 있습니다.
 *                   E열에 아무 글자나 적으면 그 줄은 순위에서 빠집니다(신랑·신부 본인 기록, 장난 기록 등).
 *   - 'cake'    : (예전 방식, 지금은 쓰지 않음) A2 칸에 전체 최고 기록
 */
const SHEET_NAME = 'guestbook-main';
const BOOKS = { guild: 'guestbook' };      // book 값 → 시트 탭 이름. 목록에 없는 값은 기본 방명록으로
const MAX_NAME = 20, MAX_MSG = 300, MAX_LIST = 300;
const MAX_POSTS_PER_MIN = 20;          // 전체 기준 분당 등록 한도(도배 방지)

const BOUQUET_SHEET = 'bouquet', CHEER_SHEET = 'cheer';
const FLOWERS = ['tulip', 'freesia', 'euca', 'gyp'];
const MAX_RIBBON = 25, MAX_FLOWERS = 200;
const MAX_CHEER_PER_POST = 50, MAX_CHEER_POSTS_PER_MIN = 240;
const CAKE_RANK = 'cake-rank', MAX_CAKE = 150, MAX_CAKE_POSTS_PER_MIN = 60, MAX_CAKE_ROWS = 3000;   // MAX_CAKE 보다 큰 기록은 장난으로 보고 받지 않음

function sheet_(book) {
  const name = Object.prototype.hasOwnProperty.call(BOOKS, book) ? BOOKS[book] : SHEET_NAME;
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(['time', 'name', 'message', 'hide']); }
  return sh;
}
function tab_(name, header) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(header); }
  return sh;
}
function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
// 시트에서 수식으로 실행되지 않도록 방어 (CSV/수식 인젝션)
function safe_(s) { return /^[=+\-@\t\r]/.test(s) ? "'" + s : s; }
function clean_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}
// 분당 한도. 넘으면 false
function allow_(prefix, limit) {
  const cache = CacheService.getScriptCache(), key = prefix + Math.floor(Date.now() / 60000);
  const n = Number(cache.get(key) || 0);
  if (n >= limit) return false;
  cache.put(key, String(n + 1), 120);
  return true;
}
function cheerCount_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CHEER_SHEET);
  return sh ? Math.max(0, Math.floor(Number(sh.getRange(2, 1).getValue()) || 0)) : 0;
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (String(p.kind || '') === 'bouquet') return bouquetGet_();
  if (String(p.kind || '') === 'cake') { const r = cakeRank_(String(p.id || '')); r.ok = true; r.kind = 'cake'; return json_(r); }
  const book = String(p.book || '');
  const sh = sheet_(book), last = sh.getLastRow();
  if (last < 2) return json_({ ok: true, items: [] });
  const from = Math.max(2, last - MAX_LIST + 1);
  const rows = sh.getRange(from, 1, last - from + 1, 4).getValues();
  const items = rows.filter(r => !r[3] && r[1] && r[2])
    .map(r => ({ ts: new Date(r[0]).getTime(), name: String(r[1]).replace(/^'/, ''), msg: String(r[2]).replace(/^'/, '') }))
    .reverse();
  return json_({ ok: true, items: items });
}

// 꽃다발 목록(최신순)과 축하 불빛 횟수를 한 번에
function bouquetGet_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(BOUQUET_SHEET);
  let items = [];
  if (sh && sh.getLastRow() >= 2) {
    const last = sh.getLastRow(), from = Math.max(2, last - MAX_FLOWERS + 1);
    items = sh.getRange(from, 1, last - from + 1, 5).getValues()
      .filter(r => !r[4] && r[1] && r[2] && FLOWERS.indexOf(String(r[3])) >= 0)
      .map(r => ({ ts: new Date(r[0]).getTime(), name: String(r[1]).replace(/^'/, ''), msg: String(r[2]).replace(/^'/, ''), flower: String(r[3]) }))
      .reverse();
  }
  return json_({ ok: true, kind: 'bouquet', items: items, cheer: cheerCount_() });
}

function doPost(e) {
  let d;
  try { d = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad_request' }); }
  const kind = String(d.kind || '');
  if (kind === 'cheer') return cheerPost_(d);
  if (kind === 'flower') return flowerPost_(d);
  if (kind === 'cake') return cakePost_(d);
  if (kind) return json_({ ok: false, error: 'bad_request' });       // 모르는 종류는 방명록에 적지 않음

  if (d.website) return json_({ ok: true });                       // 허니팟: 봇이 채우는 숨은 칸
  const name = clean_(d.name, MAX_NAME), msg = clean_(d.msg, MAX_MSG);
  if (!name || !msg) return json_({ ok: false, error: 'empty' });
  if (!allow_('n', MAX_POSTS_PER_MIN)) return json_({ ok: false, error: 'busy' });

  const lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (err) { return json_({ ok: false, error: 'busy' }); }
  try { sheet_(String(d.book || '')).appendRow([new Date(), safe_(name), safe_(msg), '']); } finally { lock.releaseLock(); }
  return json_({ ok: true, item: { ts: Date.now(), name: name, msg: msg } });
}

function flowerPost_(d) {
  if (d.website) return json_({ ok: true });
  const name = clean_(d.name, MAX_NAME), msg = clean_(d.msg, MAX_RIBBON), flower = String(d.flower || '');
  if (!name || !msg || FLOWERS.indexOf(flower) < 0) return json_({ ok: false, error: 'empty' });
  if (!allow_('f', MAX_POSTS_PER_MIN)) return json_({ ok: false, error: 'busy' });
  const lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (err) { return json_({ ok: false, error: 'busy' }); }
  try { tab_(BOUQUET_SHEET, ['time', 'name', 'ribbon', 'flower', 'hide']).appendRow([new Date(), safe_(name), safe_(msg), flower, '']); }
  finally { lock.releaseLock(); }
  return json_({ ok: true, item: { ts: Date.now(), name: name, msg: msg, flower: flower } });
}

function cheerPost_(d) {
  const n = Math.max(1, Math.min(MAX_CHEER_PER_POST, Math.floor(Number(d.n) || 0)));
  if (!allow_('c', MAX_CHEER_POSTS_PER_MIN)) return json_({ ok: false, error: 'busy', cheer: cheerCount_() });
  const lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (err) { return json_({ ok: false, error: 'busy' }); }
  let total;
  try {
    const cell = tab_(CHEER_SHEET, ['count']).getRange(2, 1);
    total = Math.max(0, Math.floor(Number(cell.getValue()) || 0)) + n;
    cell.setValue(total);
  } finally { lock.releaseLock(); }
  return json_({ ok: true, cheer: total });
}

// 케이크 쌓기 순위: 기기마다 한 줄(이름·최고 단수). 화면에는 상위 3개의 단수만 내려 줌
function cakeRank_(id) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CAKE_RANK);
  let rows = [];
  if (sh && sh.getLastRow() >= 2) {
    rows = sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues()
      .filter(r => !r[4] && r[1] && Number(r[2]) > 0)
      .map(r => ({ n: Math.floor(Number(r[2])), id: String(r[3]), t: new Date(r[0]).getTime() || 0 }));
    rows.sort((a, b) => b.n - a.n || a.t - b.t);              // 단수가 같으면 먼저 세운 사람이 위
  }
  const out = { top: rows.slice(0, 3).map(r => r.n), best: rows.length ? rows[0].n : 0, rank: 0, mine: 0, players: rows.length };
  if (id) { const k = rows.findIndex(r => r.id === id); if (k >= 0) { out.rank = k + 1; out.mine = rows[k].n; } }
  return out;
}
function cakeFail_(error, id) { const r = cakeRank_(id); r.ok = false; r.error = error; return json_(r); }
function cakePost_(d) {
  const n = Math.floor(Number(d.n) || 0), name = clean_(d.name, MAX_NAME), id = String(d.id || '');
  if (n < 1 || n > MAX_CAKE || !name || !/^[a-z0-9]{12,32}$/.test(id)) return cakeFail_('bad_request', '');
  if (!allow_('k', MAX_CAKE_POSTS_PER_MIN)) return cakeFail_('busy', id);
  const lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (err) { return json_({ ok: false, error: 'busy' }); }
  try {
    const sh = tab_(CAKE_RANK, ['time', 'name', 'score', 'device', 'hide']), last = sh.getLastRow();
    let row = 0, old = 0, oldName = '';
    if (last >= 2) {
      const vals = sh.getRange(2, 2, last - 1, 3).getValues();     // B 이름, C 단수, D 기기 번호
      for (let i = 0; i < vals.length; i++) if (String(vals[i][2]) === id) { row = i + 2; old = Math.floor(Number(vals[i][1]) || 0); oldName = String(vals[i][0]).replace(/^'/, ''); break; }
    }
    if (!row) {
      if (last - 1 >= MAX_CAKE_ROWS) return cakeFail_('busy', id);
      sh.appendRow([new Date(), safe_(name), n, id, '']);
    } else if (n > old) {
      sh.getRange(row, 1, 1, 3).setValues([[new Date(), safe_(name), n]]);
    } else if (name !== oldName) {
      sh.getRange(row, 2).setValue(safe_(name));               // 기록은 그대로, 이름만 바꿈
    }
  } finally { lock.releaseLock(); }
  const r = cakeRank_(id); r.ok = true; return json_(r);
}
