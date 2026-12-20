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
 *   - 'cake'    : A2 칸에 케이크 쌓기 게임의 전체 최고 기록(단수). 이름은 저장하지 않음
 */
const SHEET_NAME = 'guestbook-main';
const BOOKS = { guild: 'guestbook' };      // book 값 → 시트 탭 이름. 목록에 없는 값은 기본 방명록으로
const MAX_NAME = 20, MAX_MSG = 300, MAX_LIST = 300;
const MAX_POSTS_PER_MIN = 20;          // 전체 기준 분당 등록 한도(도배 방지)

const BOUQUET_SHEET = 'bouquet', CHEER_SHEET = 'cheer';
const FLOWERS = ['tulip', 'freesia', 'euca', 'gyp'];
const MAX_RIBBON = 25, MAX_FLOWERS = 200;
const MAX_CHEER_PER_POST = 50, MAX_CHEER_POSTS_PER_MIN = 240;
const CAKE_SHEET = 'cake', MAX_CAKE = 150, MAX_CAKE_POSTS_PER_MIN = 60;   // MAX_CAKE 보다 큰 기록은 장난으로 보고 받지 않음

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
  if (String(p.kind || '') === 'cake') return json_({ ok: true, kind: 'cake', best: cakeBest_() });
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

// 케이크 쌓기: 전체 최고 기록 숫자 하나만 보관
function cakeBest_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(CAKE_SHEET);
  return sh ? Math.max(0, Math.floor(Number(sh.getRange(2, 1).getValue()) || 0)) : 0;
}
function cakePost_(d) {
  const n = Math.floor(Number(d.n) || 0);
  if (n < 1 || n > MAX_CAKE) return json_({ ok: false, error: 'bad_request', best: cakeBest_() });
  if (!allow_('k', MAX_CAKE_POSTS_PER_MIN)) return json_({ ok: false, error: 'busy', best: cakeBest_() });
  const lock = LockService.getScriptLock();
  try { lock.waitLock(5000); } catch (err) { return json_({ ok: false, error: 'busy' }); }
  let best;
  try {
    const cell = tab_(CAKE_SHEET, ['best']).getRange(2, 1);
    best = Math.max(0, Math.floor(Number(cell.getValue()) || 0));
    if (n > best) { best = n; cell.setValue(best); }
  } finally { lock.releaseLock(); }
  return json_({ ok: true, best: best });
}
