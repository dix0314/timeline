// TIMELINE 앱 동작 (index.html 에서 분리)
//  · 이 파일을 고치면 index.html 의 app.js?v= 숫자도 같이 올려 주세요
//  · API_URL 은 index.html 맨 위에 그대로 있음
// =============================================================
// 서버 연결: Apps Script 웹앱(API)에 { key, fn, args } 를 보내고 결과를 받음
//  · 예전 google.script.run 과 똑같은 모양으로 쓰게 만들어 둠 → 아래 코드는 그대로
//    google.script.run.withSuccessHandler(f).withFailureHandler(g).getAll(since)
//  · 본문을 글자(text/plain)로 보내서 브라우저의 사전 확인 요청 없이 바로 감
// =============================================================
var KEY_STORE = "timeline_key";
function apiKey() { try { return localStorage.getItem(KEY_STORE) || ""; } catch (e) { return ""; } }
function apiReady() { return /^https:\/\/script\.google\.com\/.+\/exec$/.test(API_URL); }
function authErr(msg) { var e = new Error(msg); e.auth = true; return e; }
var API_TIMEOUT_MS = 25000;
function callApi(fn, args) {
  if (!apiReady()) return Promise.reject(authErr("index.html 맨 위 API_URL 에 웹앱 주소를 넣어 주세요."));
  if (!apiKey()) return Promise.reject(authErr(""));
  // (v137) 서버가 응답 없이 멈추면 25초 뒤 실패로 처리 — "저장 중" 이 안 풀리거나 자동 갱신이 영영 멈추지 않게
  var ctl = typeof AbortController === "function" ? new AbortController() : null;
  var timer = ctl ? setTimeout(function () { ctl.abort(); }, API_TIMEOUT_MS) : 0;
  return fetch(API_URL, { method: "POST", redirect: "follow", body: JSON.stringify({ key: apiKey(), fn: fn, args: args }), signal: ctl ? ctl.signal : undefined })
    .then(function (r) { clearTimeout(timer); if (!r.ok) throw new Error("서버 응답 " + r.status); return r.json(); },
          function (e) { clearTimeout(timer); throw e && e.name === "AbortError" ? new Error("서버 응답이 없어요 (시간 초과)") : e; })
    .then(function (res) {
      if (!res || !res.ok) throw res && res.auth ? authErr(res.error) : new Error((res && res.error) || "서버 오류");
      return res.data;
    })
    .catch(function (err) { if (err && err.auth) askKey(err.message); throw err; });
}
var google = { script: {} };
Object.defineProperty(google.script, "run", {
  get: function () {                                     // 부를 때마다 새 연결 (성공 · 실패 처리를 따로 기억)
    var ok = function () {}, no = function (e) { console.warn("[TIMELINE]", e); };
    var p = new Proxy({}, {
      get: function (t, name) {
        if (name === "withSuccessHandler") return function (f) { ok = f; return p; };
        if (name === "withFailureHandler") return function (f) { no = f; return p; };
        return function () { callApi(name, [].slice.call(arguments)).then(function (d) { ok(d); }, function (e) { no(e); }); };
      }
    });
    return p;
  }
});

// 앱 키 입력 창
function askKey(msg) {
  var bg = document.getElementById("keybg");
  if (!apiReady()) {
    document.getElementById("keyT").textContent = "웹앱 주소를 넣어 주세요";
    document.getElementById("keyP").innerHTML = "GitHub 의 index.html 맨 위 <strong>API_URL</strong> 에<br>/exec 로 끝나는 주소를 붙여 넣으세요.";
    document.getElementById("keyIn").style.display = document.getElementById("keyOk").style.display = "none";
  }
  document.getElementById("keyErr").textContent = msg || "";
  bg.classList.add("open");
}
document.getElementById("keyOk").addEventListener("click", function () {
  var k = document.getElementById("keyIn").value.replace(/\s+/g, "");
  if (!/^[0-9a-f]{32}$/i.test(k)) { document.getElementById("keyErr").textContent = "키는 32자리예요. 다시 복사해 주세요."; return; }
  try { localStorage.setItem(KEY_STORE, k); } catch (e) {}
  document.getElementById("keybg").classList.remove("open");
  load(true);
});

var REFRESH_MS = 180000;         // 시트 데이터 자동 갱신 간격: 3분 (v146 · TIMELINE 꾹 눌러 새로고침 · 앱을 다시 열 때는 바로 불러옴)
var FULL_EVERY_MS = 480000;      // 변경 번호가 같아도 8분이 지나면 전체를 새로 읽음 (행 삭제처럼 번호가 안 올라가는 수정 대비) — REFRESH_MS 보다 커야 가벼운 확인이 쓰임 (v188)
var SLOT = 28;                   // 30분 한 칸 높이(px) — CSS --slot 과 같게
var DAYS = 35;                   // 달력 칸 수 (이번 주 일요일부터 5주)
var MEMO_SLOTS = 3;
var CACHE_KEY = "rundown_cache_v4", IMG_KEY = "rundown_img_v1";
// FROM: 진행 · 종료 판정은 60분짜리 일정처럼
var FROM_LIVE = 60;
var ICON_CLOCK = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>';   // 시계 (길이 칩) — 한 곳에서만 선언
var LIVE_FLOW_MS = 2500, NEXT_FLOW_MS = 5000;   // 글자 색이 한 바퀴 흐르는 시간 (CSS --flow 와 같게)
var DAYS_EN = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
var DAYS_KO = ["일", "월", "화", "수", "목", "금", "토"];

var imgCache = {}, imgFailed = {}, imgAsked = {}, imgQueue = [];
try { imgCache = JSON.parse(localStorage.getItem(IMG_KEY) || "{}") || {}; } catch (e) {}

// 앱을 열 때는 항상 TIMELINE 에서 시작 · 새로고침(화면을 당겨 내리기 등)만 보던 화면 그대로 (v229 · 아래 reloadSpot)
var state = {
  view: "TIMELINE", all: null, seq: 0, pending: 0, hideEmpty: false, scrollNow: true,
  edit: null, memo: null, calOpen: false, fromCache: false, loading: false, err: null
};
try { state.hideEmpty = localStorage.getItem("hideEmpty") === "1"; } catch (e) {}
if ("scrollRestoration" in history) history.scrollRestoration = "manual";    // 스크롤 위치도 기억하지 않음

// ---------- 공통 ----------
function $(id) { return document.getElementById(id); }
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
    return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
  });
}
function pad(n) { return ("0" + n).slice(-2); }
function nowMin() { var d = new Date(); return d.getHours() * 60 + d.getMinutes(); }
function errMsg(e) { return e && e.message ? e.message : String(e); }
// 시트에 쓰다가 실패했을 때 알림: 겹침만 그대로 보여 주고 나머지는 "재시도 해주세요"
//  · 지난 시간 규칙에 걸린 경우도 그 이유를 그대로 보여 줌
function saveErr(e) {
  var m = errMsg(e).replace(/^(Error|Exception):\s*/, "");
  return /겹치는 일정|지난 시간|종료된 일정|끝나는 시간|진행 중인 일정/.test(m) ? m : "재시도 해주세요";
}

// ---------- 지난 시간 규칙 ----------
//  · 새 일정: 지난 시간이 1분이라도 들어가면 등록 불가
//  · 이미 끝난 일정: 누르거나 수정 · 삭제 불가
//  · 진행 중인 일정(1분이라도 남은 일정): 수정 가능 — 단 원래 시작보다 더 과거로는 못 옮기고, 끝은 지금 이후여야 함
function nowAbs() { var d = new Date(); d.setSeconds(0, 0); return d.getTime(); }   // 지금 (분 단위)
function absOf(p) { return keyMs(p.key) + p.min * 60000; }
// 일정 상태: "past"(끝남) / "live"(진행 중) / "future"(아직) — 날짜 화면의 회색 표시와 같은 기준
function evPhase(e) {
  var n = nowAbs(), s = keyMs(e.date) + e.start * 60000;
  if (e.kind === "norm") { var en = s + e.len * 60000; return en <= n ? "past" : s < n ? "live" : "future"; }
  if (e.kind === "out") return s <= n ? "past" : "future";
  // FROM: 시작부터 60분 동안 진행 중 (그날 안에서만)
  var tk = todayKey();
  if (e.date < tk) return "past";
  if (e.date > tk) return "future";
  var nm = nowMin(), g = segsFor(tk).filter(function (x) { return x.ev.id === e.id; })[0];
  if (!g) return "future";
  return g.le <= nm ? "past" : g.ls <= nm ? "live" : "future";
}
// (v188) 고칠 수 없는 끝난 일정인지: 아직 저장 안 한 변경은 시간이 지나도 열어서 고칠 수 있게
//  · 저장 안 한 새 일정 → 언제나 열림 / 저장 안 한 수정 → 시트에 있는 원래 일정이 아직 안 끝났으면 열림
function srvEv(id) { return ((state.base && state.base.sched) || []).filter(function (x) { return x.id === id; })[0]; }
function evLocked(e) {
  if (evPhase(e) !== "past") return false;
  if (!e.unsaved) return true;
  if (e.id < 0) return false;
  var b = srvEv(e.id);
  if (!b) return true;
  var len = b.kind === "norm" ? b.len : b.kind === "in" ? FROM_LIVE : 0;
  return keyMs(b.date) + (b.start + len) * 60000 <= nowAbs();
}
// 편집 창에서 고른 시각이 규칙에 맞는지 → 안 맞으면 안내 문구
//  · pt: 창에서 고치는 시각 (UNTIL 이면 그 시각, 아니면 시작) / len: 진행 시간(분)
function timeErr(ed, pt, len) {
  var at = absOf(pt), n = nowAbs();
  if (ed.kind === "out") return at < n ? "지난 시간입니다." : "";
  var live = ed.origAbs != null && ed.origAbs < n;               // 진행 중인 일정을 고치는 중
  var floor = live ? ed.origAbs : n;
  if (at < floor) return live ? "진행 중인 일정은 더 지난 시간으로 옮길 수 없어요" : "지난 시간입니다.";
  if (ed.kind === "norm" && at + len * 60000 <= n) return "끝나는 시간이 이미 지났어요";
  return "";
}
// 달력에서 고를 수 있는 첫 날 (그 전 날은 누를 수 없음)
function minPickKey(ed) {
  var n = nowAbs(), live = ed.kind !== "out" && ed.origAbs != null && ed.origAbs < n;
  return keyOf(new Date(live ? ed.origAbs : n));
}

// 분 → "13:05" (1440 은 "24:00")
function fmtHM(min) {
  if (min === 1440) return "24:00";
  min = ((min % 1440) + 1440) % 1440;
  return pad(Math.floor(min / 60)) + ":" + pad(min % 60);
}
// 분 → "1 PM", "11:30 AM"
function fmtMinAmPm(min) {
  var h = Math.floor(min / 60) % 24, m = min % 60, h12 = h % 12 === 0 ? 12 : h % 12;
  return h12 + (m ? ":" + pad(m) : "") + " " + (h < 12 ? "AM" : "PM");
}

// 날짜 키 "yyyy-MM-dd"
function keyOf(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
function keyMs(k) { var p = k.split("-"); return new Date(+p[0], +p[1] - 1, +p[2]).getTime(); }
function todayKey() { return keyOf(new Date()); }
function todayMs() { return keyMs(todayKey()); }
// 날짜 키 + n일
function addDays(k, n) { var d = new Date(keyMs(k)); d.setDate(d.getDate() + n); return keyOf(d); }
// 달력 페이지
//  · page 0 = 예전 그대로: 이번 주 일요일부터 5주 (35칸)
//  · page 1 부터 = 월 단위: 1 = 다음 달, 2 = 그다음 달 … (옆으로 넘기면 끝없이)
//    그 달 1일이 있는 주 일요일 ~ 말일이 있는 주 토요일 → 앞뒤 달 날짜도 옅게 같이 보임
function cal35() {
  var out = [], d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - d.getDay());
  for (var i = 0; i < DAYS; i++) { out.push(keyOf(d)); d.setDate(d.getDate() + 1); }
  return out;
}
function calMonth(page) { var d = new Date(); return new Date(d.getFullYear(), d.getMonth() + (page || 0), 1); }
function calKeys(page) {
  if (!page) return cal35();
  var first = calMonth(page), m = first.getMonth(), out = [];
  var d = new Date(first); d.setDate(1 - first.getDay());
  do {
    for (var i = 0; i < 7; i++) { out.push(keyOf(d)); d.setDate(d.getDate() + 1); }
  } while (d.getMonth() === m);
  return out;
}
// (v86) 월 페이지는 항상 5줄: 6번째 줄로 넘치는 이번 달 날짜(예: 2027. 01. 31)는 바로 위 칸(1. 24) 아래에 한 칸 더 붙임 (v236)
//  · 돌려주는 값: keys = 그릴 칸(최대 35칸) · fold[칸 번호] = 그 칸 아래(노선도 왼쪽)에 한 칸 더 붙는 날짜
//  · 넘친 날짜는 다음 달 페이지 앞쪽 칸에서 옅게 하지 않고 진하게 보여 줌 (calFoldSet)
function calFoldKeys(page) {
  var keys = calKeys(page), fold = {};
  if (!page) {   // (v229) 첫 페이지(5주)도: 이번 달인데 5주를 넘친 날(예: 1/1 에 본 1/31)은 맨 아랫줄 같은 요일 칸 아래에 한 칸 더
    var nx = new Date(keyMs(keys[34])), cm = new Date().getMonth();
    for (var j = 0; j < 7; j++) { nx.setDate(nx.getDate() + 1); if (nx.getMonth() !== cm) break; fold[28 + j] = keyOf(nx); }
    return { keys: keys, fold: fold };
  }
  if (keys.length <= 35) return { keys: keys, fold: fold };
  var m = calMonth(page).getMonth();
  for (var i = 35; i < keys.length; i++) if (new Date(keyMs(keys[i])).getMonth() === m) fold[i - 7] = keys[i];
  return { keys: keys.slice(0, 35), fold: fold };
}
function calFoldSet(page) {
  var f = page > 0 ? calFoldKeys(page).fold : {}, s = {};
  Object.keys(f).forEach(function (i) { s[f[i]] = true; });
  return s;
}
// 그 날짜를 처음 보여 주는 페이지 (35칸 안이면 0, 아니면 그 달 페이지)
function calPageOf(k) {
  var c = cal35();
  if (k <= c[c.length - 1]) return 0;
  var f0 = calFoldKeys(0).fold;
  if (Object.keys(f0).some(function (i) { return f0[i] === k; })) return 0;   // 첫 페이지에 작게 붙은 날
  var d = new Date(), t = new Date(keyMs(k));
  return Math.max(1, (t.getFullYear() - d.getFullYear()) * 12 + t.getMonth() - d.getMonth());
}
// 고를 수 있는 날짜: 오늘부터 끝없이 (지난 날은 제외)
function isDayKey(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && v >= todayKey(); }
function tabParts(k) { var d = new Date(keyMs(k)); return { md: pad(d.getMonth() + 1) + ". " + pad(d.getDate()), w: DAYS_KO[d.getDay()] }; }
function dateParts(ms) {
  var d = new Date(ms);
  return { y: d.getFullYear(), m: pad(d.getMonth() + 1), d: pad(d.getDate()), dow: d.getDay() };
}
// 빨간 날: 일요일 + 달력에서 꾹 눌러 지정한 날
function isRed(k) {
  if (new Date(keyMs(k)).getDay() === 0) return true;
  return !!(state.all && state.all.holidays && state.all.holidays.indexOf(k) >= 0);
}
// 연두·보라 날: 달력에서 꾹 누른 채 계속 눌러 지정한 날
function isLv(k) { return !!(state.all && state.all.lvdays && state.all.lvdays.indexOf(k) >= 0); }
// 지금 보는 날짜가 연두·보라 날이면 화면 전체(상단 날짜 버튼 · 일정 창 포함) 색을 바꿈
function applyTheme() {
  var day = state.view !== "TIMELINE", lv = day && isLv(state.view);
  document.body.classList.toggle("theme-lv", lv);
  document.body.classList.toggle("theme-red", day && !lv && isRed(state.view));   // 일요일 · 빨간 날: 위 날짜 버튼이 빨강
  document.body.classList.toggle("theme-plain", day && !lv && !isRed(state.view) && state.view !== todayKey());
}
// TIMELINE SCHEDULE: 오늘부터 21일
function timelineKeys() {
  var out = [], d = new Date();
  d.setHours(0, 0, 0, 0);
  for (var i = 0; i < 21; i++) { out.push(keyOf(d)); d.setDate(d.getDate() + 1); }
  return out;
}
function validView(v) { return v === "TIMELINE" || isDayKey(v); }
// (v137) 보던 날짜가 지나가면(자정) TIMELINE 으로 튕기지 않고 새 오늘로 넘어감
function fallbackView(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? todayKey() : "TIMELINE"; }

function saveCache() { try { localStorage.setItem(CACHE_KEY, JSON.stringify(state.base || state.all)); } catch (e) {} }   // 서버 내용만 (저장 안 한 변경은 따로 QUEUE_KEY)

function toast(msg) {
  var t = $("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(function () { t.classList.remove("show"); }, 2600);
}

// "30m", "2h", "1h34m" → 분 (서버와 같은 규칙)
function durMin(t) {
  var s = String(t || "").toUpperCase().replace(/\s/g, "");
  if (kindOf(s) !== "norm") return 0;
  var mins = 0, found = false;
  var h = s.match(/(\d+(?:\.\d+)?)H/); if (h) { mins += Math.round(parseFloat(h[1]) * 60); found = true; }
  var m = s.match(/(\d+)M/); if (m) { mins += +m[1]; found = true; }
  if (!found && /^\d+$/.test(s)) { mins = +s; found = true; }
  return found && mins > 0 ? mins : 30;
}
// 분 → 지속시간 글자 (목록에 같은 길이가 있으면 그 표기를 그대로 사용)
function fmtDur(mins) {
  var list = (state.all && state.all.durations) || [];
  for (var i = 0; i < list.length; i++) if (kindOf(list[i]) === "norm" && durMin(list[i]) === mins) return list[i];
  var h = Math.floor(mins / 60), r = mins % 60;
  return !h ? r + "m" : !r ? h + "h" : h + "h" + r + "m";
}
// FROM = 시작만 있는 일정 / UNTIL = 끝만 있는 일정 (예전 IN / OUT 도 같은 뜻)
function kindOf(d) { var s = String(d || "").toUpperCase().trim(); return (s === "FROM" || s === "IN") ? "in" : (s === "UNTIL" || s === "OUT") ? "out" : "norm"; }
function kindLabel(k) { return k === "in" ? "FROM" : "UNTIL"; }
// 날짜키 + 분 + 더할 분 → { key, min }
function addMin(key, min, plus) {
  var d = new Date(keyMs(key) + (min + plus) * 60000);
  var r = { key: keyOf(d), min: d.getHours() * 60 + d.getMinutes() };
  // 끝 시각이 정확히 자정이면 "다음 날 0시" 대신 "그날 24:00(밤 12:00)" — 예: 오후 9시 + 3시간 → 그날 밤 12:00
  if (plus > 0 && r.min === 0) { r.key = keyOf(new Date(d.getTime() - 864e5)); r.min = 1440; }
  return r;
}
// 일정 카드 길이 알약 글자 (1시간 30분 · 10분)
function lenChip(mins) {
  return lenText(mins).trim() || "30분";
}
function lenText(mins) {
  var d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  return (d ? d + "일 " : "") + (h ? h + "시간 " : "") + (m ? m + "분" : "");
}

// ---------- 일정 → 그날 조각(segment) ----------
// 자정을 넘는 일정은 다음 날에도 이어서 나타남
//  · 한 번 그릴 때 달력 35칸 + TIMELINE 20일 카드에서 50번 넘게 불려서, 날짜별로 계산해 둠
//  · 일정 목록이 바뀌면(새 데이터 · 화면에 먼저 반영 · 되돌리기) schedRev 를 올려서 다시 계산
var segMemo = { src: null, rev: -1, byKey: {} }, schedRev = 0;
function segsFor(key) {
  if (!state.all) return [];
  if (segMemo.src !== state.all.sched || segMemo.rev !== schedRev) segMemo = { src: state.all.sched, rev: schedRev, byKey: {} };
  return segMemo.byKey[key] || (segMemo.byKey[key] = calcSegs(key));
}
function calcSegs(key) {
  var d0 = keyMs(key), out = [];
  state.all.sched.forEach(function (e) {
    var diff = Math.round((d0 - keyMs(e.date)) / 864e5);
    if (e.kind !== "norm") {
      if (diff === 0) out.push({ ev: e, s: e.start, e: Math.min(1440, e.start + 30), endTxt: "", carry: false, cont: false });
      return;
    }
    var a = e.start - diff * 1440, b = a + e.len;
    if (b <= 0 || a >= 1440) return;
    // 끝나는 날이 이 날짜가 아니면 끝 시간 앞에 날짜를 붙임 (예: "11. 01 4 PM")
    //  · 정확히 자정에 끝나는 건 그날 24:00 / 12 AM 으로 표시
    var en = addMin(e.date, e.start, e.len);
    var endTxt, endAmPm;
    if (b <= 1440) {
      endTxt = fmtHM(b);
      endAmPm = fmtMinAmPm(b % 1440);
    } else {
      var ed = new Date(keyMs(en.key));
      var dlabel = pad(ed.getMonth() + 1) + ". " + pad(ed.getDate()) + " ";
      endTxt = dlabel + fmtHM(en.min);
      endAmPm = fmtMinAmPm(en.min);                   // 날짜 대신 카드에서 "다음 날로" 심볼을 앞에 붙임
    }
    out.push({
      ev: e, s: Math.max(0, a), e: Math.min(1440, b),
      endTxt: endTxt, endAmPm: endAmPm,
      carry: a < 0, cont: b > 1440
    });
  });
  out.sort(function (x, y) { return x.s - y.s || (y.e - y.s) - (x.e - x.s); });

  // FROM: 카드 대신 그 시각의 가로선 + 깃발 태그 (높이는 한 칸 · 다른 일정과 나란히 놓지 않고 맨 아래)
  //  · UNTIL(일정 끝)도 같은 방식: 그 시각의 가로선 + 오른쪽 태그 (FROM 과 반대 방향)
  out.forEach(function (g) { if (g.ev.kind === "in" || g.ev.kind === "out") g.ve = Math.min(1440, g.s + 30); });

  // ---------- 시간표 칸 높이: 짧은 일정이 이어지면 그 30분 칸을 세로로 늘림 ----------
  //  · 예) 9:00~9:10 · 9:10~9:20 · 9:20~9:30 → 카드마다 최소 한 칸(SLOT) 높이가 필요 → 9:00~9:30 칸이 3칸(90분 높이)으로
  //  · 시간이 실제로 겹치는 일정끼리는 늘리지 않고 예전처럼 옆으로 나란히
  //  · FROM · UNTIL 줄(태그 높이 한 칸)도 같이 셈 → 바로 뒤 일정과 겹치지 않음
  //  · 늘린 칸은 한 칸 단위로 올림 (칸 줄이 반듯하게)
  var rh = [], r;
  for (r = 0; r < 48; r++) rh.push(SLOT);
  function yRaw(m) { var i = Math.min(47, Math.floor(m / 30)), y = 0; for (var j = 0; j < i; j++) y += rh[j]; return y + (m - i * 30) / 30 * rh[i]; }
  out.forEach(function (B, bi) {
    for (var ai = bi - 1; ai >= 0; ai--) {
      var A = out[ai];
      if (B.s - A.s >= 30) break;                                // 30분 넘게 떨어지면 칸이 한 칸 이상이라 늘 충분
      var aEnd = A.ev.kind === "norm" ? A.e : A.s;
      if (A.s >= B.s || aEnd > B.s) continue;                   // 같은 시각 시작 · 진짜로 겹침 → 옆으로 나란히
      var d = yRaw(B.s) - yRaw(A.s);
      if (d >= SLOT - .01) continue;
      var f = SLOT / d, r1 = Math.min(47, Math.floor((B.s - .001) / 30));
      for (r = Math.floor(A.s / 30); r <= r1; r++) rh[r] *= f;
    }
  });
  rh = rh.map(function (h) { return Math.ceil(h / SLOT - 1e-6) * SLOT; });
  var rt = [0];
  for (r = 0; r < 48; r++) rt.push(rt[r] + rh[r]);
  function Y(m) { var i = Math.min(47, Math.floor(m / 30)); return rt[i] + (m - i * 30) / 30 * rh[i]; }
  out.forEach(function (g) {
    g.Y = Y; g.top = Y(g.s);
    g.bot = g.ev.kind === "norm" ? Math.max(Y(g.e), g.top + SLOT) : g.top + SLOT;
  });

  // 겹치는 일정은 옆으로 나란히 (FROM 은 빼고 맨 아래에 깔아 둠) — 화면에서 실제로 겹치는지(px)로 판단
  var cols = [], cluster = [], clusterEnd = -1;
  function close() { cluster.forEach(function (g) { g.n = cols.length; }); cols = []; cluster = []; }
  out.forEach(function (g) {
    if (g.ev.kind === "in" || g.ev.kind === "out") { g.col = 0; g.n = 1; return; }
    g.ve = Math.min(1440, Math.max(g.e, g.s + 30));
    if (g.top >= clusterEnd - .5) close();
    var c = 0;
    while (c < cols.length && cols[c] > g.top + .5) c++;
    cols[c] = g.bot;
    g.col = c;
    cluster.push(g);
    clusterEnd = Math.max(clusterEnd, g.bot);
  });
  close();
  var res = liveSpans(out);
  res.rh = rh; res.Y = Y;                                     // 시간표 그릴 때 씀 (칸 높이 · 시각 → 위치)
  return res;
}

// 진행 중으로 보는 구간 [ls, le) — 오늘 날짜에서 진행 중 · 끝 구분에 사용
//  · 보통 일정: 시작 ~ 끝
//  · FROM : 그 시각부터 60분 (60분짜리 일정처럼 진행 · 종료)
//  · UNTIL: 앞 일정이 모두 끝난 때부터 그 시각까지 (앞 일정이 없으면 그날 처음부터)
//           앞 일정이 그 시각을 넘겨서까지 이어지면 진행 중 없이 그 시각에 바로 끝남
function liveSpans(segs) {
  var prevEnd = 0;
  segs.forEach(function (g) {
    var k = g.ev.kind;
    if (k === "norm") { g.ls = g.s; g.le = g.cont ? 1440 : g.e; }
    else if (k === "in") { g.ls = g.s; g.le = Math.min(1440, g.s + FROM_LIVE); } else { g.le = g.s; g.ls = Math.min(prevEnd, g.s); }
    prevEnd = Math.max(prevEnd, g.le);
  });
  return segs;
}

// ---------- 불러오기 ----------
//  · force: 새로고침 버튼 등 → 변경 번호와 상관없이 전체를 새로 읽음
//  · 자동 갱신: 마지막으로 받은 변경 번호를 보내서, 바뀐 게 없으면 서버가 시트를 읽지 않음
//  · say: 직접 누른 새로고침 → 실패하면 짧게 알려 줌 (자동 갱신 실패는 조용히). 도중에 자동 갱신이 끼어들어도 답은 한 번 나옴
function load(force, say) {
  var my = ++state.seq;
  state.loading = true;
  if (say) state.loadSay = true;
  updateStatus();
  var since = (!force && state.all && state.all.ver && !state.fromCache && state.lastFull &&
    Date.now() - state.lastFull < FULL_EVERY_MS) ? state.all.ver : "";
  google.script.run
    .withSuccessHandler(function (all) {
      if (my !== state.seq) return;
      state.loading = false;
      if (all && all.same) {                                   // 바뀐 게 없음 → 화면은 그대로, 갱신 시각만
        state.err = null;
        state.loadSay = false;
        updateStatus();
        return;
      }
      onAll(all, false);
    })
    .withFailureHandler(function (e) { if (my !== state.seq) return; state.loading = false; loadFail(e); })
    .getAll(since);
}

// (v204) 불러오기 실패: 직접 누른 새로고침이면 토스트 · 보여 줄 일정이 하나도 없으면 LOADING… 대신 이유 + 다시 시도
function loadFail(e) {
  var say = state.loadSay && !(e && e.auth);                   // 앱 키 문제는 키 입력 창이 따로 뜸
  state.loadSay = false;
  state.err = navigator.onLine === false || e instanceof TypeError ? "인터넷 연결을 확인해 주세요" : errMsg(e);   // fetch 연결 실패 = TypeError
  updateStatus();
  if (!state.all) renderPage();
  else if (say) toast("새로 불러오지 못했어요 · " + state.err);
}
$("main").addEventListener("click", function (e) {
  if (!e.target.closest("[data-reload]")) return;
  state.err = null;
  renderPage();
  load(true);
});

// 화면에 영향을 주는 내용만 모은 글자 (같으면 다시 그릴 필요 없음)
function dataSig(all) {
  return JSON.stringify([all.sched, all.memos, all.holidays, all.lvdays, all.events, all.durations]);
}

// (v137) 서버 · 저장본 데이터가 온전한지 (목록이 빠진 이상한 응답이면 화면을 덮지 않음)
function okAll(all) {
  return !!all && typeof all === "object" && ["sched", "memos", "events"].every(function (k) { return Array.isArray(all[k]); }) &&
    ["holidays", "lvdays", "durations"].every(function (k) { return all[k] == null || Array.isArray(all[k]); });
}
function onAll(all, fromCache) {
  if (!okAll(all)) {
    if (!fromCache) loadFail(new Error("서버 응답이 이상해요"));
    return;
  }
  // (v154) 서버에서 받은 그대로 = state.base / 화면 = 그 위에 아직 저장 안 한 변경(state.q)을 얹은 것 = state.all
  state.base = all;
  if (!fromCache) rebaseQueue();
  all = overlayQueue(all);
  var sig = dataSig(all);
  // 서버에서 받은 내용이 지금 화면과 똑같으면 다시 그리지 않음 (애니메이션 · 스크롤 그대로, 배터리 절약)
  //  · 날짜가 바뀐 경우는 오늘 표시가 달라지므로 다시 그림
  var same = !fromCache && state.all && !state.fromCache && sig === state.sig && state.drawnDay === todayKey();
  state.all = all;
  state.sig = sig;
  state.fromCache = fromCache;
  if (!fromCache) {
    state.lastFull = Date.now();
    state.err = null;
    state.loadSay = false;
    saveCache();
  }
  updateSaveBar();
  if (same && validView(state.view)) { updateStatus(); return; }
  if (!validView(state.view)) state.view = fallbackView(state.view);
  renderTabs();
  renderPage();
}

function selectView(name) {
  if (name === state.view) return;
  // 날짜 → 다른 날짜 (화살표 · 달력 · 따닥): 보던 스크롤 위치 그대로
  var keep = state.view !== "TIMELINE" && name !== "TIMELINE";
  state.keepScroll = keep ? scrollAnchor() : null;
  state.heroStep = state.view !== "TIMELINE" && name !== "TIMELINE";   // 날짜 → 날짜 (화살표 · 달력) → 바뀐 숫자만 다시 그어짐
  // 넘기는 방향: TIMELINE 이 맨 앞, 그 뒤로 날짜 순
  var rank = function (v) { return v === "TIMELINE" ? "0" : "1" + v; };
  state.slide = rank(name) > rank(state.view) ? "next" : "prev";
  state.heroDraw = true;                   // 화면을 바꾸면 위 날짜가 다시 그어짐
  // 옆으로 끌어서 넘어온 경우: 옆 날짜가 이미 제자리에 들어와 있고 위 날짜도 끄는 동안 다 바뀌었음
  //  → 미끄러지는 효과 · 날짜 다시 긋기 없이 그대로 (바뀐 게 눈에 보이지 않게)
  if (state.swipeIn) { state.swipeIn = false; state.slide = null; state.heroDraw = false; state.heroT0 = 0; }
  state.view = name;
  if (keep) state.scrollNow = false;
  else {
    state.scrollNow = true;
    state.heroCompact = false;
    $("main").style.paddingBottom = "";              // 날짜 넘길 때 덧댄 빈 공간 치움
    window.scrollTo(0, 0);
  }
  renderTabs();
  renderPage();
}

// ---------- 날짜를 넘겨도 스크롤 위치 고정 ----------
//  · 시간표가 위에 고정된 영역(상단 바 · 날짜 · 메모) 바로 아래에서 보이던 시각이 그대로 보이게 맞춤
//    (날짜마다 메모 · 핵심 일정 칸 높이가 달라도 같은 시각에서 이어짐)
//  · 맨 위를 보고 있었거나 시간표가 없으면(요약하기) 스크롤 값 그대로
var heroGeo = { stuck: 0 };
function stickyBottom() {                         // 위에 붙어 있는 영역의 아래 끝 = 상단 바 + 작아진 날짜 (어느 날짜든 같은 높이)
  return document.querySelector("#main .hero-day") ? heroGeo.stuck : 0;   // 메뉴 바가 아래로 가서 위에는 날짜만 붙음
}
// 기준: 시간표(.grid) — 요약하기 화면이면 일정 목록(.dlist)
function anchorEl() { return document.querySelector("#main .grid, #main .dlist"); }
// 시간표 칸 높이가 날짜마다 다를 수 있음(짧은 일정이 이어지면 늘어남) → 위치(px) 대신 "시각"으로 맞춤
function gridRows(el) { return el.querySelectorAll(":scope > .row"); }
function gridYAt(el, m) {                         // 시간표 맨 위에서 그 시각까지 몇 px
  var rows = gridRows(el), i = Math.max(0, Math.min(47, Math.floor(m / 30))), r = rows[i];
  if (!r) return m / 30 * SLOT;
  return r.getBoundingClientRect().top - el.getBoundingClientRect().top + (m - i * 30) / 30 * r.offsetHeight;
}
function gridMinAt(el, y) {                       // 시간표 맨 위에서 y px 지점의 시각(분)
  var rows = gridRows(el), top0 = el.getBoundingClientRect().top;
  for (var i = 0; i < rows.length; i++) {
    var t = rows[i].getBoundingClientRect().top - top0, h = rows[i].offsetHeight;
    if (y < t + h) return i * 30 + Math.max(0, (y - t) / h) * 30;
  }
  return 1440;
}
function scrollAnchor() {
  var y = window.scrollY, el = anchorEl();
  if (!el || y <= 0) return { y: y };
  var g = stickyBottom() - el.getBoundingClientRect().top;   // 고정 영역 바로 아래에 보이던 지점 (시간표 맨 위에서 몇 px)
  if (!(g > 0)) return { y: y };
  return el.classList.contains("grid") ? { y: y, g: g, m: gridMinAt(el, g) } : { y: y, g: g };   // 시간표면 그 지점의 시각도 기억
}
//  · 새 날짜에 핵심 일정 · 메모가 있어 고정 영역이 더 높으면 그만큼 더 내려서, 맨 위에 보던 시각(예: 1 PM)이 가려지지 않게
//  · 페이지 끝이라 더 못 내려가면 아래에 빈 공간을 잠깐 덧대서 정확히 같은 시각에 맞춤
//  · 넘기는 효과가 끝난 뒤(0.35초) 한 번 더 확인해서 그 사이 높이가 바뀌었으면 다시 맞춤 (그 사이 직접 스크롤했으면 그대로)
function restoreAnchor(a, again) {
  var m = $("main");
  m.style.paddingBottom = "";
  var el = anchorEl();
  if (a.g == null || !el) { window.scrollTo(0, a.y); return; }
  var gg = a.m != null && el.classList.contains("grid") ? gridYAt(el, a.m) : a.g;   // 같은 시각이 맨 위에 오게
  var want = el.getBoundingClientRect().top + window.scrollY + gg - stickyBottom();
  var max = document.documentElement.scrollHeight - window.innerHeight;
  if (want > max) m.style.paddingBottom = ((parseFloat(getComputedStyle(m).paddingBottom) || 0) + Math.ceil(want - max)) + "px";
  window.scrollTo(0, Math.max(0, want));
  if (again) return;
  var at = window.scrollY;
  clearTimeout(restoreAnchor._t);
  restoreAnchor._t = setTimeout(function () {
    if (Math.abs(window.scrollY - at) < 2 && !document.body.hasAttribute("data-lock")) { restoreAnchor(a, true); updateHeroCompact(); }
  }, 350);
}

// ---------- 날짜 화면 위 날짜: 스크롤하면 작게 ----------
//  · 2026 줄 높이만큼은 상단 바 밑으로 들어가서 숨음 (--hhide) → 11. 19 줄만 남음 (--hst = 남는 높이, 메모 고정 위치에 씀)
function measureHero() {
  var hero = document.querySelector("#main .hero-day");
  if (!hero) return;
  var row = hero.querySelector(".hero-main");
  var hide = Math.max(0, row.offsetTop - 9);           // 작아졌을 때 11. 19 위 여백
  heroGeo.stuck = hero.offsetHeight - hide;
  var st = document.documentElement.style;
  st.setProperty("--hhide", hide + "px");
  placeMinis(hero);
}
// 칩이 들어갈 자리: 작아진 날짜 · 요일 · TODAY 알약 바로 오른쪽부터
//  · 글꼴이 늦게 내려와서 알약 폭이 바뀌는 경우가 있어서(겹침 원인), 칩을 보여 줄 때마다 · 글꼴이 다 내려온 뒤에도 다시 잼
//  · 크기를 바꾸는 효과(transform)와 상관없는 원래 크기로 재서 0.84 배
function placeMinis(hero) {
  var row = hero.querySelector(".hero-main");
  if (!row || !hero.querySelector(".hero-minis") || !row.offsetWidth) return;
  // 화면에 보이는 위치로 재고(작아지는 중이어도 같은 비율) → 원래 크기로 되돌린 뒤 0.84 배
  //  · offsetLeft 는 작아진 상태에서 기준이 바뀌고, 날짜 그림(svg)은 값이 없어서 겹침이 생겼음
  var rr = row.getBoundingClientRect(), k = rr.width / row.offsetWidth || 1, right = 0;
  [].forEach.call(row.children, function (c) {
    if (hero.classList.contains("compact") && c.classList.contains("hot")) return;   // 접혀서 사라진 TODAY 는 빼고
    right = Math.max(right, c.getBoundingClientRect().right - rr.left);
  });
  var left = Math.round(row.offsetLeft + right / k * .84 + 5);   // 요일 알약 ↔ 칩 여백 (10 → 5)
  if (hero._chipl !== left) { hero._chipl = left; hero.style.setProperty("--chipl", left + "px"); hero._fit = 0; }
  if (!hero._fit) { hero._fit = 1; fitMinis(hero); }
}
// 위에 붙은 날짜 칸의 바탕을 페이지 바탕과 같은 자리로 밀어 둠 (스크롤해도 이어져 보이게)
function heroBgSync() {
  var hero = document.querySelector("#main .hero-day");
  if (!hero) return;
  var r = hero.getBoundingClientRect(), o = document.documentElement.getBoundingClientRect();
  hero.style.setProperty("--bgx", Math.round(o.left - r.left) + "px");
  hero.style.setProperty("--bgy", Math.round(o.top - r.top) + "px");
}
function updateHeroCompact() {
  heroBgSync();
  if (document.body.hasAttribute("data-lock")) return;      // 창이 열려 있는 동안은 그대로
  var hero = document.querySelector("#main .hero-day");
  state.heroCompact = !!hero && window.scrollY > 8;
  // 핵심 일정 · 메모 카드가 날짜 밑으로 다 들어갔으면 → 날짜 옆에 작은 칩
  var pin = document.querySelector("#main .pinned");
  state.heroMinis = state.heroCompact && !!pin && pin.getBoundingClientRect().bottom <= heroGeo.stuck + 6;
  if (hero) {
    var wasC = hero.classList.contains("compact");
    hero.classList.toggle("compact", state.heroCompact);
    if (state.heroMinis || wasC !== state.heroCompact) placeMinis(hero);
    hero.classList.toggle("minis", state.heroMinis);
    hero.classList.toggle("shade", state.heroCompact);
  }
}
window.addEventListener("scroll", function () {
  if (updateHeroCompact._r) return;
  updateHeroCompact._r = requestAnimationFrame(function () { updateHeroCompact._r = 0; updateHeroCompact(); });
}, { passive: true });

// 상단 안내 문구(UPDATED · SYNCING …)는 없앰 — 불러오는 중에는 새로고침 버튼만 빙글빙글
function updateStatus() {
  $("tabs").classList.toggle("sync", !!state.loading);
}

var ICON_CHEV_L = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.5 5.5L8 12l6.5 6.5"/></svg>';
var ICON_CHEV_R = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 5.5L16 12l-6.5 6.5"/></svg>';
var ICON_LIST = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M8 6h12M8 12h12M8 18h12"/><circle cx="3.5" cy="6" r="1.2" fill="currentColor" stroke="none"/><circle cx="3.5" cy="12" r="1.2" fill="currentColor" stroke="none"/><circle cx="3.5" cy="18" r="1.2" fill="currentColor" stroke="none"/></svg>';

// 화살표: 넘어갈 날이 특별한 날이면 연두·보라, 일요일 · 빨간 날이면 빨강으로 살짝 물듦
function arrowTint(k) { return !k ? "" : isLv(k) ? " a-lv" : isRed(k) ? " a-red" : ""; }
// ---------- 상단: TIMELINE + 날짜 선택 ----------
function renderTabs() {
  var tk = todayKey(), v = state.view;
  var onDay = v !== "TIMELINE", canPrev = onDay && v > tk;
  var shown = onDay ? v : tk, nextK = onDay ? addDays(v, 1) : tk;
  // [TIMELINE] ········ [요약 ‹ 날짜 ›] — 새로고침 버튼은 없앰 (동기화는 자동 + TIMELINE 화면에서 TIMELINE 을 한 번 더 누르면 바로)
  // [TIMELINE] ······ [요약 ‹ 날짜 ›]
  var html =
    '<button class="tab tl' + (onDay ? "" : " active") + '" data-v="TIMELINE">TIMELINE</button>' +
    '<div class="dnav">' +
      // 요약하기: 왼쪽 화살표 왼쪽 · TIMELINE 에서는 꺼진 상태
      '<button class="ibtn hidebtn' + (onDay && state.hideEmpty ? " on" : "") + '" data-act="hide"' + (onDay ? "" : " disabled") + ' title="' + (state.hideEmpty ? "전체보기" : "요약하기") + '">' + ICON_LIST + "</button>" +
      '<button class="arrow' + arrowTint(canPrev ? addDays(v, -1) : null) + '" data-step="-1"' + (canPrev ? "" : " disabled") + ' aria-label="이전 날">' + ICON_CHEV_L + "</button>" +
      '<button class="tab dbtn' + (onDay ? " active" : "") + (state.calOpen ? " open" : "") + '" data-cal="1">' +
        '<span class="dbt"><span class="dbd bng">' + tabParts(shown).md + '</span><span class="dbw">' + tabParts(shown).w + '</span></span><i class="caret"></i></button>' +
      '<button class="arrow' + arrowTint(nextK) + '" data-step="1" aria-label="다음 날">' + ICON_CHEV_R + "</button>" +
    "</div>";
  var el = $("tabs");
  el.innerHTML = html;
  el.classList.toggle("sync", !!state.loading);
  fixDigits(el);
  renderCal();
  // 위에 붙는 날짜는 화면 맨 위에 (메뉴 바는 아래) · 메뉴 바 높이는 본문 아래 여백 · 알림 위치에 씀
  var bar = $("tabs"), root = document.documentElement.style;
  root.setProperty("--hdr", "0px");
  if (bar && bar.offsetHeight) root.setProperty("--navh", (bar.offsetHeight + 10) + "px");
}

function renderCal() {
  var el = $("cal");
  if (state.calOpen && state.mlDrag) return;                     // 달 줄을 끄는 중: 자동 새로 읽기가 와도 다시 그리지 않음 (뗀 뒤 goPage 가 다시 그림)
  if (!state.calOpen) {
    var was = el.classList.contains("open");
    el.classList.remove("open", "drop");
    if (was && el.innerHTML) {                                  // 열려 있던 달력 → 올라가며 닫힘
      el.classList.add("closing");
      clearTimeout(renderCal._t);
      renderCal._t = setTimeout(function () {
        el.classList.remove("closing");
        if (!state.calOpen) el.innerHTML = "";
      }, state.calPullOut ? CAL_OUT_MS : 180);                 // 쓸어내려 닫을 때는 메뉴 바 뒤로 다 내려갈 때까지
    } else if (!el.classList.contains("closing")) el.innerHTML = "";
    return;
  }
  clearTimeout(renderCal._t);
  el.classList.remove("closing");
  if (!el.classList.contains("open")) { calPullClear(); el.classList.add("open", "drop"); }   // 처음 열 때만 내려오는 효과
  var tk = todayKey();
  var pg = state.calPage || 0;
  // 이전 · 이번 · 다음 달을 옆으로 나란히 그려 둠 → 끌 때 옆 달이 바로 따라 들어옴 (빈 곳이 보이지 않게)
  var oldVp = el.querySelector(".cal-vp"), oldH = oldVp ? parseFloat(oldVp.style.height) || 0 : 0;
  // 제목 · 요일 줄은 넘겨도 제자리 (날짜 칸만 옆으로 움직임)
  var since = Date.now() - (state.calT0 || 0);
  var h = '<div class="cal-mt" style="--t:' + (-since) + 'ms">' + calTitleSvg(calTitle(pg), since) + '</div><div class="cal-head">' +
    DAYS_KO.map(function (d, i) { return '<span class="' + (i === 0 ? "sun" : "") + '">' + d + "</span>"; }).join("") +
    '</div><div class="cal-vp"><div class="cal-track">' +
    (pg > 0 ? calGridHtml(pg - 1, tk) : '<div class="cal-page cal-none"></div>') +
    calGridHtml(pg, tk, true) + calGridHtml(pg + 1, tk) + "</div></div>" + mlineHtml(pg) +
    '<button class="cb-today' + (pg === 0 && state.view === tk ? " here" : "") + '"><i class="cbt-dot"></i>NOW</button>';   // 이미 오늘 날짜 화면일 때만 회색 (다른 날짜 · TIMELINE 에서는 누를 수 있게 진하게)   // 오른쪽 위 (제목 줄)
  el.innerHTML = h;
  fixDigits(el);
  calSheet();
  if (el.querySelector(".mline")) mlineCover(el.querySelector(".mline"), 0);
  // 달마다 주 수(4~6줄)가 달라서 → 달력 높이를 지금 달에 맞춰 부드럽게 늘이고 줄임
  var vp = el.querySelector(".cal-vp"), cur = el.querySelectorAll(".cal-page")[1];
  if (vp && cur) {
    var newH = cur.offsetHeight;
    if (oldH && Math.abs(oldH - newH) > 1) {
      vp.style.height = oldH + "px";
      void vp.offsetHeight;
      vp.style.transition = "height .26s cubic-bezier(.2, .8, .2, 1)";
    }
    vp.style.height = newH + "px";
  }
}
// (v176) 첫 페이지(35칸)의 다음 달: 칸마다 칠하지 않고 한 장의 판으로 — 이번 달 판 "밑에" 깔린 듯 
//  · 다음 달 칸들을 줄마다 묶어 계단 모양 하나로 그림 (칸 사이 틈까지 이어짐) → 경계에 이번 달이 드리운 그림자 · 테두리
//  · 1일 칸 위쪽(예전 "1월" 글자 자리)에 작은 "27. 01" 꼬리표 — 경계선 위에 두면 윗줄 일정 점과 겹쳐서
//  · 칸 크기가 바뀌면(창 크기 · 글꼴) refit 이 다시 그림
function calSheet(again) {
  var cal = $("cal");
  if (!cal) return;
  cal.querySelectorAll(".cal-grid").forEach(function (g) {
    var old = g.querySelector(".nmx");
    if (old && !again) return;
    if (old) old.remove();
    var cs = [].slice.call(g.querySelectorAll(".cday.nm"));
    if (!cs.length) return;
    g.classList.add("nmgrid");                                    // 칸 위치(offsetLeft · Top)를 이 판 기준으로 재려면 먼저 (position: relative)
    if (!cs[0].offsetWidth) { requestAnimationFrame(function () { calSheet(); }); return; }   // 아직 자리가 안 잡힘 → 다음 프레임에
    var rows = [];
    cs.forEach(function (c) {
      // 칸 자리(바깥 여백 포함)로 잼 — 고른 날 · 오늘 상자는 여백만큼 작게 그려져서 그대로 재면 그 칸만 따로 떨어진 줄이 됨
      var m = getComputedStyle(c), ml = parseFloat(m.marginLeft) || 0, mt = parseFloat(m.marginTop) || 0;
      var x = c.offsetLeft - ml, w = c.offsetWidth + ml + (parseFloat(m.marginRight) || 0);
      var t = Math.round(c.offsetTop - mt), r = null;
      rows.forEach(function (q) { if (Math.abs(q.t - t) < 4) r = q; });   // offsetTop 은 반올림돼서 1px 쯤 어긋날 수 있음
      if (!r) { r = { l: x, r: 0, t: t, b: t + c.offsetHeight + mt + (parseFloat(m.marginBottom) || 0) }; rows.push(r); }
      r.l = Math.min(r.l, x); r.r = Math.max(r.r, x + w); if (!mt) { r.t = t; r.b = t + c.offsetHeight; }   // 여백 없는 칸 기준으로 줄 높이
    });
    rows.sort(function (a, b) { return a.t - b.t; });
    var n = rows.length - 1, gap = n ? (rows[1].t - rows[0].b) / 2 : 0, P = 3;
    rows.forEach(function (x, i) { x.l -= P; x.r += P; x.t -= i ? gap : P; x.b += i < n ? gap : P; });
    // 계단 모양 꼭짓점 (오른쪽 위부터 시계 방향) · 위 · 왼쪽 경계선
    var pts = [[rows[0].l, rows[0].t], [rows[0].r, rows[0].t], [rows[n].r, rows[n].b], [rows[n].l, rows[n].b]];
    for (var i = n; i > 0; i--) pts.push([rows[i].l, rows[i].t], [rows[i - 1].l, rows[i].t]);
    // 경계선: 이번 달과 맞닿는 위 · 왼쪽만 (달력 바깥 왼쪽 끝은 빼고)
    var edge = n ? "M" + rows[1].l + " " + rows[1].t + "L" + rows[0].l + " " + rows[1].t : "M" + rows[0].l + " " + rows[0].b;
    edge += "L" + rows[0].l + " " + rows[0].t + "L" + rows[0].r + " " + rows[0].t;
    pts = pts.filter(function (p, i) {
      var a = pts[(i + pts.length - 1) % pts.length], c = pts[(i + 1) % pts.length];
      return !((a[0] === p[0] && p[0] === c[0]) || (a[1] === p[1] && p[1] === c[1]));
    });
    var path = pts.map(function (p, i) {        // 모서리는 모두 각지게
      var a = pts[(i + pts.length - 1) % pts.length], c = pts[(i + 1) % pts.length];
      var d1 = Math.hypot(p[0] - a[0], p[1] - a[1]), d2 = Math.hypot(c[0] - p[0], c[1] - p[1]), k = 0;
      return (i ? "L" : "M") + (p[0] + (a[0] - p[0]) / d1 * k) + " " + (p[1] + (a[1] - p[1]) / d1 * k) +
        "L" + (p[0] + (c[0] - p[0]) / d2 * k) + " " + (p[1] + (c[1] - p[1]) / d2 * k);
    }).join("") + "Z";
    var id = "nm" + (calSheet._n = (calSheet._n || 0) + 1), d1 = new Date(keyMs(cs[0].getAttribute("data-k") || todayKey())), mo = String(d1.getFullYear()).slice(2) + ". " + ("0" + (d1.getMonth() + 1)).slice(-2);   // (v182) 꼬리표: "27. 01"
    var box = document.createElement("div");
    box.className = "nmx";
    box.setAttribute("aria-hidden", "true");
    box.innerHTML = '<svg width="' + g.offsetWidth + '" height="' + g.offsetHeight + '"><defs><clipPath id="' + id + 'c"><path d="' + path + '"/></clipPath>' +
      '<filter id="' + id + 'b" x="-10%" y="-10%" width="120%" height="120%"><feGaussianBlur stdDeviation="4"/></filter></defs>' +
      '<path class="nmx-f" d="' + path + '"/>' +
      '<g clip-path="url(#' + id + 'c)"><path class="nmx-s" d="' + edge + '" transform="translate(2 4)" filter="url(#' + id + 'b)"/></g>' +   // 위 판이 드리운 그림자
      '<path class="nmx-e" d="' + edge + '"/></svg>' +                                                                                          // 위 판의 가장자리
      '<span class="nmx-t" style="left:' + (rows[0].l + P + (cs[0].offsetWidth + 2 * (parseFloat(getComputedStyle(cs[0]).marginLeft) || 0)) / 2) + "px;top:" + (rows[0].t + P + 3) + 'px">' + mo + "</span>";
    g.insertBefore(box, g.firstChild);
  });
}
// 달력 제목: 첫 페이지(35칸) = "2026. 11 - 12" (두 달에 걸치면) / 월 페이지 = "2026. 12"
function calTitle(pg) {
  if (pg) { var mo = calMonth(pg); return mo.getFullYear() + ". " + pad(mo.getMonth() + 1); }
  var c = cal35(), a = new Date(keyMs(c[0])), b = new Date(keyMs(c[c.length - 1]));
  var t = a.getFullYear() + ". " + pad(a.getMonth() + 1);
  return a.getMonth() === b.getMonth() ? t : t + " - " + pad(b.getMonth() + 1);
}
// 제목 글씨 (획으로 그어짐) — 페이지를 넘길 때는 전체를 다시 쓰지 않음
//  · 달력을 열 때: 전체를 차례로 씀
//  · "2026. 11 - 12" → "2026. 12": "11 -" 은 사라지고 뒤의 "12" 가 왼쪽으로 미끄러져 붙음 (반대로 넘기면 반대로)
//  · 그 밖에 (12 → 01 처럼): 바뀐 글자만 새로 씀
var CAL_TITLE_O = { h: 17, d0: 0, uniform: 340, seq: 120, sw: 19 };   // 글자 하나 0.34초 · 다음 글자 0.12초 뒤 (숫자로 적음: 위 HD_* 값은 아래에서 정해져서 여기서는 아직 비어 있음)
function calTitleSvg(txt, since) {
  var o = Object.assign({}, CAL_TITLE_O), tr = state.calTr;
  if (since >= 2500) return heroDateSvg(txt, o).svg;                        // 이미 다 쓴 제목: 그대로
  // 열 때: 전체를 빠르게 (글자 하나 0.15초 · 다음 글자는 0.06초 뒤)
  if (!tr) { o.draw = true; o.t = since; o.uniform = 150; o.seq = 60; return heroDateSvg(txt, o).svg; }
  return calTitleTr(tr.from, tr.to, true).svg;
}
// from → to 로 바뀌는 제목 (시간은 .cal-mt 의 --t 로 정함 → 끄는 손가락 위치로 멈춰 두고 앞뒤로 돌릴 수 있음)
//  · 돌려주는 D: 바뀌는 데 걸리는 전체 시간(ms) — 손가락이 한 페이지를 다 끌었을 때 딱 끝나게
function calTitleTr(from, to, fast) {
  var o = Object.assign({}, CAL_TITLE_O, { noT: true }), k = from.indexOf(" - "), k2 = to.indexOf(" - ");
  if (fast) { o.uniform = 150; o.seq = 60; }                       // 끌지 않고 넘어감: 빠르게 (달력을 열 때와 같은 빠르기)
  var tail = from.slice(-2) === to.slice(-2);                      // 끝 두 자리(달)가 같음 → 미끄러져 붙기만
  var ydiff = to.split("").map(function (c, i) { return i < 6 && c !== from.charAt(i); });   // 해(2026 → 2027)에서 바뀐 글자만
  var yN = ydiff.filter(Boolean).length;
  function glyphs(txt, mask) { var n = 0; txt.split("").forEach(function (c, i) { if (mask[i] && HD_GLYPHS[c] && HD_GLYPHS[c][1]) n++; }); return n; }
  // 해에서 바뀐 글자: 예전 글자는 흐려지며 사라지고(아래 겹친 판) 그 자리에 새 글자를 씀 — 나머지 글자는 그대로
  function yearSwap() {
    if (!yN) return "";
    var oo = Object.assign({}, o, { groups: from.split("").map(function (c, i) { return i < 6 && ydiff[i] ? "animation: calTOut .2s ease both; animation-delay: var(--t)" : "opacity: 0"; }) });
    delete oo.draw;
    var no = Object.assign({}, o, { draw: true, d0: 120, anim: ydiff, groups: to.split("").map(function (c, i) { return i < 6 && ydiff[i] ? "" : "opacity: 0"; }) });
    return '<div class="cal-old">' + heroDateSvg(from, oo).svg + '</div><div class="cal-old">' + heroDateSvg(to, no).svg + "</div>";
  }
  var yD = yN ? 120 + (yN - 1) * o.seq + o.uniform : 0;
  // 긴 제목 → 짧은 제목 ("2026. 11 - 01" → "2027. 01"): "11 -" 은 사라지고 뒤 "01" 이 왼쪽으로 미끄러져 붙음 · 해는 바뀐 글자만
  if (k > 0 && k2 < 0 && tail) {
    var xs = heroDateSvg(from, o).xs, a = 6, b = from.length - 2, dx = xs[b] - xs[a];
    var mo = Object.assign({}, o, { groups: from.split("").map(function (c, i) {
      if (i < 6 && ydiff[i]) return "opacity: 0";                // 바뀌는 해 글자는 위 겹친 판에서 처리
      if (i >= a && i < b) return "animation: calTOut .22s ease both; animation-delay: var(--t)";
      if (i >= b) return "--sx:" + (-dx) + "px; animation: calTSlide .38s cubic-bezier(.4, 0, .3, 1) both; animation-delay: calc(120ms + var(--t))";
      return "";
    }) });
    return { svg: heroDateSvg(from, mo).svg + yearSwap(), D: Math.max(500, yD) };
  }
  // 짧은 제목 → 긴 제목 ("2027. 01" → "2026. 11 - 01"): "01" 이 오른쪽으로 비켜나고 그 자리에 "11 -" 을 씀 · 해는 바뀐 글자만
  if (k < 0 && k2 > 0 && tail) {
    var xs2 = heroDateSvg(to, o).xs, a2 = 6, b2 = to.length - 2, dx2 = xs2[b2] - xs2[a2];
    var so = Object.assign({}, o, {
      groups: to.split("").map(function (c, i) {
        if (i < 6 && ydiff[i]) return "opacity: 0";
        return i >= b2 ? "--sx:" + (-dx2) + "px; animation: calTSlideIn .34s cubic-bezier(.4, 0, .3, 1) both; animation-delay: var(--t)" : "";
      }),
      anim: to.split("").map(function (c, i) { return i >= a2 && i < b2; }), draw: true, d0: 200
    });
    return { svg: heroDateSvg(to, so).svg + yearSwap(), D: Math.max(200 + Math.max(0, glyphs(to, so.anim) - 1) * o.seq + o.uniform, yD) };
  }
  // 같은 길이: 바뀐 글자만 (요일 숫자 바뀌는 것처럼) — 앞 글자가 흐려지며 사라지고 그 자리에 새 글자를 씀 / 그 밖에는 전체
  //  · 길이가 달라도 앞의 해("2026. ")는 바뀐 글자만 — 뒤쪽(달 부분)은 새로 씀
  var diff = to.split("").map(function (c, i) { return (from.length !== to.length && i >= 6) || c !== from.charAt(i); });
  var n = glyphs(to, diff);
  if (!n) return { svg: heroDateSvg(to, CAL_TITLE_O).svg, D: 0 };
  o.draw = true; o.anim = diff; o.d0 = 150;
  var oldO = Object.assign({}, CAL_TITLE_O, { noT: true,
    groups: from.split("").map(function (c, i) { return ((from.length === to.length || i < 6) && c === to.charAt(i)) ? "opacity: 0" : "animation: calTOut .2s ease both; animation-delay: var(--t)"; })
  });
  return { svg: heroDateSvg(to, o).svg + '<div class="cal-old">' + heroDateSvg(from, oldO).svg + "</div>", D: 150 + (n - 1) * o.seq + o.uniform };
}
// 끄는 동안 제목: 손가락이 끈 만큼(p = 0 ~ 1)만 바뀜 — 애니메이션을 멈춰 둔 채 그 시점으로 맞춤
function calScrub(dir, p) {
  var mt = $("cal").querySelector(".cal-mt");
  if (!mt) return;
  if (!dir) {                                                    // 끌기 취소 · 넘길 곳 없음: 원래 제목
    if (state.calScrub) { state.calScrub = null; mt.classList.remove("scrub"); mt.innerHTML = heroDateSvg(calTitle(state.calPage || 0), CAL_TITLE_O).svg; }
    return;
  }
  var sc = state.calScrub;
  if (!sc || sc.dir !== dir) {
    var pg = state.calPage || 0, tr = calTitleTr(calTitle(pg), calTitle(pg + dir));
    sc = state.calScrub = { dir: dir, D: tr.D };
    mt.classList.add("scrub");
    mt.innerHTML = tr.svg;
  }
  sc.p = p;
  mt.style.setProperty("--t", (-Math.round(Math.max(0, Math.min(1, p)) * sc.D)) + "ms");
}
// 손을 뗀 뒤: 제목도 달력과 같은 곡선으로 끝까지(1) 또는 처음(0)으로 마저 진행
function calScrubTo(target, ms, done) {
  var sc = state.calScrub;
  if (!sc) { if (done) done(); return; }
  var p0 = sc.p || 0, t0 = performance.now();
  cancelAnimationFrame(calScrubTo._r);
  (function step(now) {
    var k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);   // 달력 움직임(cubic-bezier .2 .8 .2 1)과 비슷하게
    if (state.calScrub) calScrub(sc.dir, p0 + (target - p0) * e);
    if (k < 1) calScrubTo._r = requestAnimationFrame(step); else if (done) done();
  })(t0);
}
// 한 페이지: 위에 "2026. 12" (날짜 화면처럼 획으로 그어지는 글씨) + 요일 줄 + 날짜 칸
//  · 지금 페이지 제목만 그어지는 효과 (달력을 열 때 · 넘겨서 도착했을 때 한 번) — 옆 페이지 제목은 숨겨 두었다가 도착하면 그어짐
//  · 옅은 칸: 앞뒤 달 날짜 / 다음 달 페이지에서 첫 페이지(35칸)에 이미 나온 날짜
function calGridHtml(pg, tk, isCur) {
  var mo = calMonth(pg), m = mo.getMonth();
  var c35 = cal35(), end35 = c35[c35.length - 1];
  var h = '<div class="cal-page' + (isCur ? " cur" : "") + '"><div class="cal-grid">';
  var fk = calFoldKeys(pg), prevFold = pg > 1 ? calFoldSet(pg - 1) : {};
  function cell(k, i) {
    var d = new Date(keyMs(k)), past = k < tk;
    // 옅게: 앞뒤 달 날짜 · 첫 페이지(35칸)에 이미 나온 날짜
    //  · 단, 다음 달 페이지 앞쪽의 이번 달 날짜 중 첫 페이지에 없던 날(예: 1/1 기준 1/31)은 여기서만 보이니 진하게
    //  · (v86) 앞 달 페이지에서 작게 겹쳐 적힌 날(예: 2월 페이지의 1/31)도 여기서는 진하게
    var onlyHere = (pg === 1 && k > end35 && keyMs(k) < mo.getTime()) || (prevFold[k] && k > end35);
    var faint = pg > 0 && !onlyHere && (d.getMonth() !== m || k <= end35);
    // (v165) 첫 페이지(35칸): 이번 달 다음 달 날짜는 칸 바탕을 아주 옅게 달리 칠함 (이번 달 · 다음 달이 은은하게 나뉨)
    var nm = !pg && !past && k.slice(0, 7) > tk.slice(0, 7);
    // 일정 점 (최대 5개) — 오늘은 이미 끝난 일정을 빗금으로
    var daySegs = (!past && state.all) ? segsFor(k).slice(0, 5) : [], nmNow = nowMin();
    var dotsH = daySegs.map(function (g) { return k === tk && g.le <= nmNow ? '<i class="x"></i>' : "<i></i>"; }).join("");
    var hasKey = !past && state.all && state.all.events.some(function (e) { return e.view && e.time === keyMs(k); });
    // 그날 아직 완료 안 한 메모가 하나라도 있으면 작은 메모 심볼 (개수는 표시 안 함 · 다 완료하면 사라짐 · 오늘 칸은 표시 안 함)
    var hasMemo = !past && k !== tk && state.all && (state.all.memos || []).some(function (m) { return m.date === k && !m.done && String(m.text || "").trim() !== ""; });
    var cls = "cday" + (hasKey ? " haskey" : "") + (hasMemo ? " hasmemo" : "") + (!past && isLv(k) ? " lv" : "") + (state.lvPop === k ? " lvpop" : "") + (past ? " past" : "") + (k === tk ? " today" : "") + (k === state.view ? " sel" : "") +
      (isRed(k) ? " sun" : "") + (faint ? " faint" : "") + (nm ? " nm" : "");
    // 첫 페이지(35칸)는 예전처럼 첫 칸 · 1일에 "12월" / 월 페이지는 위 제목이 있으니 TODAY 만
    var mon = k === tk ? '<span class="cmon">NOW</span>'
      : (!pg && (i === 0 || d.getDate() === 1)) ? '<span class="cmon mo" data-en="' + String(d.getFullYear()).slice(2) + ". " + ("0" + (d.getMonth() + 1)).slice(-2) + '">' + (d.getMonth() + 1) + "월</span>" : "";
    h += '<button class="' + cls + '"' + 
      (past ? " disabled" : ' data-k="' + k + '"') + ">" + mon +
      '<span class="cnum">' + (hasKey ? '<i class="hl"></i>' : "") + (!past && isLv(k) ? '<span class="lvt">' + d.getDate() + "</span>" : d.getDate()) + "</span>" +
      '<span class="cdots">' + (past ? PAST_CHECK : dotsH) + (hasMemo ? '<span class="cmemo"></span>' : "") + "</span></button>";
  }
  fk.keys.forEach(cell);
  // (v236) 5줄을 넘친 날짜(30 · 31): 보통 칸과 똑같은 칸을 맨 아랫줄 밑에 덧붙임 — 노선도 왼쪽 끝 자리 (넘치는 날은 늘 일요일부터라 왼쪽 한두 칸)
  //  · 기존 5줄 · 달력 높이는 그대로. 나누는 선이 칸을 감싸 내려온 주머니 모양 (style.css .cal-ext)
  //  · (v238) 모양 전체가 이 페이지에 들어 있어서, 달을 넘기는 동안에도 달력과 함께 바로 따라 들어옴
  var over = Object.keys(fk.fold);
  if (over.length) { h += '</div><div class="cal-grid cal-ext x' + over.length + '" style="--xn:' + over.length + '"><i class="xfl"></i><i class="xln"></i>'; over.forEach(function (i) { cell(fk.fold[i], -1); }); }
  return h + "</div></div>";
}

// =============================================================
// 달 줄 (지하철): 달력 바로 밑 한 줄 — 역 = 달 (0번 역 = 이번 달 = 달력 첫 페이지)
//  .cbot ├ .cb-today (↩ 오늘)
//        └ .mline (넘치는 부분 숨김 · 양 끝 흐림) (고른 달 = 깜빡이는 원)
//                                               └ .mtrack (역이 올라탄 판 — 옆으로 미끄러짐) ├ .ln (역 사이 선) · .ms (역: .dot + "11월")
//  · 역 간격은 MS_GAP, 해마다 색은 YEAR_COL 만 고치면 됨
// =============================================================
var MS_GAP = 62, MS_SIDE = 14;                                   // 역 간격(px) · 가운데 앞뒤로 만드는 역 수 (끌어도 끝이 비지 않게)
var ML_START = new Date(2026, 10, 1);                            // 2026년 11월 — 이보다 앞 달은 회색
var YEAR_COL = ["#ff5f9c", "#c9a2ff", "#ffb0cf"];                // 올해 핫핑크 → 내년 연보라 → 2년 뒤 연분홍 (3년째부터는 마지막 색 그대로)
function yearCol(y) { return YEAR_COL[Math.max(0, Math.min(YEAR_COL.length - 1, y - new Date().getFullYear()))]; }
// 역 하나의 색: 2026년 11월 앞 = 회색 / 지난 달 = 그 해 색을 어둡게 / 이번 달부터 = 그 해 색
function mlCol(p) {
  var mo = calMonth(p);
  if (mo < ML_START || p < 0) return ML_PAST;                 // 지난 달: 옅은 회색 (선은 점선)
  return yearCol(mo.getFullYear());
}
// 지금 페이지(pg)를 가운데(0번)로 두고 앞뒤 MS_SIDE 개씩 · 역 위치 = 가운데 + 번호 × MS_GAP
function mlineHtml(pg) {
  var h = "";
  for (var i = -MS_SIDE; i <= MS_SIDE; i++) {
    var p = pg + i, mo = calMonth(p), c = mlCol(p), x = i * MS_GAP;
    // 역 사이 선: 앞 역 색 → 70% 지점부터 다음 역 색으로
    // 지난 달 → 이번 달까지(이번 달로 들어오는 선 포함)는 촘촘한 점선
    if (i > -MS_SIDE) h += '<i class="ln' + (p <= 0 ? " dash" : "") + '" style="left:calc(50% + ' + (x - MS_GAP) + "px);width:" + MS_GAP + "px;background:linear-gradient(90deg," + mlCol(p - 1) + " 25%," + c + ' 75%)"></i>';
    // 깃발: 1월(해가 바뀌는 곳 · 2027 — 그 역의 선 색) + 이번 달 기준 지난달 앞(지금 12월이면 10월과 11월 사이 · 그 해 2026 — 살짝 어두운 회색 .ys)
    var ys = p === -1 && mo.getMonth() !== 0;
    var flag = (mo.getMonth() === 0 || ys) ? '<i class="mflag' + (ys ? " ys" : "") + '"><b>' + mo.getFullYear() + "</b></i>" : "";
    h += '<button class="ms' + (p === 0 ? " now" : "") + (p < 0 ? " off" : "") + (i === 0 ? " on" : "") + '" data-pg="' + p + '" data-i="' + i + '" style="left:calc(50% + ' + x + "px);--c:" + c + '">' + flag + '<i class="dot"></i><span>' + (mo.getMonth() + 1) + "월</span></button>";
  }
  return '<div class="cbot"><div class="mline"><div class="mtrack">' + h + "</div></div></div>";
}
// 달 줄을 dx(px)만큼 밀고 (ms 동안 미끄러지며) → 가운데에 가장 가까운 역을 꽉 찬 점(.on, 깜빡이는 원)으로
function mlineShift(dx, ms) {
  var ml = $("cal").querySelector(".mline");
  if (!ml) return;
  var tr = ml.querySelector(".mtrack"), k = Math.round(-dx / MS_GAP);
  tr.style.transition = ms ? "transform " + ms + "ms cubic-bezier(.2, .8, .2, 1)" : "none";
  tr.style.transform = "translateX(" + dx + "px)";
  tr.querySelectorAll(".ms").forEach(function (st) { var hit = +st.getAttribute("data-i") === k; st.classList.toggle("on", hit); });
  mlineCover(ml, k);
}
// (v239) 덧붙은 칸(30 · 31)의 주머니에 걸리는 역은 숨김 (선만 주머니까지 이어짐 → 잘린 역 이름이 남지 않음)
//  · k = 지금 가운데에 온 역 → 넘기는 도중 절반을 지날 때 부드럽게 바뀜
function mlineCover(ml, k) {
  var to = Math.max(0, (state.calPage || 0) + k), n = Object.keys(calFoldKeys(to).fold).length;
  var w = ml.clientWidth, edge = n ? 4 + n * ((w - 26) / 7 + 3) : -99;       // 주머니 오른쪽 끝 (style.css .cal-ext 의 --xw 와 같은 셈)
  ml.querySelectorAll(".ms").forEach(function (st) {
    var half = +st.querySelector("span:last-child").textContent.replace(/\D/g, "") > 9 ? 14 : 11;   // 역 이름 너비의 절반 (두 자리 달 · 한 자리 달)
    st.classList.toggle("cov", w / 2 + (+st.getAttribute("data-i") - k) * MS_GAP - half < edge);
  });
}
// 그 페이지(달)로 넘어감 — 한 칸이면 옆 달이 들어오고, 여러 칸이면 옆 칸에 그 달을 미리 그려 두고 한 번에 넘어감
//  · 달 줄도 넘어가는 칸 수만큼 달력과 같은 속도로 미끄러짐
// 오늘 버튼: 달력을 이번 달로 넘긴 뒤(이미 이번 달이면 바로) 달력을 닫고 오늘 날짜 화면을 엶
function goToday() {
  var away = (state.calPage || 0) !== 0;
  if (away) goPage(0);
  setTimeout(function () {
    if (!state.calOpen) return;
    setCal(false);
    state.keepScroll = null;
    selectView(todayKey());
    renderTabs();
    // 날짜 → 날짜로 넘어오면 보던 스크롤을 지키므로, 여기서 지금 시각 줄로 직접 옮김
    requestAnimationFrame(function () {
      var n = document.querySelector("#main .nowline");
      if (n) n.scrollIntoView({ block: "center", behavior: "smooth" });
    });
  }, away ? 520 : 60);
}
function goPage(to) {
  to = Math.max(0, to);
  var from = state.calPage || 0, n = to - from, t = calTrack();
  if (!n || state.calAnim || !t) { mlineShift(0, 220); return; }
  var dir = n > 0 ? 1 : -1;
  if (Math.abs(n) > 1) {
    var slot = t.children[dir > 0 ? 2 : 0];
    if (slot) { slot.outerHTML = calGridHtml(to, todayKey()); calSheet(); }
  }
  state.calAnim = true;
  mlineShift(-n * MS_GAP, 320);
  calTrackSet(t, 0, "transform .32s cubic-bezier(.2, .8, .2, 1)", dir);
  setTimeout(function () {
    state.calAnim = false;
    state.calTr = { from: calTitle(from), to: calTitle(to) };      // 제목은 바뀐 글자만 새로 씀
    state.calT0 = Date.now();
    state.calScrub = null;
    state.calPage = to;
    if (state.calOpen) renderCal();
  }, 340);
}

// 지난 날짜 체크 표시
var PAST_CHECK = '<svg class="pcheck" viewBox="0 0 10 9" fill="none" stroke="#cfcfd6" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 4.8l2.3 2.2L8.5 1.8"/></svg>';

function setCal(open) {
  // 처음 열 때만: 보고 있는 날짜가 있는 5주 — 그 뒤로는 닫았다 열어도 마지막에 넘겨 둔 페이지 그대로 (다시 접속하면 처음부터)
  if (open && !state.calOpen) { state.calT0 = Date.now(); state.calTr = null; }   // 열 때마다 제목 전체가 그어짐
  if (open && !state.calOpen && state.calPage == null) state.calPage = state.view === "TIMELINE" ? 0 : calPageOf(state.view);
  state.calOpen = open;
  var b = document.querySelector(".dbtn");
  if (b) b.classList.toggle("open", open);   // 버튼은 그대로 두고 화살표만 돌림
  renderCal();
}

// TIMELINE 버튼 꾹 누르기(1초): 지금 보는 화면(날짜 화면이면 그 날짜) 그대로 새로 불러옴 — TIMELINE 으로 넘어가지 않음
var tlHold = { t: null, fired: false, x: 0, y: 0 };
function tlHoldEnd() {
  clearTimeout(tlHold.t); tlHold.t = null;
  var b = $("tabs").querySelector(".tab.tl.holding"); if (b) b.classList.remove("holding");
}
$("tabs").addEventListener("pointerdown", function (e) {
  var b = e.target.closest('[data-v="TIMELINE"]');
  if (!b || (e.pointerType === "mouse" && e.button !== 0)) return;
  tlHold.fired = false; tlHold.x = e.clientX; tlHold.y = e.clientY;
  b.classList.add("holding");
  clearTimeout(tlHold.t);
  tlHold.t = setTimeout(function () {
    tlHold.fired = true; tlHoldEnd();
    if (navigator.vibrate) { try { navigator.vibrate(15); } catch (err) {} }
    load(true, true); toast("새로 불러오는 중…");
  }, 1000);
});
$("tabs").addEventListener("pointermove", function (e) { if (tlHold.t && (Math.abs(e.clientX - tlHold.x) > 10 || Math.abs(e.clientY - tlHold.y) > 10)) tlHoldEnd(); });
["pointerup", "pointercancel", "pointerleave"].forEach(function (ev) { $("tabs").addEventListener(ev, function () { if (tlHold.t) tlHoldEnd(); }); });
$("tabs").addEventListener("contextmenu", function (e) { if (e.target.closest('[data-v="TIMELINE"]')) e.preventDefault(); });

$("tabs").addEventListener("click", function (e) {
  e.stopPropagation();   // 아래 "밖을 누르면 닫힘" 처리와 겹치지 않게
  var t = e.target.closest("[data-v],[data-step],[data-cal],[data-act]");
  if (!t || t.disabled) return;
  if (tlHold.fired && t.getAttribute("data-v") === "TIMELINE") { tlHold.fired = false; return; }   // 꾹 누른 뒤 손을 뗀 클릭은 무시 (화면 그대로)
  if (t.hasAttribute("data-act")) {
    state.calOpen = false;
    var a = t.getAttribute("data-act");
    if (a === "hide") {
      state.hideEmpty = !state.hideEmpty;
      try { localStorage.setItem("hideEmpty", state.hideEmpty ? "1" : "0"); } catch (err) {}
      renderPage();
    }
    renderTabs();
    return;
  }
  if (t.hasAttribute("data-cal")) {
    var now = Date.now();
    if (now - (state.lastCalTap || 0) < 350) {          // 따닥 → 오늘 날짜로 바로 이동
      state.lastCalTap = 0;
      state.calOpen = false;
      selectView(todayKey());
      renderTabs();
      return;
    }
    state.lastCalTap = now;
    setCal(!state.calOpen);
    return;
  }
  state.calOpen = false;
  if (t.hasAttribute("data-step")) {
    var stp = Number(t.getAttribute("data-step"));
    var to = state.view === "TIMELINE" ? (stp > 0 ? todayKey() : null) : addDays(state.view, stp);
    if (to && isDayKey(to)) selectView(to); else renderTabs();
    return;
  }
  if (t.getAttribute("data-v") === "TIMELINE" && state.view === "TIMELINE") { load(true, true); toast("새로 불러오는 중…"); }   // 지금 TIMELINE 에서 한 번 더 → 바로 동기화
  selectView(t.getAttribute("data-v"));
  renderTabs();
});
// ---------- 화면 효과 (fx.js) ----------
function hasFx() { return typeof FX === "object" && !!FX; }        // (v170) fx.js 가 없어도 앱은 그대로 동작
function fxWarm() { if (hasFx()) FX.warm(); }

// 달력 날짜 꾹 누르기
//  · 0.45초: 빨간 날 ↔ 검정 (색만 바뀌고 진동 없음 · 일요일은 원래 빨간 날이라 건너뜀) → 여기서 손을 떼면 그대로 저장
//  · 그대로 0.6초 더 누르고 있으면 지이이잉 시작 → 진동과 함께 1.5초 버티면 뾱! 연두·보라 날(특별한 날)
//  · 진동이 온 뒤에 손을 떼면 → 취소되고 검정 (원래 빨간 날이었어도 검정)
//  · 연두·보라 날은 살짝 꾹(0.45초)만 해도 바로 검정 (일요일이면 빨강) + 짧은 진동
//  · 손가락이 조금 흔들려도(14px 까지) 취소되지 않게 / 터치 뒤 따라오는 가짜 마우스 이벤트는 무시
var CAL_HOLD_MS = 450, LV_GRACE_MS = 600, LV_BUZZ_MS = 1500;
var cpress = { t: null, fired: false, x: 0, y: 0, pid: null, k: null, stage: 0, hol: null };
function vib(p) { if (navigator.vibrate) { try { navigator.vibrate(p); } catch (err) {} } }
function calCell(k) { return k ? $("cal").querySelector('.cal-page.cur [data-k="' + k + '"]') : null; }   // 같은 날짜가 옆 페이지에도 있을 수 있어서 지금 페이지에서만
function calPressStart(e) {
  if (e.button > 0) return;
  var c = e.target.closest("[data-k]");
  if (!c) return;
  calPressEnd();                                     // 앞에 누르던 것 정리
  cpress.fired = false; cpress.x = e.clientX; cpress.y = e.clientY; cpress.pid = e.pointerId;
  cpress.k = c.getAttribute("data-k"); cpress.stage = 0; cpress.hol = null;
  c.classList.add("pressing");
  cpress.t = setTimeout(calHold1, CAL_HOLD_MS);
}
function calHold1() {                                // 0.45초: 빨간 날 ↔ 검정 (화면만, 저장은 손 뗄 때)
  var k = cpress.k;
  cpress.fired = true;
  // 이제부터 손가락은 달력 전체가 붙잡음 → 칸이 새로 그려져도 "손 뗌"을 놓치지 않음
  try { $("cal").setPointerCapture(cpress.pid); } catch (err) {}
  if (isLv(k)) { vib(15); cpress.stage = 0; setLv(k, false); return; }   // 연두·보라 날 → 바로 검정 (여기서 끝)
  // 빨간 날 ↔ 검정은 진동 없이 색만 바뀜 → 진동이 오면 그때부터는 "특별한 날 만들기" (떼면 취소)
  cpress.stage = 1;
  if (new Date(keyMs(k)).getDay() !== 0) cpress.hol = holidayLocal(k);
  var c = calCell(k);
  if (c) c.classList.add("pressing");
  cpress.t = setTimeout(calBuzz, LV_GRACE_MS);
}
// 끊기지 않는 진동: 필요한 길이만큼 한 번에 길게 → 멈출 때는 1ms 진동으로 덮어쓴 뒤 0
//  (vibrate(0) 만으로는 안 멈추는 휴대폰이 있어서, 짧은 진동으로 바꿔치기해 확실히 끊음)
var vibT = null;
function vibLong(ms) {
  if (vibT) clearInterval(vibT);
  var end = Date.now() + ms;
  vib(Math.min(ms, 1000));
  vibT = setInterval(function () {
    var left = end - Date.now();
    if (left <= 30) { clearInterval(vibT); vibT = null; return; }
    vib(Math.min(left, 1000));                                 // 진동이 도는 중에 다시 걸어서 끊김 없이 이어짐
  }, 400);
}
function vibStop() { if (vibT) { clearInterval(vibT); vibT = null; } vib(1); vib(0); }
function buzzStart() { buzzStop(); cpress.bz = true; vibLong(LV_BUZZ_MS + 400); }
function buzzStop() { if (cpress.bz) { cpress.bz = false; vibStop(); } }
function calBuzz() {                                 // 그대로 계속 누름 → 지이이잉 1.5초
  var k = cpress.k;
  cpress.stage = 2;
  var c = calCell(k);
  if (c) { c.classList.remove("pressing"); c.style.setProperty("--chg", LV_BUZZ_MS + "ms"); c.classList.add("charging"); }
  buzzStart();
  cpress.t = setTimeout(calHold2, LV_BUZZ_MS);
}
function calHold2() {                                // 1.5초 꽉 채움 → 뾱 (빨간 날 지정은 setLv 가 풀어 줌)
  var k = cpress.k;
  buzzStop();
  cpress.stage = 3;
  cpress.hol = null;
  var c = calCell(k);
  if (c) c.classList.remove("charging");
  var b = c && c.getBoundingClientRect();
  lvSeen[k] = 1;
  setLv(k, true);
  if (b && hasFx()) FX.aurora(b.left + b.width / 2, b.top + b.height / 2);   // (v170) 누른 칸에서 오로라가 퍼짐
}
// (v170) 특별한 날 화면에 처음 들어가면 위에서 오로라가 한 번 은은하게 흐름 (날짜마다 앱을 켠 동안 한 번만 → 거슬리지 않고 배터리도 안 씀)
var lvSeen = {};
function lvGreet() {
  var k = state.view;
  if (k === "TIMELINE" || lvSeen[k] || !isLv(k) || !hasFx()) return;
  clearTimeout(lvGreet._t);
  lvGreet._t = setTimeout(function () {                          // 화면이 넘어오는 움직임이 끝난 뒤에
    if (state.view !== k || lvSeen[k] || state.swiping || state.edit || state.memo || state.kv || state.killing) return;
    if (FX.aurora()) lvSeen[k] = 1;
  }, 320);
}
function calPressMove(e) {
  if (!cpress.k || e.pointerId !== cpress.pid) return;
  if (Math.abs(e.clientX - cpress.x) > 14 || Math.abs(e.clientY - cpress.y) > 14) calPressEnd(e);
}
function calPressEnd(e) {
  if (e && e.pointerId != null && e.pointerId !== cpress.pid) return;
  clearTimeout(cpress.t);
  if (cpress.fired) cpress.endAt = Date.now();
  var c = calCell(cpress.k);
  if (c) c.classList.remove("pressing", "charging");
  if (cpress.stage === 1 && cpress.hol !== null) holidaySend(cpress.k, cpress.hol);   // 0.45초 뒤 바로 뗌 → 빨간 날 · 검정 저장
  if (cpress.bz) buzzStop();
  if (cpress.stage === 2) {                           // 지이잉 도중에 뗌 → 취소하고 검정으로 (진동도 바로 멈춤)
    if (cpress.hol === true) holidayLocal(cpress.k);  // 방금 빨갛게 보인 것 → 원래 검정 (저장할 것 없음)
    else if (cpress.hol === false) holidaySend(cpress.k, false);   // 원래 빨간 날 → 검정으로 저장
  }
  cpress.hol = null; cpress.stage = 0; cpress.k = null;
}
// 누르기는 포인터 이벤트로 (손가락 · 마우스 같은 길)
$("cal").addEventListener("pointerdown", calPressStart);
$("cal").addEventListener("pointermove", calPressMove);
["pointerup", "pointercancel"].forEach(function (ev) { $("cal").addEventListener(ev, function (e) { if (cpress.k) calPressEnd(e); }); });
$("cal").addEventListener("pointerleave", function (e) { if (cpress.k && e.pointerType === "mouse" && !cpress.fired) calPressEnd(e); });
$("cal").addEventListener("contextmenu", function (e) { e.preventDefault(); });
// 달력 옆으로 넘기기: 누른 채 좌우로 끌면 달력이 손가락을 그대로 따라 움직임
//  · 왼쪽으로 끌어 놓으면 다음 5주 (끝없이) / 오른쪽으로 → 이전 5주 (이번 주까지 — 더 앞은 고무줄처럼 살짝만 끌리고 돌아옴)
//  · 화면 폭의 22% 넘게 끌었거나 빠르게 휙 넘기면 넘어가고, 아니면 제자리로 돌아감
var calDrag = null;
function calTrack() { return $("cal").querySelector(".cal-track"); }
// 가운데 페이지 기준 dx(px)만큼 옮김 (페이지 하나 = 100% + 간격 16px)
function calTrackSet(t, dx, tr, pages) {
  if (!t) return;
  t.style.transition = tr || "none";
  var base = -1 - (pages || 0);                                  // pages: 1 = 다음 페이지 자리 / -1 = 이전 페이지 자리
  t.style.transform = "translateX(calc(" + (base * 100) + "% + " + (base * 16 + dx) + "px))";
}
$("cal").addEventListener("touchstart", function (e) {
  if (!state.calOpen || e.touches.length !== 1 || state.calAnim || e.target.closest(".cbot")) { calDrag = null; return; }
  calDrag = { x: e.touches[0].clientX, y: e.touches[0].clientY, lock: 0, dx: 0, lastX: e.touches[0].clientX, lastT: Date.now(), v: 0 };
}, { passive: true });
$("cal").addEventListener("touchmove", function (e) {
  if (!calDrag || !state.calOpen) return;
  var x = e.touches[0].clientX, dx = x - calDrag.x, dy = e.touches[0].clientY - calDrag.y;
  if (!calDrag.lock) {
    if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    calDrag.lock = Math.abs(dx) > Math.abs(dy) ? 1 : -1;      // 처음 움직인 방향으로 고정 (세로면 끌기 안 함)
    if (cpress.k && !cpress.fired) calPressEnd();                // 끌기 시작하면 꾹 누르기는 취소
    else if (calDrag.lock === 1 && cpress.k) calPressEnd();
    else if (cpress.k) { calDrag = null; return; }               // 꾹 누르는 중(빨간 날 · 특별한 날)에는 아래로 끌어도 닫지 않음
  }
  if (calDrag.lock === -1) { calPullMove(e.touches[0].clientY); return; }
  var now = Date.now();
  if (now > calDrag.lastT) { calDrag.v = (x - calDrag.lastX) / (now - calDrag.lastT); calDrag.lastX = x; calDrag.lastT = now; }
  if (dx > 0 && !(state.calPage > 0)) dx = dx * .3;            // 이번 주보다 앞은 없음 → 고무줄
  calDrag.dx = dx;
  calTrackSet(calTrack(), dx);
  var w = $("cal").clientWidth || 360;
  mlineShift(dx / (w + 16) * MS_GAP);                            // 달 줄도 미는 만큼 따라옴 (한 페이지 = 한 역)
  // 제목도 손가락을 따라 바뀜 (넘어갈 수 있는 쪽으로 끌 때만)
  var sdir = dx < 0 ? 1 : (dx > 0 && state.calPage > 0) ? -1 : 0;
  calScrub(sdir, Math.abs(dx) / (w + 16));
}, { passive: true });
// (v229) 달력을 아래로 쓸어내려 닫기: 손가락을 따라 내려옴 → 70px 넘게 내렸거나 빠르게 휙 쓸면 닫히고, 아니면 제자리로
//  · (v233) 옅어지지 않고 그대로 아래 메뉴 바 뒤로 들어감 (앞뒤 순서는 style.css .cal 의 z-index)
var CAL_OUT_MS = 260;
function calPullMove(y) {
  var d = calDrag, now = Date.now(), dy = Math.max(0, y - d.y);
  if (state.mlDrag) return;
  if (now > d.lastT) { d.v = (y - (d.lastY == null ? d.y : d.lastY)) / (now - d.lastT); d.lastY = y; d.lastT = now; }
  d.dy = dy;
  var el = $("cal");
  el.style.transition = "none";
  el.style.transform = "translateY(" + dy + "px)";
}
function calPullClear() { var st = $("cal").style; clearTimeout(calPullClear._t); st.transition = st.transform = st.animation = ""; }
function calPullEnd(d, cancel) {
  if (!d.dy) { calPullClear(); return; }
  var el = $("cal"), close = !cancel && (d.dy > 70 || (d.v > .45 && d.dy > 20));
  if (close) {
    var out = window.innerHeight - (el.getBoundingClientRect().top - d.dy) + 12;   // 화면 아래로 완전히 나가는 거리
    el.style.animation = "none";                                 // 원래 닫힘 효과 대신, 끌던 자리에서 메뉴 바 뒤로 그대로 내려감
    el.style.transition = "transform " + (CAL_OUT_MS - 20) + "ms cubic-bezier(.3, .3, .6, 1)";
    el.style.transform = "translateY(" + out + "px)";
    state.calPullOut = true; setCal(false); state.calPullOut = false;
  } else { el.style.transition = "transform .18s ease-out"; el.style.transform = "translateY(0)"; }
  calPullClear._t = setTimeout(calPullClear, close ? CAL_OUT_MS + 20 : 200);
}
function calDragEnd(e) {
  var d = calDrag; calDrag = null;
  if (d && d.lock === -1) { calPullEnd(d, e && e.type === "touchcancel"); return; }
  if (!d || d.lock !== 1) return;
  var t = calTrack(), w = $("cal").clientWidth || 360, dx = d.dx;
  var dir = dx < 0 ? 1 : -1;                                     // 1 = 다음 5주, -1 = 이전 5주
  var go = (Math.abs(dx) > w * .22 || (Math.abs(d.v) > .45 && Math.abs(dx) > 24)) && !(dir < 0 && !(state.calPage > 0));
  if (!go) {                                                     // 제자리로: 제목도 원래대로 되돌아감
    calTrackSet(t, 0, "transform .28s cubic-bezier(.2, .8, .2, 1)");
    mlineShift(0, 280);
    calScrubTo(0, 280, function () { calScrub(0); });
    return;
  }
  calScrubTo(1, 300);                                            // 넘어감: 제목도 마저 바뀜
  // 끌던 방향으로 옆 페이지가 끝까지 들어와 자리를 잡은 뒤 → 그 페이지를 가운데로 다시 그림 (보이는 건 그대로)
  state.calAnim = true;
  var done = false;
  function settle() {                                            // 움직임이 다 끝난 순간 한 번만 → 바뀐 게 눈에 보이지 않음
    if (done) return; done = true;
    state.calAnim = false;
    var fromT = calTitle(state.calPage || 0);
    state.calPage = Math.max(0, (state.calPage || 0) + dir);
    // 제목은 끄는 동안 이미 다 바뀌었음 → 새로 그릴 때는 바뀐 제목 그대로 (다시 쓰지 않음)
    //  (끄기 없이 넘어온 경우만 대비해서 바뀐 곳만 새로 쓰도록 남겨 둠)
    state.calTr = state.calScrub ? null : { from: fromT, to: calTitle(state.calPage) };
    state.calT0 = state.calScrub ? 0 : Date.now();
    state.calScrub = null;
    if (state.calOpen) renderCal();
  }
  if (t) t.addEventListener("transitionend", settle, { once: true });
  setTimeout(settle, 380);                                       // transitionend 가 안 오는 경우 대비
  calTrackSet(t, 0, "transform .3s cubic-bezier(.2, .8, .2, 1)", dir);
  mlineShift(-dir * MS_GAP, 300);
}
$("cal").addEventListener("touchend", calDragEnd, { passive: true });
$("cal").addEventListener("touchcancel", calDragEnd, { passive: true });

// ---------- 달 줄: 역 누르기 · 손으로 끌기 ----------
//  · 누름: 시작 위치 기억 / 옆으로 8px 넘게 움직이면 끌기 시작 (끄는 동안 자동 새로 읽기가 달력을 다시 그리지 않게 잠금)
//  · 이번 달(0번 역)보다 앞으로 끌면 고무줄처럼 덜 따라옴
//  · 뗌: 끈 거리 ÷ 62px 를 반올림한 칸 수만큼 넘어감 · 짧게 휙 쓸면 한 칸
(function () {
  var d = null;
  $("cal").addEventListener("pointerdown", function (e) {
    var ml = e.target.closest(".mline");
    if (!ml || state.calAnim || e.button > 0) return;
    d = { x: e.clientX, t: Date.now(), on: false, dx: 0, id: e.pointerId, ml: ml };
  });
  $("cal").addEventListener("pointermove", function (e) {
    if (!d || e.pointerId !== d.id) return;
    var dx = e.clientX - d.x;
    if (!d.on) {
      if (Math.abs(dx) < 8) return;
      d.on = true;
      state.mlDrag = true;
      try { d.ml.setPointerCapture(d.id); } catch (x) {}       // 앱 밖에서 손을 떼도 끝을 받음
    }
    var room = (state.calPage || 0) * MS_GAP;                      // 오른쪽(앞 달)으로 끌 수 있는 거리
    if (dx > room) dx = room + (dx - room) * .3;
    d.dx = dx;
    mlineShift(dx);
  });
  function end(e) {
    if (!d || (e && e.pointerId !== d.id)) return;
    var g = d; d = null;
    if (!g.on) return;                                             // 끌지 않았으면 → 아래 click 이 역 누르기를 처리
    state.mlDrag = false;
    state.mlNoClick = Date.now();
    var n = Math.round(-g.dx / MS_GAP);
    if (!n && Math.abs(g.dx) > 18 && Date.now() - g.t < 260) n = g.dx < 0 ? 1 : -1;   // 짧게 휙 → 한 칸
    goPage((state.calPage || 0) + n);
  }
  $("cal").addEventListener("pointerup", end);
  $("cal").addEventListener("pointercancel", end);
  $("cal").addEventListener("click", function (e) {
    var b = e.target.closest(".ms[data-pg], .cb-today");
    if (!b) return;
    e.stopPropagation();
    if (Date.now() - (state.mlNoClick || 0) < 400) return;         // 끌고 뗀 직후의 클릭은 무시
    if (b.classList.contains("cb-today")) { goToday(); return; }
    goPage(+b.getAttribute("data-pg"));
  });
})();

// 빨간 날: 화면만 먼저 바꾸고(→ 켜졌는지 돌려줌) 저장은 따로
function holidayLocal(k) {
  var list = state.all.holidays || (state.all.holidays = []);
  var i = list.indexOf(k), on = i < 0;
  if (on) list.push(k); else list.splice(i, 1);
  renderTabs();
  renderPage();
  return on;
}
function holidaySend(k, on) {
  state.pending++;
  state.seq++;
  google.script.run
    .withSuccessHandler(function () { state.pending--; saveCache(); })
    .withFailureHandler(function (err) {
      state.pending--;
      var list = state.all.holidays || (state.all.holidays = []), j = list.indexOf(k);
      if (on && j >= 0) list.splice(j, 1); else if (!on && j < 0) list.push(k);
      renderTabs();
      renderPage();
      toast(saveErr(err));
    })
    .setHoliday({ date: k, on: on });
}

// 연두·보라 날 켜고 끄기: 화면 먼저 바꾸고(칸 · 날짜가 뾱) 시트(문서 속성)에 저장, 실패하면 되돌림
//  · 켜면 그날 빨간 날 지정은 풀림 → 끄면 검정 (일요일이면 빨강)
function setLv(k, on) {
  var lv = state.all.lvdays || (state.all.lvdays = []), hol = state.all.holidays || (state.all.holidays = []);
  var wasL = lv.indexOf(k) >= 0, wasH = hol.indexOf(k) >= 0;   // (v137) 실패하면 이 날짜 하나만 되돌림
  var i = lv.indexOf(k);
  if (on && i < 0) lv.push(k);
  if (!on && i >= 0) lv.splice(i, 1);
  if (on && hol.indexOf(k) >= 0) hol.splice(hol.indexOf(k), 1);
  state.lvPop = k;
  renderTabs();
  renderPage();
  state.lvPop = null;
  state.pending++;
  state.seq++;
  google.script.run
    .withSuccessHandler(function () { state.pending--; saveCache(); })
    .withFailureHandler(function (err) {
      state.pending--;
      var L = state.all.lvdays || (state.all.lvdays = []), H = state.all.holidays || (state.all.holidays = []);
      var li = L.indexOf(k), hi = H.indexOf(k);
      if (wasL && li < 0) L.push(k); else if (!wasL && li >= 0) L.splice(li, 1);
      if (wasH && hi < 0) H.push(k); else if (!wasH && hi >= 0) H.splice(hi, 1);
      renderTabs();
      renderPage();
      toast(saveErr(err));
    })
    .setLvDay({ date: k, on: on });
}

$("cal").addEventListener("click", function (e) {
  e.stopPropagation();
  if (cpress.fired) { cpress.fired = false; return; }   // 꾹 누른 뒤에는 이동하지 않음
  var c = e.target.closest("[data-k]");
  if (!c) return;
  state.calOpen = false;
  selectView(c.getAttribute("data-k"));
  renderTabs();
});
// 달력 밖을 누르면 닫힘
//  · 먼저 받는 단계(capture)에서 처리 → 빈 칸 누르기로 일정 추가 창이 열리지 않음
document.addEventListener("click", function (e) {
  // 꾹 누르고 뗀 직후 따라오는 "클릭"은 무시 (누르던 칸이 새로 그려져서 클릭이 달력 밖으로 떨어져 달력이 닫히던 문제)
  if (Date.now() - (cpress.endAt || 0) < 700) return;
  if (state.calOpen && !e.target.closest("header")) { e.stopPropagation(); e.preventDefault(); setCal(false); }
}, true);

// 날짜·시간 숫자를 한 글자씩 같은 폭 상자에 넣음 (글꼴과 상관없이 정렬 고정)
var FIXED_NUM = ".tab, .dch, .evdate, .dday, .gut, .elab, .tm, .nowline > span, #mmSub";
function fixDigits(root) {
  root.querySelectorAll(FIXED_NUM).forEach(function (el) {
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var nodes = [], t;
    while ((t = walker.nextNode())) {
      // 색이 흐르는 글자(.flowt)는 나누지 않음 — 나누면 휴대폰에 따라 글자가 안 보일 수 있음
      if (/\d/.test(t.nodeValue) && !(t.parentNode.classList && t.parentNode.classList.contains("n")) &&
        !(t.parentNode.closest && t.parentNode.closest(".flowt, .lvt, .bng, .fromln .elab, .untilln .elab"))) nodes.push(t);
    }
    nodes.forEach(function (node) {
      var wrap = document.createElement("span");
      wrap.style.whiteSpace = "nowrap";
      node.nodeValue.split(/(\d)/).forEach(function (part) {
        if (!part) return;
        if (/^\d$/.test(part)) {
          var sp = document.createElement("span");
          sp.className = "n";
          sp.textContent = part;
          wrap.appendChild(sp);
        } else {
          wrap.appendChild(document.createTextNode(part));
        }
      });
      node.parentNode.replaceChild(wrap, node);
    });
  });
}

// (v184) 특별한 날 빛 흐름(lgFlow 6초): 화면을 다시 그려도 처음부터 다시 시작하지 않게 시계에 맞춤 → 요일 알약 등이 툭 끊기지 않음
var LGFLOW_MS = 6000;
function syncFlow(root) {
  if (!root) return;
  var d = -(Date.now() % LGFLOW_MS) + "ms";
  root.querySelectorAll(".wpill.w-lv, .daykey, .hero-pill.hot").forEach(function (el) { el.style.animationDelay = d; });
}
function renderPage() {
  if (state.swiping) { state.renderLater = true; return; }   // 옆으로 끄는 중: 끝난 뒤에 그림 (끄던 화면이 갑자기 바뀌지 않게)
  if (state.kv || state.killing) { state.drawLater = true; return; }   // (v170) 사진 크게 보기 · 삭제 연출 중: 끝난 뒤에 그림 (연출이 끊기거나 엉뚱한 사진 자리로 닫히지 않게)
  if (!state.all) {
    $("main").innerHTML = state.err ? '<div class="loading lderr">일정을 불러오지 못했어요<small>' + esc(state.err) + '</small><button type="button" data-reload="1">다시 시도</button></div>' : '<div class="loading">LOADING…</div>';
    return;
  }
  state.drawLater = false;
  state.drawnMin = nowMin();                 // 1분마다 다시 그릴지 판단용
  state.drawnDay = todayKey();
  applyTheme();
  if (state.view === "TIMELINE") renderTimeline(state.all);
  else renderDay(state.view);
  fixDigits($("main"));
  ringCards();
  tintKeys();
  joinKeys();
  syncFlow($("main"));

  // 날짜를 바꿨을 때만 옆으로 미끄러지는 효과 (자동 새로고침 때는 그대로)
  var m = $("main");
  m.classList.remove("slide-next", "slide-prev");
  if (state.slide) { void m.offsetWidth; m.classList.add("slide-" + state.slide); state.slide = null; }

  measureHero();
  if (state.keepScroll) {
    restoreAnchor(state.keepScroll);
    state.keepScroll = null;
    state.scrollNow = false;
  } else if (state.scrollNow) {
    state.scrollNow = false;
    var n = document.querySelector("#main .nowline");
    if (n) n.scrollIntoView({ block: "center" });
  }
  updateHeroCompact();
  impShKick();
  lvGreet();
  tbdDash();
  liveText();
  dotGems();
  if (hasFx()) FX.backdrop();                                   // 움직이는 조명 배경
}

// (v170) 미뤄 둔 그리기: 사진 창이 다 닫히거나 삭제 연출이 끝난 뒤
function drawPending() { if (!state.drawLater || state.kv || state.killing) return; state.drawLater = false; renderPage(); }

// ---------- TIMELINE 오늘 카드 테두리의 도는 빛 ----------
// 카드 실제 크기로 테두리 길이를 재서 1초에 RING_SPEED px 씩 일정하게 돎 (20초마다 다시 그려도 시간에 맞춘 위치에서 이어서 돎)
var RING_SPEED = 320;                                          // 1초에 몇 px
var RING_BW = 2, RING_CUT = 12.4;                              // 오늘 카드 테두리 두께 · 깎인 모서리 크기 (index.html CUT.card 와 같게)
var RING_N = 24, RING_LEN = .45, RING_MAX = .9, RING_EASE = 1.8;   // 꼬리 겹 수 · 길이 · 머리 진하기 · 옅어지는 속도
var RING_TAIL = [], RING_OP = [];
(function () {
  var a = [];
  for (var j = 0; j <= RING_N; j++) a[j] = j === RING_N ? 0 : RING_MAX * Math.pow((RING_N - j) / RING_N, RING_EASE);
  for (var i = 0; i < RING_N; i++) {
    RING_TAIL[i] = RING_LEN * (i + 1) / RING_N;
    RING_OP[i] = 1 - (1 - a[i]) / (1 - a[i + 1]);   // 겹쳐진 결과가 머리 RING_MAX → 꼬리 끝 0 으로 부드럽게
  }
})();
var RING_STILL = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
// 테두리 위에 도는 빛 하나 그리기
//  · host 안에 cls 이름의 svg 를 (없으면) 만들고, 모서리가 깎인 사각형(w × h, 깎인 크기 c) 둘레를 따라 돌림
//  · dir: -1 = 시계 방향 / 1 = 반대 방향 · speed: 1초에 몇 px (없으면 RING_SPEED)
function ringRun(host, cls, w, h, c, dir, now, speed) {
  var svg = host.querySelector(":scope > ." + cls);
  if (!svg) {
    svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", cls);
    svg.setAttribute("aria-hidden", "true");
    for (var n = 0; n < RING_N; n++) svg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path"));
    host.appendChild(svg);
  }
  if (w <= 0 || h <= 0) return;
  // 좌표 = svg 크기 (w + 테두리 두께) 로 고정하고 화면에 꽉 맞춰 늘림 → 휴대폰에서 svg 크기가 픽셀 단위로 반올림돼도 테두리와 어긋나지 않음
  svg.setAttribute("viewBox", "0 0 " + (w + RING_BW) + " " + (h + RING_BW));
  svg.setAttribute("preserveAspectRatio", "none");
  var o = RING_BW / 2, R = o + w, B = o + h;
  // 꺾이는 여덟 곳을 카드 테두리와 똑같이 살짝 둥글림
  var V = [[o + c, o], [R - c, o], [R, o + c], [R, B - c], [R - c, B], [o + c, B], [o, B - c], [o, o + c]], q = c * .265;
  function to(a, b) { var l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; return (a[0] + (b[0] - a[0]) / l * q) + " " + (a[1] + (b[1] - a[1]) / l * q); }
  var path = V.map(function (p, i) { return (i ? "L" : "M") + to(p, V[(i + 7) % 8]) + "Q" + p[0] + " " + p[1] + " " + to(p, V[(i + 1) % 8]); }).join("") + "Z";
  var p0 = svg.querySelector("path"); p0.setAttribute("d", path);
  var P = p0.getTotalLength() || 2 * (w + h);                // 둘레 길이
  var dur = P / (speed || RING_SPEED) * 1000;
  [].forEach.call(svg.querySelectorAll("path"), function (el, i) {
    el.setAttribute("d", path);
    el.style.opacity = RING_OP[i].toFixed(4);
    var L = RING_TAIL[i] * P;
    // 꼬리는 머리 뒤쪽으로: 반대 방향이면 선 · 빈칸 순서를 뒤집음
    el.style.strokeDasharray = dir < 0 ? "0 " + (P - L) + " " + L + " 0" : L + " " + (P - L);   // 짝수 개 (홀수면 선·빈칸이 뒤바뀜)
    if (el._a) el._a.cancel();
    if (RING_STILL || !el.animate) return;
    el._a = el.animate([{ strokeDashoffset: "0px" }, { strokeDashoffset: (dir < 0 ? -P : P) + "px" }], { duration: dur, iterations: Infinity });
    el._a.currentTime = now % dur;
  });
}
function ringCards() {
  var now = Date.now();
  // 크기는 소수점까지 (offsetWidth 는 반올림돼서 아래쪽이 반 픽셀쯤 어긋남)
  $("main").querySelectorAll(".daycard.today").forEach(function (card) {
    var cb = card.getBoundingClientRect();
    ringRun(card, "ring", cb.width - RING_BW, cb.height - RING_BW, RING_CUT, -1, now);
  });
}
// 사진의 배경색: 가장자리(사진 바깥 테두리 = 대개 배경)에서 가장 많이 보이는 색 → { css }
var pbgCache = {};
function photoBg(img) {
  var key = img.src;
  if (key in pbgCache) return pbgCache[key];
  var out = null;
  try {
    var N = 24, c = document.createElement("canvas");
    c.width = N; c.height = N;
    var g = c.getContext("2d");
    g.drawImage(img, 0, 0, N, N);
    // 바깥 두 줄 픽셀을 비슷한 색끼리 묶어서 가장 많은 색 무리의 평균 (여러 색을 그냥 섞으면 탁한 회색이 됨)
    var d = g.getImageData(0, 0, N, N).data, bins = {}, top = null;
    for (var y = 0; y < N; y++) for (var x = 0; x < N; x++) {
      if (x > 1 && x < N - 2 && y > 1 && y < N - 2) continue;
      var i = (y * N + x) * 4, k = (d[i] >> 5) + "," + (d[i + 1] >> 5) + "," + (d[i + 2] >> 5);
      var s = bins[k] || (bins[k] = { n: 0, r: 0, g: 0, b: 0 });
      s.n++; s.r += d[i]; s.g += d[i + 1]; s.b += d[i + 2];
      if (!top || s.n > top.n) top = s;
    }
    var r = Math.round(top.r / top.n), gg = Math.round(top.g / top.n), b = Math.round(top.b / top.n);
    out = { css: "rgb(" + r + "," + gg + "," + b + ")" };
  } catch (e) { out = null; }
  return (pbgCache[key] = out);
}
// 사진의 핵심 색: 사진 전체를 색상(hue) 12칸으로 나눠 "많이 쓰였고 + 또렷한" 칸을 고름 → { h, s, l }
//  · TIMELINE 사진 둘레 획이 이 색을 씀
var pkeyCache = {};
function photoKey(img) {
  var key = img.src;
  if (key in pkeyCache) return pkeyCache[key];
  var out = null;
  try {
    var N = 32, c = document.createElement("canvas");
    c.width = N; c.height = N;
    var g = c.getContext("2d");
    g.drawImage(img, 0, 0, N, N);
    var d = g.getImageData(0, 0, N, N).data, bins = [];
    for (var i = 0; i < 12; i++) bins.push({ w: 0, s: 0, l: 0, x: 0, y: 0 });
    for (var p = 0; p < d.length; p += 4) {
      var r = d[p] / 255, gg = d[p + 1] / 255, b = d[p + 2] / 255, mx = Math.max(r, gg, b), mn = Math.min(r, gg, b), l = (mx + mn) / 2, dd = mx - mn;
      if (dd < .08 || l < .12 || l > .94) continue;               // 회색 · 너무 어둡거나 밝은 픽셀은 빼고
      var s = dd / (1 - Math.abs(2 * l - 1)), h;
      if (mx === r) h = ((gg - b) / dd) % 6; else if (mx === gg) h = (b - r) / dd + 2; else h = (r - gg) / dd + 4;
      h = (h * 60 + 360) % 360;
      var w = s * s, k = bins[Math.floor(h / 30) % 12];               // 또렷할수록 무게를 더 줌
      k.w += w; k.s += s * w; k.l += l * w;
      k.x += Math.cos(h * Math.PI / 180) * w; k.y += Math.sin(h * Math.PI / 180) * w;
    }
    var top = bins.reduce(function (a, b2) { return b2.w > a.w ? b2 : a; });
    if (top.w > .5) out = { h: Math.round((Math.atan2(top.y, top.x) * 180 / Math.PI + 360) % 360), s: top.s / top.w, l: top.l / top.w };
  } catch (e) { out = null; }
  return (pkeyCache[key] = out);
}
// 글꼴이 늦게 내려와 글자 폭이 바뀌면 테두리 빛 · 위 날짜 칩 자리를 다시 잼 (한 프레임에 한 번)
function refit() {
  if (refit._r) return;
  refit._r = requestAnimationFrame(function () { refit._r = 0; ringCards(); measureHero(); calSheet(true); if ($("cal").querySelector(".mline") && !state.mlDrag && !state.calAnim) mlineCover($("cal").querySelector(".mline"), 0); });
}
if (document.fonts && document.fonts.ready) document.fonts.ready.then(refit);
if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener("loadingdone", refit);

// ---------- 세방고딕 2.0 적용 확인 ----------
//  · 글꼴 파일(SebangGothic2-Regular.woff2 / Bold.woff2)을 못 받으면 한 번 알려 줌 (조용히 다른 글꼴로 바뀌어 모르고 지나치지 않게)
//  · 개발자 도구 콘솔에도 결과를 남김
function checkTitleFont() {
  if (!document.fonts || !document.fonts.load) return;
  Promise.all(["400 16px SebangGothic", "700 16px SebangGothic"].map(function (f) {
    return document.fonts.load(f, "가A1").then(function (l) { return l.length > 0 && document.fonts.check(f, "가A1"); }, function () { return false; });
  })).then(function (ok) {
    console.log("[TIMELINE] 세방고딕 2.0 — Regular: " + (ok[0] ? "적용됨" : "없음") + " · Bold: " + (ok[1] ? "적용됨" : "없음"));
    if (!ok[0] || !ok[1]) toast("세방고딕 2.0 글꼴 파일을 찾지 못했어요 (" + (!ok[0] ? "Regular" : "") + (!ok[0] && !ok[1] ? " · " : "") + (!ok[1] ? "Bold" : "") + ")");
    refit();
  });
}
window.addEventListener("resize", refit);   // (v83) 한 프레임에 한 번만 다시 잼 (테두리 빛 · 날짜 칩)

// ---------- 이미지 ----------
function safeUrl(u) { return /^https?:\/\//i.test(u || ""); }
// 링크 버튼: 셀 글자(이모지)와 상관없이 항상 같은 체인 기호 (셀에는 주소만 넣으면 됨)
var LINK_ICO = '<svg class="lico" viewBox="0 0 24 24" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3.2-3.2a4.5 4.5 0 0 0-6.4-6.4L12 5.6"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3.2 3.2a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>';
function linkBtn(url) {
  return safeUrl(url) ? '<a class="lnk lbtn" href="' + esc(url) + '" target="_blank" rel="noopener" aria-label="링크 열기">' + LINK_ICO + "</a>" : "";
}
// 사진 칸
//  · 받는 중: 빈 칸 대신 은은하게 반짝이는 자리 (wait)
//  · 막 받은 사진: 부드럽게 나타남 (fresh) — 탁 하고 바뀌지 않게
//  · 못 받음: 글자 대신 사진 아이콘 자리 · 잠시 뒤 저절로 다시 받아 봄 (일시적인 서버 · 통신 오류로 사진이 사라진 채 남지 않게)
var imgFresh = {}, imgTries = {};
var ICON_NOIMG = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.6"/><path d="M20.5 16l-4.6-4.6L8 19"/></svg>';
function imgTag(url) {
  if (!safeUrl(url)) return '<div class="thumb"></div>';
  if (imgCache[url]) return '<img class="thumb' + (imgFresh[url] ? " fresh" : "") + '" src="' + esc(imgCache[url]) + '" alt="">';
  if (imgFailed[url]) return '<div class="thumb fail" title="' + esc(imgFailed[url]) + '">' + ICON_NOIMG + "</div>";
  wantImg(url);
  return '<div class="thumb wait"></div>';
}
function imgRetry(u) {
  var n = imgTries[u] = (imgTries[u] || 0) + 1;
  if (n > 4) return;                                            // 4번까지 (15 · 30 · 45 · 60초 뒤)
  setTimeout(function () { delete imgFailed[u]; delete imgAsked[u]; if (state.kv && state.kv.url === u) { wantImg(u); kvWait(u); } if (!state.edit && !state.memo) renderPage(); }, n * 15000);
}
function wantImg(url) {
  if (imgAsked[url]) return;
  imgAsked[url] = true;
  imgQueue.push(url);
  clearTimeout(wantImg._t);
  wantImg._t = setTimeout(flushImgs, 0);
}
function flushImgs() {
  var list = imgQueue.splice(0);
  if (!list.length) return;
  google.script.run
    .withSuccessHandler(function (map) {
      var data = (map && map.data) || {}, err = (map && map.err) || {};
      list.forEach(function (u) {
        if (data[u]) { imgCache[u] = data[u]; imgFresh[u] = 1; setTimeout(function () { delete imgFresh[u]; }, 1500); }
        else { imgFailed[u] = err[u] || "사진 없음"; imgRetry(u); }
      });
      saveImgs();
      list.forEach(kvArrive);
      if (!state.edit && !state.memo) renderPage();
    })
    .withFailureHandler(function (err) {
      list.forEach(function (u) { imgFailed[u] = "서버 오류: " + errMsg(err); imgRetry(u); kvArrive(u); });
      if (!state.edit && !state.memo) renderPage();
    })
    .getImages(list);
}
function saveImgs() {
  var keep = {};
  if (state.all) state.all.events.forEach(function (e) { if (imgCache[e.img]) keep[e.img] = imgCache[e.img]; });
  imgCache = keep;
  try { localStorage.setItem(IMG_KEY, JSON.stringify(keep)); }
  catch (e) { shrinkImgs(keep); }                            // 저장 공간이 모자라면 큰 사진만 줄여서 다시 저장
}
// 큰 사진(300KB 넘음)을 긴 변 1000px 로 줄여서 저장 — 화면에 보이는 크기(약 750px)보다 커서 선명함은 그대로
//  · 줄인 결과가 더 크면 원본 유지 · 픽셀 그림도 뭉개지지 않게 정수 배율로만 줄임
function shrinkImgs(keep) {
  var urls = Object.keys(keep).filter(function (u) { return keep[u].length > 300000; }), left = urls.length;
  function done() {
    if (--left > 0) return;
    try { localStorage.setItem(IMG_KEY, JSON.stringify(keep)); } catch (e) {}
  }
  if (!left) return;
  urls.forEach(function (u) {
    var im = new Image();
    im.onload = function () {
      try {
        var big = Math.max(im.naturalWidth, im.naturalHeight), k = Math.ceil(big / 1000);
        if (k > 1) {
          var c = document.createElement("canvas");
          c.width = Math.round(im.naturalWidth / k); c.height = Math.round(im.naturalHeight / k);
          var g = c.getContext("2d");
          g.imageSmoothingEnabled = !/png|gif/i.test(keep[u].slice(5, 20));   // PNG · GIF(대개 그림 · 픽셀 그림)는 픽셀 그대로
          g.drawImage(im, 0, 0, c.width, c.height);
          var d = c.toDataURL(/jpe?g/i.test(keep[u].slice(5, 20)) ? "image/jpeg" : "image/webp", .88);
          if (d.length < keep[u].length) { keep[u] = d; if (imgCache[u]) imgCache[u] = d; }
        }
      } catch (e) {}
      done();
    };
    im.onerror = done;
    im.src = keep[u];
  });
}
document.addEventListener("error", function (e) {
  var t = e.target;
  if (t && t.tagName === "IMG" && t.classList.contains("thumb")) {
    var d = document.createElement("div");
    d.className = "thumb";
    t.replaceWith(d);
  }
}, true);

// ---------- TIMELINE 화면 ----------
// 시트 D-DAY 수식의 "D-DAY"(당일)는 화면에서 "NOW" 로 보여 줌 (시트는 그대로)
function ddayText(t) { return String(t).toUpperCase() === "D-DAY" ? "NOW" : t; }
function ddayClass(t) {
  var s = String(t).toUpperCase();
  if (s === "D-DAY" || s === "NOW ON") return "now";
  if (s === "PAST" || s === "DEL") return "del";
  var n = parseInt(s.replace(/[^0-9]/g, ""), 10);
  return (!isNaN(n) && n <= 7) ? "soon" : "";
}

// KEY EVENTS 날짜 표기: "2027. 02. 01 / MON"
function keyDate(e) {
  if (e.time === null || e.time === undefined) return e.dateText;
  var p = dateParts(e.time);
  return p.y + ". " + p.m + ". " + p.d + " / " + DAYS_EN[p.dow];
}

// ---------- 획으로 그린 글씨 (TIMELINE 위 날짜) ----------
// 글자 하나 = 획 여러 개 (가로 w, 세로 100 칸 기준 중심선). 획 순서 = 그어지는 순서
// 같은 칸 숫자용 "1": 왼쪽으로 길게 휘어 내려오는 깃발 → 넓은 칸에서도 비어 보이지 않음 (시계 숫자처럼)
var HD_ONE_TAB = [60, ["M4 37L13 37C26 37 34 29 34 14", "M34 14L34 86"]];
var HD_GLYPHS = {
  "0": [60, ["M30 14C16 14 10 30 10 50C10 70 16 86 30 86", "M30 86C44 86 50 70 50 50C50 30 44 14 30 14"]],
  "1": [44, ["M10 26L26 14", "M26 14L26 86"]],
  "-": [42, ["M10 52L32 52"]],                                   // 달력 제목 "2026. 11 - 12" 의 가운데 줄
  "2": [60, ["M12 32C12 20 20 14 30 14C40 14 48 20 48 31C48 44 36 54 12 86", "M12 86L49 86"]],
  "3": [60, ["M12 14L46 14", "M46 14L25 42", "M25 42C42 41 49 52 49 63C49 77 40 86 29 86C21 86 15 82 11 76"]],
  "4": [60, ["M37 14L10 62", "M10 62L50 62", "M38 38L38 86"]],
  "5": [60, ["M46 14L18 14", "M18 14L15 46", "M15 46C20 41 26 39 31 39C42 39 49 49 49 62C49 76 40 86 29 86C21 86 15 82 11 76"]],
  "6": [60, ["M43 15C27 14 12 28 12 56", "M12 56C12 74 20 86 31 86C42 86 49 77 49 64C49 51 41 42 31 42C21 42 13 49 12 56"]],
  "7": [60, ["M11 14L49 14", "M49 14L24 86"]],
  "8": [60, ["M30 47C19 47 13 39 13 30C13 21 20 14 30 14C40 14 47 21 47 30C47 39 41 47 30 47", "M30 47C18 47 11 56 11 66C11 78 19 86 30 86C41 86 49 78 49 66C49 56 42 47 30 47"]],
  "9": [60, ["M48 36C48 49 40 58 29 58C18 58 11 49 11 36C11 23 19 14 29 14C40 14 48 23 48 36", "M48 36C48 64 38 84 17 85"]],
  "A": [60, ["M10 86L30 14", "M30 14L50 86", "M18 62L42 62"]],
  "D": [60, ["M14 14L14 86", "M14 14L25 14C40 14 48 29 48 50C48 71 40 86 25 86L14 86"]],
  "E": [56, ["M44 14L14 14", "M14 14L14 86", "M14 86L44 86", "M14 50L38 50"]],
  "F": [54, ["M44 14L14 14", "M14 14L14 86", "M14 50L38 50"]],
  "H": [60, ["M14 14L14 86", "M46 14L46 86", "M14 50L46 50"]],
  "I": [30, ["M15 14L15 86"]],
  "M": [72, ["M12 86L12 14", "M12 14L36 62", "M36 62L60 14", "M60 14L60 86"]],
  "N": [60, ["M14 86L14 14", "M14 14L46 86", "M46 86L46 14"]],
  "O": [66, ["M33 14C18 14 10 30 10 50C10 70 18 86 33 86", "M33 86C48 86 56 70 56 50C56 30 48 14 33 14"]],
  "R": [60, ["M14 86L14 14", "M14 14L30 14C42 14 48 22 48 32C48 42 42 50 30 50L14 50", "M30 50L48 86"]],
  "S": [58, ["M46 23C42 17 36 14 29 14C19 14 13 20 13 29C13 39 21 44 29 48", "M29 48C39 52 46 57 46 67C46 79 38 86 28 86C20 86 14 83 10 76"]],
  "T": [58, ["M9 14L49 14", "M29 14L29 86"]],
  "U": [60, ["M14 14L14 60C14 76 21 86 30 86", "M30 86C39 86 46 76 46 60L46 14"]],
  "W": [78, ["M9 14L22 86", "M22 86L39 30", "M39 30L56 86", "M56 86L69 14"]],
  ".": [24, ["M10.6 84A1.4 1.4 0 1 1 13.4 84A1.4 1.4 0 1 1 10.6 84"]], "·": [28, "mid"], " ": [16, null]
};
var HD_SW = 18, HD_GAP = 6;                 // 획 두께 · 글자 사이 (100칸 기준)
var HD_WIDE = 1.22;                         // 영문 가로 비율
// 영문 글자 사이: 글자 옆모양에 따라 다르게 (세로획끼리 마주 보면 붙어 보이므로 넓게, 열린 쪽은 좁게)
//  · 글자마다 [왼쪽, 오른쪽] 모양: s = 세로획 / r = 둥근 쪽 / o = 열린 쪽 (T · A · W 처럼 비어 있음)
//  · 두 글자 사이 = HD_GAP + HD_LBASE + 앞 글자 오른쪽 + 뒤 글자 왼쪽
var HD_LBASE = -2, HD_SIDE = { s: 4, r: 2, o: 0 }, HD_DSIDE = 3;
var HD_SIDES = { A: "oo", D: "sr", E: "so", F: "so", H: "ss", I: "ss", M: "ss", N: "ss", O: "rr", R: "ss", S: "rr", T: "oo", U: "ss", W: "oo" };
// 획들의 가로 범위 [가장 왼쪽 x, 가장 오른쪽 x] (곡선은 조절점까지 포함 — 이 글씨들에선 충분히 정확)
function hdInkX(strokes) {
  if (strokes === HD_GLYPHS["."][1]) return [10.6, 13.4];           // 점: 호(A) 명령은 숫자 순서가 x, y 가 아니라서 직접 적음
  var mn = 1e9, mx = -1e9;
  strokes.forEach(function (d) {
    var k = 0;
    d.replace(/-?\d+(\.\d+)?/g, function (v) { if (k++ % 2 === 0) { mn = Math.min(mn, +v); mx = Math.max(mx, +v); } return v; });
  });
  return [mn, mx];
}
// 색: [위쪽, 아래쪽, 가운데 점(·)] — 보통 날 = 흰색 → 연분홍 · 빨간 날 = 다홍 · 특별한 날(lv) = 금색 → 연보라
var HD_COL = { mag: ["#ffbad5", "#ffffff", "#ff6fa8"], red: ["#ffd0d6", "#ff7a8c", "#ff6fa8"], lv: ["#fbe3ff", "#d3a8ff", "#ff6fa8"] };
var ML_PAST = "#9a5f8f";                    // 달 줄: 지난 달 역 색
var hdSeq = 0;                              // 그라데이션 · 그림자 이름이 화면 안에서 겹치지 않게
// 글자열 → 획으로 그린 SVG
//  o.h: 화면 높이(px) / o.red: 일요일·빨간 날 색 / o.draw: 획이 그어지는 효과 / o.t: 이미 지난 시간(다시 그려져도 이어지게)
//  o.d0: 이 줄이 그어지기 시작하는 때(ms) → 돌려주는 d = 이 줄이 끝나는 때 (다음 줄이 이어서 그어지게)
var hdLenCache = {}, hdLenSvg = null;
function hdLen(d) {
  if (hdLenCache[d] != null) return hdLenCache[d];
  if (!hdLenSvg) {
    hdLenSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    hdLenSvg.setAttribute("style", "position:absolute;width:0;height:0;overflow:hidden");
    hdLenSvg.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path"));
    document.body.appendChild(hdLenSvg);
  }
  var p = hdLenSvg.firstChild;
  p.setAttribute("d", d);
  var L = 1;
  try { L = p.getTotalLength() || 1; } catch (e) { }
  return (hdLenCache[d] = L);
}

function heroDateSvg(txt, o) {
  var col = HD_COL[o.lv ? "lv" : o.red ? "red" : "mag"], sid = "hd" + (hdSeq++);
  var x = 1, h = "", n = 0, delay = o.d0 || 0, first = true, sp = o.speed || 1, seqK = 0, xs = [], SW = o.sw || HD_SW;
  txt.split("").forEach(function (ch, ci) {
    var h0 = h; h = ""; xs[ci] = x;                        // o.groups: 글자마다 <g> 로 묶어서 따로 움직일 수 있게
    var an = !o.anim || o.anim[ci] !== false;              // 이 글자를 그을지
    if ((o.starts && o.starts[ci]) || (o.together && an) || o.uniform) delay = o.d0 || 0;
    if (o.seq && an && HD_GLYPHS[ch] && HD_GLYPHS[ch][1]) { delay = (o.d0 || 0) + seqK * o.seq; seqK++; }   // 차례로: 그어지는 글자 순서만큼 늦게 (띄어쓰기는 건너뜀)
    var uL = 0, uAt = 0;                                   // uniform: 이 글자 획 길이 합 · 지금까지 길이 (획을 읽은 뒤 계산)
    var g = (o.tab !== false && ch === "1" && HD_ONE_TAB) || HD_GLYPHS[ch] || HD_GLYPHS[" "], w = g[0], strokes = g[1];
    // 영문은 가로로 조금 넓게 (좌우가 눌려 보이지 않게) — 좌표만 늘리므로 획 두께는 숫자와 같음
    var wide = /[A-Z]/.test(ch) ? HD_WIDE : 1;
    if (wide !== 1 && strokes) {
      w = Math.round(w * wide);
      strokes = strokes.map(function (d) {
        var k = 0;
        return d.replace(/-?\d+(\.\d+)?/g, function (v) { return (k++ % 2 === 0) ? +(v * wide).toFixed(1) : v; });   // x, y 번갈아 → x 만 늘림
      });
    }
    // gx: 이 글자를 그리는 시작점
    //  · 줄의 첫 글자는 왼쪽 여백을 빼서, 크기가 다른 두 줄도 획이 시작되는 왼쪽 끝이 나란히 맞게
    //  · 영문은 실제 획이 차지하는 폭만큼만 자리를 잡아서 글자 사이가 벌어지지 않게
    var gx = x;
    if (strokes && typeof strokes !== "string") {
      var b = hdInkX(strokes), lead = b[0] - SW / 2;      // lead: 글자 칸 왼쪽 끝 ~ 획 왼쪽 끝 사이 여백
      if (wide !== 1) {                                       // 영문: 획 폭 + 옆모양에 맞춘 간격
        var sd = HD_SIDES[ch] || "rr", sl = first ? 0 : HD_SIDE[sd[0]], sr = HD_SIDE[sd[1]];
        gx = x + sl - lead; w = sl + (b[1] - b[0]) + SW + sr + HD_LBASE;
      }
      else if (o.tab !== false && /\d/.test(ch)) {          // 숫자 칸 같은 폭(기본): 모든 숫자가 획 폭 40 칸 가운데 → 어떤 날짜든 폭 · 자간이 같음 (o.tab:false 면 예전처럼 숫자마다 폭)
        var dsl2 = first ? 0 : HD_DSIDE, ink = b[1] - b[0];
        gx = x + dsl2 - lead + (40 - ink) / 2; w = dsl2 + 40 + SW + HD_DSIDE;
      }
      else {                                                  // 숫자 · 점: 실제 획 폭 + 양옆 같은 여백 → 어떤 숫자끼리든 간격이 같음 (1 도 똑같이)
        var dsl = first ? 0 : HD_DSIDE;
        gx = x + dsl - lead; w = dsl + (b[1] - b[0]) + SW + HD_DSIDE;
      }
    }
    first = false;
    if (strokes === "mid") {
      var cy = 52, c = col[2];
      h += '<path class="' + (an ? "dp" : "") + '" d="M' + (x + w / 2) + " " + cy + 'h0" stroke="' + c + '" stroke-width="' + SW + '" style="--dl:' + delay + 'ms'  + '"/>';
      if (an) delay += 70;
    } else if (strokes) {
      if (o.uniform) strokes.forEach(function (d) { uL += hdLen(d); });
      strokes.forEach(function (d) {
        var pts = d.match(/-?\d+(\.\d+)?/g).map(Number), sx = pts[0], sy = pts[1], ex = pts[pts.length - 2], ey = pts[pts.length - 1];
        var closed = Math.abs(sx - ex) < .5 && Math.abs(sy - ey) < .5;   // 시작 = 끝 (닫힌 획: 8 · 9 의 동그라미, 점)
        var ink = closed && hdLen(d) < 20;                           // 점만 (아주 짧은 닫힌 획) — 큰 동그라미는 다른 획처럼 그어짐
        // 획마다: 붓을 댄 끝(시작점) 둘레만 살짝 물들고 나머지는 본색 + 겹치는 곳 그림자 (동그라미 · 굽은 획도 같은 모양)
        var id = sid + "g" + (n++);
        h += '<radialGradient id="' + id + '" gradientUnits="userSpaceOnUse" cx="' + sx + '" cy="' + sy + '" r="' + (closed ? 23 : 31) + '">' +
          '<stop offset=".2" stop-color="' + col[0] + '"/><stop offset="1" stop-color="' + col[1] + '"/></radialGradient>' +
          '<path class="' + (an ? (ink ? "di" : "dt") : "") + '" pathLength="1" d="' + d + '" transform="translate(' + gx + ' 0)" stroke="url(#' + id + ')" stroke-width="' + SW + '"' +
          ' filter="url(#' + sid + 's)" style="' + (o.uniform
            ? "--dl:" + Math.round(delay + o.uniform * uAt / uL) + "ms;--dd:" + Math.round(o.uniform * hdLen(d) / uL) + "ms"
            : "--dl:" + Math.round(delay) + "ms;--dd:" + Math.round(190 / sp) + "ms") + '"/>';
        if (o.uniform) uAt += hdLen(d);
        if (an && !o.uniform) delay += 95 / sp;   // 다음 획은 앞 획이 반쯤 그어졌을 때 시작 (uniform 은 길이로 나눔)
      });
      if (an && !o.uniform) delay -= 30 / sp;
    } else delay += 20;
    x += w + HD_GAP;
    h = h0 + (o.groups ? '<g class="hc"' + (o.groups[ci] ? ' style="' + o.groups[ci] + '"' : "") + ">" + h + "</g>" : h);
  });
  var W = x + 6, H = o.h;
  var svg = '<svg class="hero-date' + (o.draw ? " draw" : "") + '" viewBox="0 0 ' + W + ' 100" height="' + H + '" width="' + (W * H / 100).toFixed(1) + '"' +
    (o.draw && !o.noT ? ' style="--t:' + (-o.t) + 'ms"' : "") + ' aria-label="' + esc(txt) + '" role="img">' +
    '<defs><filter id="' + sid + 's" filterUnits="userSpaceOnUse" x="-40" y="-40" width="200" height="180"><feDropShadow dx="-2.5" dy="2" stdDeviation="2.6" flood-color="#2b0a26" flood-opacity=".5"/></filter></defs>' +
    h + "</svg>";
  return { svg: svg, d: delay, xs: xs };
}
// 획 글씨가 그어지는 중인지: 화면을 바꿨을 때 · 앱을 열 때 한 번 (도중에 다시 그려져도 이어서)
// 글자 하나를 쓰는 시간 · 다음 글자가 시작되는 간격 (손으로 차례로 쓰듯, 두 줄은 동시에 시작)
var HD_CHAR_MS = 340, HD_STEP_MS = 170;
function heroAnim() {
  if (state.heroDraw) { state.heroDraw = false; state.heroT0 = Date.now() + (heroAnim.wait || 0); heroAnim.wait = 0; }
  var since = Date.now() - (state.heroT0 || 0);
  return { draw: since < 3500, t: since };
}
// 날짜 화면 위 글씨 중 어떤 글자를 그을지 (화면을 열 때 한 번만 정함)
//  · 달력 · 탭으로 열기: 연도는 그대로 두고 "11. 19" 만 차례로 씀
//  · 날짜에서 날짜로 넘기기(화살표 · 달력): 앞 날짜와 비교해서 바뀐 글자만 다시 씀 (자리 수가 달라지면 그 줄 전체)
function dayHeroMask(y1, y2, red) {
  if (state.hdMaskT0 !== state.heroT0) {
    var prev = state.hdLast, step = state.heroStep && prev;
    var diff = function (a, b) { return b.split("").map(function (c, i) { return a.length !== b.length || a[i] !== c; }); };
    state.hdMask = {
      y1: step ? diff(prev.y1, y1) : y1.split("").map(function () { return false; }),
      y2: step ? diff(prev.y2, y2) : null                 // 색이 바뀌어도(일요일 · 특별한 날) 바뀐 숫자만 다시 씀 — 색은 바로 바뀜
    };
    state.hdMaskT0 = state.heroT0;
  }
  state.hdLast = { y1: y1, y2: y2, red: red };
  return state.hdMask;
}

function renderTimeline(all) {
  var today = todayMs(), tk = todayKey(), nm = nowMin(), nowMs = Date.now();
  var tp = dateParts(today);
  // 위: 2026. 11. 19 (작게) / 아래: 요일 (크게) — 획으로 그린 글씨, 열 때 위 줄부터 차례로 그어짐
  var an = heroAnim(), red = isRed(tk);
  var t1 = tp.y + ". " + tp.m + ". " + tp.d;
  var keep = t1.split("").map(function (c, i) { return i >= 3; });   // "202" 는 처음부터 써져 있음
  var l1 = heroDateSvg(t1, { h: 18, red: red, draw: an.draw, t: an.t, d0: 0, anim: keep, uniform: HD_CHAR_MS, seq: HD_STEP_MS });
  var l2 = heroDateSvg(DAYS_EN[tp.dow], { h: 37, red: red, draw: an.draw, t: an.t, d0: 0, uniform: HD_CHAR_MS, seq: HD_STEP_MS });   // 두 줄이 동시에 그어지기 시작
  var h = '<div class="hero hero-stroke">' + l1.svg + '<div class="hero-big">' + l2.svg + "</div></div>";

  h += '<div class="sec">SCHEDULE</div>';
  var tmrK = addDays(tk, 1);   // 다음 날 카드: 옅은 핑크 바탕 · 선
  var tks = timelineKeys();
  // 오늘 남은 일정(진행 중 · 앞으로)이 없으면 → 다음 날 첫 일정이 NEXT
  var todayAhead = segsFor(tk).some(function (g) { return g.le > nm; });
  tks.forEach(function (k) {
    var ms = keyMs(k), p = dateParts(ms), isToday = k === tk;
    var majors = all.events.filter(function (e) { return e.view && e.time === ms; });
    var details = segsFor(k);   // 전날에서 넘어온 일정도 그날 카드에 이어서 표시

    // 핵심 일정 사진이 있는 날: 이름(왼쪽 위) · 링크(오른쪽 위) · 날짜(왼쪽 아래) · D-DAY(오른쪽 아래)를 모두 사진 안에 (따로 날짜 줄을 두지 않음 → 위아래 여백 절약)
    //  · 사진이 여러 장이면 첫 사진을 쓰고, 그날 핵심 일정 이름은 모두 사진 안에 적음
    var pic = majors.filter(function (m) { return safeUrl(m.img); })[0];
    var red = isRed(k);

    h += '<div class="daycard' + (isToday ? " today" : "") + (k === tmrK ? " tmr" : "") + (pic ? " haspic" : "") + '" data-open="' + k + '">';
    var dch = '<div class="dch"><span class="dd8' + (red ? " sun" : "") + '">' + p.y + ". " + p.m + ". " + p.d + "</span>" +
      '<span class="wpill ' + dowCls(k) + '">' + DAYS_EN[p.dow] + "</span></div>";
    h += pic ? '<div class="khead">' + dch + kbandHtml(pic) + "</div>" : dch;
    h += keyLinesHtml(majors, pic);

    h += '<div class="dets">';
    if (!details.length) h += '<div class="none">NO PLANS</div>';
    var nextGiven = false;   // 카드마다 앞으로 할 일정 중 첫 번째만 링 모양
    // 오늘 카드에 지금 진행 중인 일정이 있는지 (없으면 다음 일정에 물결 애니메이션)
    var anyLive = isToday && details.some(function (g) { return !segTbd(g) && nm >= g.ls && nm < g.le; });
    details.forEach(function (g) {
      var k2 = g.ev.kind;
      var done = isToday && g.le <= nm;
      var on = isToday && !done && nm >= g.ls && nm < g.le;      // 지금이 이 일정 시간 안
      var live = on && !segTbd(g);                              // 지금 진행 중인 일정: 점 주위에 링 · 미정은 시간이 되어도 TBD 그대로
      var isNext = !done && !on && !nextGiven;
      var soon = isNext && isToday && !anyLive;                 // 진행 중이 없을 때 다음 일정: 점에 물결
      var step = done ? " done" : live ? " live" : isNext ? " next" + (soon ? " soon" : "") + (k === tmrK && !todayAhead ? " nxt" : "") : " later";
      if (!done && !on) nextGiven = true;
      // 오늘 카드의 진행 중 · 다음 일정: 시간과 이름 글자에 색이 흐름 (다시 그려도 이어지게 지금 시각에 맞춘 시작점)
      var fl = isToday && (live || isNext);
      var flow = fl ? ' style="--d:' + (-(nowMs % (live ? LIVE_FLOW_MS : NEXT_FLOW_MS))) + 'ms"' : "";
      var mk = k2 === "norm" ? (g.ev.mark || "") : "";
      var fc = fl && mk !== "tbd" ? " flowt" : "";          // 미정은 글자 애니메이션 없음
      // 날짜를 넘어가는 일정: 글자 표시 대신 왼쪽 선이 카드 위(전날에서) · 아래(다음 날로)까지 흐려지며 이어짐
      var carry = k2 === "norm" && g.carry, cont = k2 === "norm" && g.cont;
      h += '<div class="det k-' + k2 + (mk ? " m-" + mk : "") + step + (carry ? " carry" : "") + (cont ? " cont" : "") + (g.ev.saving ? " saving" : "") + '"' + flow + '>' +
        (carry ? '<i class="tl-in"></i>' : "") + (mk === "imp" ? '<i class="impfx"></i>' : "") +
        (mk === "imp" && !done ? '<i class="impsh"></i>' : "") +   // 중요 일정: 빛이 "샤샥" (큰 빛 + 바로 뒤 작은 빛) · (v89) 움직임은 아래 impShine 이 1 · 2 · 3초 중 아무 간격으로 줌
        (mk === "imp" && live ? '<i class="srip"></i><i class="srip b"></i>' : "") + '<div class="dt"><span class="dtt' + fc + '">' +
        // 전날에서 넘어옴: "- 01:30" / 다음 날로 넘어감: "23:30 -" / 하루를 통째로 지나감: "ALL DAY"
        (k2 !== "norm" ? (k2 === "in" ? fmtHM(g.s) + " -" : "- " + fmtHM(g.s))
          : carry && cont ? "ALL DAY" : carry ? "- " + fmtHM(g.e) : cont ? fmtHM(g.s) + " -" : fmtHM(g.s) + " - " + fmtHM(g.e)) + "</span>" +
        '</div><div class="dn"><span class="' + fc.trim() + '">' + esc(g.ev.name) + "</span></div></div>";
    });
    h += "</div>";
    // 메모: 카드 맨 아래 — 일정 줄과 같은 줄맞춤에 점 대신 작은 메모지 · 점선 구분선 / 날짜 화면에서 꾹 눌러 회색으로 한 메모는 끝난 일정처럼
    var dm = all.memos.filter(function (m) { return m.date === k && String(m.text || "").trim() !== ""; })
      .sort(function (a, b) { return a.slot - b.slot; });            // 순서는 날짜 화면 메모지 자리(1 · 2 · 3) 그대로 — 회색이어도 자리 안 바뀜
    if (dm.length) {
      h += '<div class="dmemos">' + dm.map(function (m) {
        // 메모 아이콘 기울기: 날짜 화면의 그 메모지(같은 칸)와 같은 방향 · 작은 아이콘이라 5배로 키워 눈에 띄게 (최대 ±11°)
        return '<div class="dmemo' + (m.done ? " done" : "") + '"><i class="dm-ic" style="--rot:' + (memoRot(k, m.slot) * 5).toFixed(1) + 'deg"></i><span class="dm-t">' + esc(String(m.text).trim()) + "</span></div>";
      }).join("") + "</div>";
    }
    h += "</div>";
  });

  // KEY EVENTS: SCHEDULE(오늘부터 20일) 카드에 이미 나온 핵심 일정은 빼고,
  //  그 뒤 날짜 · VIEW 체크를 끈 것 · 날짜를 아직 안 적은 것만 표시 (지난 날짜는 숨김)
  var schedEnd = keyMs(tks[tks.length - 1]);
  var keyList = all.events.filter(function (e) {
    if (e.time === null || e.time === undefined) return true;
    if (e.time < today) return false;
    return !(e.view && e.time <= schedEnd);
  });
  // 더 보여 줄 핵심 일정이 없으면 제목 한 줄만: NO MORE KEY EVENTS
  h += '<div class="sec ksec">' + (keyList.length ? "MORE KEY EVENTS" : "NO MORE KEY EVENTS") + "</div>";
  keyList.forEach(function (e) {
    // 날짜가 있는 핵심 일정: 누르면 그 날짜 화면으로 (링크 버튼은 링크만 열림)
    var eo = e.time !== null && e.time !== undefined ? ' data-open="' + keyOf(new Date(e.time)) + '"' : "";
    h += '<div class="evrow' + (e.view ? "" : " off") + (eo ? " go" : "") + '"' + eo + '><span class="evph">' + imgTag(e.img) + "</span>" +
      '<div class="evinfo"><div class="evdate">' + esc(keyDate(e)) + '</div><div class="evtitle">' + esc(e.title) + "</div></div>" +
      '<div class="evside"><span class="dday bng ' + ddayClass(e.dday) + '">' + esc(ddayText(e.dday)) + "</span>" +
      linkBtn(e.link) +
      "</div></div>";
  });

  setMain(h);
}

// ---------- TIMELINE 핵심 일정 ----------
// 사진 띠: 사진은 원래 비율 그대로 왼쪽(--kx)에 · 오른쪽 빈 곳은 같은 사진을 흐리게 번진 색 (사진이 아직 없으면 자리만)
// 요일 알약 색: 오늘 > 연두보라 날 > 일요일 · 빨간 날 > 내일 > 기본(검정 계열) — TIMELINE · 날짜 화면 같은 규칙
function dowCls(k) {
  var tk = todayKey();
  return k === tk ? "w-today" : isLv(k) ? "w-lv" : isRed(k) ? "w-red" : k === addDays(tk, 1) ? "w-tmr" : "";
}
// 사진 띠: 16:9 사진 · 사진 아래쪽에 검은 그라데이션을 깔고 그 위에 ★ 이름 · D-DAY (링크는 사진 오른쪽 위)
//  · 왕관: 사진 바깥 왼쪽 (기본 일정의 점 · 별과 같은 세로줄) · 사진은 일정 글자와 같은 자리에서 시작
//  · D-DAY: 사진 바깥 오른쪽 아래 (다른 핵심 일정 줄의 D-DAY 와 같은 자리)
//  · 사진 둘레: 사진에서 뽑은 색으로 얇은 획 (tintKeys)
//  · 이름 줄은 사진 없는 핵심 일정 줄(.kln)과 같은 모양 · 같은 자리: 왕관(점 세로줄) · 이름(일정 글자 세로줄) · 가는 선 · D-DAY(오른쪽 끝)
//    → 사진 아래쪽 검은 그라데이션 위에 겹쳐 놓음 (이름은 흰 글자 · 선은 사진 밖까지 이어져 D-DAY 에 닿음)
function kbandHtml(pic) {
  return '<div class="kband"><div class="kph">' + imgTag(pic.img) + '<i class="kshade"></i>' +
    (safeUrl(pic.link) ? '<span class="klink">' + linkBtn(pic.link) + "</span>" : "") + "</div>" +
    (pic.dday ? '<span class="kln-dd kb-dd bng">' + esc(ddayText(pic.dday)) + "</span>" : "") +
    '<div class="kln kcap"><i class="kln-ic"></i><span class="kln-t">' + esc(pic.title) + '</span><i class="kc-rule"></i></div></div>';
}
// TIMELINE: 왕관 → 아래 일정 첫 점까지 세로선 길이를 카드마다 재서 맞춤 (--kj: 이름 줄 아래 · --kjp: 사진 이름 줄 아래)
function joinKeys() {
  $("main").querySelectorAll(".daycard").forEach(function (c) {
    var d = c.querySelector(".dets .det");
    if (!d) return;
    var dot = d.getBoundingClientRect().top + 9;                      // 첫 일정 점 가운데
    var kl = c.querySelector(".klines .kln:last-child"), kc = c.querySelector(".kcap");
    if (kl) c.style.setProperty("--kj", Math.max(0, Math.round(dot - kl.getBoundingClientRect().bottom)) + "px");
    if (kc) c.style.setProperty("--kjp", Math.max(0, Math.round(dot - kc.getBoundingClientRect().bottom)) + "px");
  });
}
if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (state.view === "TIMELINE") joinKeys(); });   // 글꼴이 늦게 오면 높이가 바뀌므로 한 번 더
// TIMELINE 사진 둘레 획: 사진의 포인트 색(없으면 배경색)으로
function tintKeys() {
  // (v89) MORE KEY EVENTS 사진(.evrow)도 같은 색을 받아 둠 → 사진 안쪽 획으로 씀
  $("main").querySelectorAll(".kph img.thumb, .evrow img.thumb").forEach(function (img) {
    var apply = function () {
      var pk = photoKey(img), bg = pk ? null : photoBg(img);   // 배경색은 핵심 색이 없을 때만 계산
      var c = pk ? "hsl(" + pk.h + " " + Math.round(Math.min(90, Math.max(55, pk.s * 100))) + "% 58%)" : bg && bg.css;   // 사진 둘레 획: 핵심 색을 또렷하게
      if (c) (img.closest(".kph, .evph") || img).style.setProperty("--kst", c);
    };
    if (img.complete && img.naturalWidth) apply(); else img.addEventListener("load", apply, { once: true });
  });
}
// 이름 줄: ★ 이름 ───── D-2 🔗 (사진이 있든 없든 같은 모양)
function keyLinesHtml(majors, pic) {
  majors = majors.filter(function (m) { return m !== pic; });      // 사진 속 일정은 사진 위에 이미 있음
  if (!majors.length) return "";
  return '<div class="klines">' + majors.map(function (m) {
    return '<div class="kln"><i class="kln-ic"></i><span class="kln-t">' + esc(m.title) + '</span><i class="kln-rule"></i>' +
      (m.dday ? '<span class="kln-dd bng">' + esc(ddayText(m.dday)) + "</span>" : "") + linkBtn(m.link) + "</div>";
  }).join("") + "</div>";
}

// ---------- 날짜 화면 ----------
var NOW_Y = null;                            // 시간표를 그리는 동안의 현재 시간 줄 위치 (오른쪽 끝 표시가 배지와 겹치지 않게)
function nowHit(g, list) { return !list && NOW_Y !== null && Math.abs(NOW_Y - g.top - SLOT / 2) < 23 ? " nowhit" : ""; }
function nowLineHtml(topCss) {
  var d = new Date(), h = d.getHours(), h12 = h % 12 === 0 ? 12 : h % 12;
  return '<div class="nowline" style="top:' + topCss + '"><span>' + h12 + ":" + pad(d.getMinutes()) + " " + (h < 12 ? "AM" : "PM") + "</span></div>";
}

// 그날의 핵심 일정 (TIMELINE 표에서 VIEW 체크된 것) — 없으면 아무것도 안 그림
function dayKeysHtml(key) {
  var ms = keyMs(key);
  var list = state.all.events.filter(function (e) { return e.view && e.time === ms; });
  return list.map(function (e) {
    // (v145) 사진이 있는 핵심 일정: 누르면 사진 크게 보기 (data-kv = 일정 번호)
    var kv = safeUrl(e.img) ? ' data-kv="' + state.all.events.indexOf(e) + '" role="button" tabindex="0" aria-label="' + esc(e.title) + ' 사진 크게 보기"' : "";
    return '<div class="daykey' + (kv ? " kvable" : "") + '"' + kv + ">" + imgTag(e.img) +
      '<div class="evinfo"><div class="evtitle">' + esc(e.title) + "</div></div>" +
      linkBtn(e.link) +
      "</div>";
  }).join("");
}

// 칩을 누르면 그 자리로 빠르게 스크롤 (처음 빠르고 끝에서 살짝 부드럽게, 거리에 따라 0.17 ~ 0.34초)
function quickScrollTo(y, done) {
  var y0 = window.scrollY, dy = y - y0;
  cancelAnimationFrame(quickScrollTo._r);
  if (Math.abs(dy) < 2) { if (done) done(); return; }
  var dur = Math.max(170, Math.min(345, Math.abs(dy) * .26)), t0 = null;
  (function step(t) {
    if (t0 === null) t0 = t;
    var p = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - p, 3);
    window.scrollTo(0, Math.round(y0 + dy * e));
    if (p < 1) quickScrollTo._r = requestAnimationFrame(step); else if (done) done();
  })(performance.now());
}
function fastScrollTop() { quickScrollTo(0); }
// 메모 칩 · +N → 메모지가 날짜 바로 아래에 보이는 자리로 스크롤하고, 누른 메모지를 살짝 톡 튀게
function scrollToMemo(slot) {
  var memo = document.querySelector('#main .memos .memo[data-memo="' + slot + '"]') || document.querySelector("#main .memos");
  if (!memo) { fastScrollTop(); return; }
  var box = memo.closest(".memos") || memo;
  var y = box.getBoundingClientRect().top + window.scrollY - heroGeo.stuck - 14;
  quickScrollTo(Math.max(0, y), function () {
    if (!slot) return;
    var el = document.querySelector('#main .memos .memo[data-memo="' + slot + '"]');
    if (el) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
  });
}

// 메모지 기울기: 날짜 + 칸 번호로 정해지는 -2.2° ~ 2.2° (날짜마다 다르게, 같은 날짜는 언제 봐도 같게)
function memoRot(key, slot) {
  var str = key + "#" + slot, h = 2166136261;
  for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }   // 글자가 하나만 달라도 값이 크게 달라지게 섞음
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13;
  var r = (((h >>> 0) % 45) - 22) / 10;
  return Math.abs(r) < .4 ? (r < 0 ? -.6 : .6) : r;          // 너무 반듯한 건 살짝 기울임
}
// 날짜 옆 작은 칩이 칸에 다 안 들어가면: 핵심 일정은 그대로, 메모는 들어가는 만큼만 → 나머지는 +N (누르면 맨 위로)
function fitMinis(hero, box) {
  box = box || hero.querySelector(".hero-minis");
  if (!box) return;
  var old = box.querySelector(".more");
  if (old) old.remove();
  var chips = [].slice.call(box.querySelectorAll(".mini"));
  chips.forEach(function (c) { c.style.display = ""; });
  var avail = box.clientWidth, GAP = 5, MORE_W = 32, used = 0, hidden = 0;
  chips.forEach(function (c, i) {
    var w = c.offsetWidth, add = (used ? GAP : 0) + w;
    if (!c.classList.contains("mm")) { used += add; return; }
    var restMemo = chips.slice(i + 1).some(function (x) { return x.classList.contains("mm"); });
    if (hidden || used + add + (restMemo ? GAP + MORE_W : 0) > avail) { c.style.display = "none"; hidden++; }
    else used += add;
  });
  if (hidden) box.insertAdjacentHTML("beforeend", '<button class="mini more">+' + hidden + "</button>");
}

// 날짜 옆 작은 칩: 핵심 일정 + 아직 안 끝낸 메모 (위에 고정되던 것과 같은 것들)
function miniHtml(key) {
  var ms = keyMs(key), h = "";
  state.all.events.filter(function (e) { return e.view && e.time === ms; }).forEach(function (e) {
    h += '<button class="mini mk"><i></i><span>' + esc(e.title) + "</span></button>";
  });
  state.all.memos.filter(function (m) { return m.date === key && !m.done && String(m.text || "").trim() !== ""; })
    .sort(function (a, b) { return a.slot - b.slot; }).forEach(function (m) {
      h += '<button class="mini mm" data-mslot="' + m.slot + '" style="--rot:' + (memoRot(key, m.slot) * .8).toFixed(2) + 'deg"><span>' + esc(String(m.text).trim().split("\n")[0]) + "</span></button>";
    });
  return h ? '<div class="hero-minis">' + h + "</div>" : "";
}

function memosHtml(key) {
  var list = state.all.memos.filter(function (m) { return m.date === key; });
  var h = '<div class="memos">';
  for (var s = 1; s <= MEMO_SLOTS; s++) {
    var m = list.filter(function (x) { return x.slot === s; })[0];
    var txt = m ? m.text : "";
    h += '<div class="memo' + (txt ? "" : " empty") + (txt && m.done ? " done" : "") + (m && m.saving ? " saving" : "") + (m && m.unsaved ? " unsaved" : "") + '" data-memo="' + s + '" style="--rot:' + memoRot(key, s) + 'deg"><i class="pin"></i>' +
      '<div class="mtext">' + (txt ? esc(txt) : "+") + "</div>" + (m && m.saving ? '<span class="msv"><i></i>저장 중</span>' : "") + (m && m.unsaved ? '<span class="msv usv">미저장</span>' : "") + "</div>";
  }
  return h + "</div>";
}

var ICON_NEXTDAY = '<svg class="nxd" viewBox="0 0 12 12" width="8" height="8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-label="다음 날"><path d="M2.2 9.5V6.6a3.1 3.1 0 0 1 3.1-3.1h4.2"/><path d="M7.6 1.4l2.1 2.1-2.1 2.1"/></svg>';
// 일정 카드 하나 (grid: 분 단위 위치 / list: 차례대로)
function segTbd(g) { return g.ev.kind === "norm" && g.ev.mark === "tbd"; }
// 미정 일정의 점선: 티켓 모양(깎인 모서리 + 시간 옆 위아래 홈)을 따라 모든 조각을 같은 길이로 그림 (실제 칸 크기로 잼)
var TKD_LEN = 4.6, TKD_GAP = 8;                                // 조각 길이 · 간격(가까운 값으로 맞춤)
function tbdDash() {
  document.querySelectorAll("#main .tkd, #edSrc .tkd").forEach(function (el) {
    var w = el.clientWidth, h = el.clientHeight, ev = el.parentNode, i = .8, c = 8.3, v = 5.3;
    if (!w || !h) return;
    var st = ev.classList.contains("narrow") ? 0 : (parseFloat(getComputedStyle(ev).getPropertyValue("--gut")) || 68) + 6;
    var P = [[c, i]];
    if (st) P.push([st - v, i], [st, v + .7], [st + v, i]);
    P.push([w - c, i], [w - i, c], [w - i, h - c], [w - c, h - i]);
    if (st) P.push([st + v, h - i], [st, h - v - .7], [st - v, h - i]);
    P.push([c, h - i], [i, h - c], [i, c], [c, i]);
    var d = "";
    for (var k = 1; k < P.length; k++) {
      var a = P[k - 1], b = P[k], dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy), n = Math.max(1, Math.round(L / TKD_GAP));
      for (var j = 0; j < n; j++) {
        var m = (j + .5) / n, q = TKD_LEN / 2 / L;
        d += "M" + (a[0] + dx * (m - q)).toFixed(1) + " " + (a[1] + dy * (m - q)).toFixed(1) + "L" + (a[0] + dx * (m + q)).toFixed(1) + " " + (a[1] + dy * (m + q)).toFixed(1);
      }
    }
    el.firstChild.setAttribute("d", d);
  });
}
// TIMELINE 진행 중 일정: 시간 · 이름 글자를 WebGL 로 칠함 (fx.js FX.live · 안 되는 기기는 예전처럼 CSS 색이 흐름)
function dotGems() {
  if (!hasFx() || !FX.gems) return;
  FX.gems([].slice.call(document.querySelectorAll("#main .daycard .det")).map(function (d) {
    var c = d.classList, live = c.contains("live");
    return { el: d, shape: c.contains("m-imp") ? 1 : c.contains("k-out") ? 2 : 0, look: (c.contains("done") ? 2 : 0) + (c.contains("m-tbd") ? 1 : 0), live: live ? 2 : c.contains("soon") ? 1 : 0 };
  }));
}
function liveText() { if (hasFx() && FX.live) FX.live([].slice.call(document.querySelectorAll("#main .det.live:not(.saving) .flowt"))); }
if (document.fonts) { document.fonts.ready.then(liveText); if (document.fonts.addEventListener) document.fonts.addEventListener("loadingdone", liveText); }
window.addEventListener("resize", function () { clearTimeout(liveText._t); liveText._t = setTimeout(function () { liveText(); tbdDash(); }, 120); });

function cardHtml(g, isToday, nm, list) {
  var e = g.ev, kind = e.kind;
  var mark = kind === "norm" ? (e.mark || "") : "";   // 중요(imp) / 미정(tbd)
  var past = isToday && g.le <= nm;                       // FROM · UNTIL 도 TIMELINE 과 같은 기준
  var live = isToday && !past && nm >= g.ls && nm < g.le;
  var height = list ? SLOT * 2 : g.bot - g.top;           // 시간표: 늘어난 칸까지 반영한 실제 높이
  var one = !list && height < SLOT * 1.35;                // 한 줄 높이 칸만 글자를 가운데에 · 그보다 크면 글자는 늘 맨 위 줄에
  var narrow = !list && g.n > 1 && g.col > 0;

  var pos;
  // 진행 중 흰 빛 띠: 1초에 90px 씩 내려감 (내려가는 시간이 전체의 92% · 다음 띠까지 쉬는 시간은 짧게) → 긴 일정일수록 천천히 한 바퀴
  var sweep = "--sw:" + ((height + 110) / 90 / .92).toFixed(2) + "s;--evh:" + (height - 2) + "px;";   // (v159) --evh = 카드(.evcard, 위아래 1px 안쪽) 높이 → 흰 빛 띠를 transform 으로 끝까지 내림
  if (list) pos = sweep + "height:" + height + "px";
  else {
    pos = sweep + "top:" + g.top + "px;height:" + height + "px;";
    if (g.n <= 1) pos += "left:0;right:0";
    else if (g.col === 0) pos += "left:0;width:calc(var(--gut) + (100% - var(--gut)) / " + g.n + " - 2px)";
    else pos += "left:calc(var(--gut) + (100% - var(--gut)) * " + g.col + " / " + g.n + ");width:calc((100% - var(--gut)) / " + g.n + " - 2px)";
  }

  // 왼쪽 시간 표시 + 카드 안 시간 줄 (첫 번째 열 카드만)
  var labels = "";
  if (!narrow) {
    labels += '<div class="elab first"><span class="elt">' + fmtMinAmPm(g.s) + "</span></div>";
    // 카드 안 시각 줄: 시작 시각에서 1시간마다 (6:30 시작 → 7:30 · 8:30 …) — 정각 기준이 아님
    //  · 끝나는 시각과 같거나, 아래에 글자 한 줄 들어갈 자리가 없으면 줄 · 글자 모두 생략 (6:30~7:30 → 안에 아무것도 없음)
    if (!list) {
      for (var t = g.s + 60; t < g.e; t += 60) {
        var off = g.Y(t) - g.top;
        if (off < 18 || height - off < SLOT - 1) continue;
        labels += '<div class="eline" style="top:' + (off - 1) + 'px"></div>';
        labels += '<div class="elab" style="top:' + off + 'px"><span class="elt">' + fmtMinAmPm(t) + "</span></div>";
      }
    }
  }

  var nm2 = esc(e.name);
  // FROM (시간표): 그 시각에 점 + 가로선, 선 위에 깃발 태그 "🏳 이름 부터" — 태그만 눌림 (선 위 빈 곳은 일정 추가)
  var lnPos = 'style="top:' + (list ? 0 : g.top) + "px;left:0;right:0;height:" + SLOT + "px;" + (list ? "" : g.clip || "") + '"';
  if (kind === "in" && !list) {
    return '<div class="ev k-in fromln' + nowHit(g, list) + (g.s % 60 ? " lng" : "") + (past ? " past" : "") + (live ? " live" : "") + (e.saving ? " saving" : "") + (e.unsaved ? " unsaved" : "") + '" ' + lnPos + ' data-edit="' + e.id + '">' +
      // 정각이면 시간표 글자(5 PM)가 이미 그 자리에 있으므로 따로 쓰지 않음 (겹쳐 두꺼워 보이지 않게)
      '<i class="fl-line"></i><div class="elab first"><span class="elt">' + fmtMinAmPm(g.s) + "</span></div>" +
      '<span class="fl-tag"><b>' + nm2 + "</b>" + (e.saving ? '<span class="dwait sv"><i></i></span>' : "") + (e.unsaved ? '<span class="usv dot' + (e.qerr ? " err" : "") + '"></span>' : "") + '<i class="fl-chev"></i></span></div>';
  }
  // UNTIL (시간표): FROM 과 반대 — 왼쪽에서 옅게 시작해 진해지는 선 → 오른쪽에 붙은 태그(왼쪽이 > 모양으로 파임) → 끝에 체크 깃발 점
  if (kind === "out" && !list) {
    return '<div class="ev k-out untilln' + nowHit(g, list) + (g.s % 60 ? " lng" : "") + (past ? " past" : "") + (e.saving ? " saving" : "") + (e.unsaved ? " unsaved" : "") + '" ' + lnPos + ' data-edit="' + e.id + '">' +
      '<i class="ul-line"></i><div class="elab first"><span class="elt">' + fmtMinAmPm(g.s) + "</span></div>" +
      '<span class="ul-tag"><b>' + nm2 + "</b>" + (e.saving ? '<span class="dwait sv"><i></i></span>' : "") + (e.unsaved ? '<span class="usv dot' + (e.qerr ? " err" : "") + '"></span>' : "") + '<i class="ul-end"></i></span></div>';
  }
  // 알약: (나란히 놓인 칸이면 시작 시각) · 대기 표시 · 시간 미정 — 이름 오른쪽 끝에는 소요 시간 칩 (BASIC)
  var pills = (narrow ? '<span class="tm">' + fmtMinAmPm(g.s) + "</span>" : "") +
    (e.noTime ? '<span class="xpill">NO TIME</span>' : "");
  var chip = kind === "norm" && !narrow ? '<span class="lenchip">' + (g.cont ? ICON_NEXTDAY : ICON_CLOCK) + '<span class="lct">' + esc(lenChip(e.len)) + "</span></span>"
    : list && kind === "out" ? '<i class="lb-stop"></i>' : "";                  // 요약 화면 UNTIL 상자: 오른쪽 끝 정지 마크
  // 중요 일정 별: 이름 바로 뒤에 (예전엔 카드 왼쪽 끝이라 "5:30 PM" 같은 긴 시각 글자를 밀어냈음)
  // (v154) 저장 중 · 미저장 · 실패 표시는 이름 뒤에 → 이름 글자 시작 위치가 다른 일정과 같게 유지
  var state2 = (e.saving ? '<span class="dwait sv"><i></i>저장 중</span>' : "") + (e.unsaved ? '<span class="usv' + (e.qerr ? " err" : "") + '">' + (e.qerr ? "실패" : "미저장") + "</span>" : "");
  var body = pills + '<span class="evname">' + nm2 + "</span>" + (mark === "imp" ? '<span class="star evstar inl"></span>' : "") + state2 + chip;   // 한 줄 · 카드 세로 가운데

  return '<div class="ev k-' + kind + (list && kind !== "norm" ? " lnbox" : "") + (mark ? " m-" + mark : "") + (one ? " one" : "") + (narrow ? " narrow" : "") + nowHit(g, list) + (past ? " past" : "") + (live ? " live" : "") + (e.saving ? " saving" : "") + (e.unsaved ? " unsaved" : "") +
    (list ? " static" : "") + '" style="' + pos + '" data-edit="' + e.id + '">' +
    '<div class="evcard">' + labels + '<div class="evbody">' + body + "</div>" + (list && kind === "in" ? '<i class="lb-chev"></i>' : "") + "</div>" + (mark === "tbd" ? '<svg class="tkd" aria-hidden="true"><path/></svg>' : "") + "</div>";
}

function renderDay(key) {
  setMain(dayHeroHtml(key, heroAnim()) + dayBodyHtml(key));
}
// 화면 다시 그리기: 이미 보이던 사진(<img>)은 그대로 옮겨 씀 → 20초마다 · 1분마다 다시 그려도 사진이 깜빡 사라졌다 나타나지 않음
function setMain(html) {
  var m = $("main"), old = {};
  m.querySelectorAll("img.thumb").forEach(function (i) { var s = i.getAttribute("src"); (old[s] = old[s] || []).push(i); });
  m.innerHTML = html;
  m.querySelectorAll("img.thumb").forEach(function (n) {
    var o = old[n.getAttribute("src")];
    if (o && o.length) { var e = o.shift(); e.className = n.className.replace(" fresh", ""); n.parentNode.replaceChild(e, n); }
  });
}

// 날짜 화면 위 날짜 (an: 그어지는 효과 — 옆으로 끌다 취소했을 때는 그어지지 않은 그대로 다시 씀)
// 날짜 화면 위 "MM. DD" 칸 폭: 고정 (숫자 칸 폭이 모두 같아서 어떤 날짜든 폭이 같음 → 한 번만 잼) → 넘겨도 요일 · TODAY 알약 자리가 그대로
var heroDayW = 0;
function setHeroDayW() {
  if (heroDayW) return;
  var mt = /width="([\d.]+)"/.exec(heroDateSvg("00. 00", { h: 30 }).svg);
  if (mt) heroDayW = parseFloat(mt[1]);
  if (heroDayW) document.documentElement.style.setProperty("--hdw", Math.ceil(heroDayW) + "px");
}
function dayHeroHtml(key, an) {
  setHeroDayW();
  var isToday = key === todayKey();
  var dp = dateParts(keyMs(key));
  // 날짜 부분만 획으로 그린 글씨: 위 2026 (작게) / 아래 11. 19 (크게) — 일요일 · 빨간 날은 붉은 색
  var red = isRed(key), lv = isLv(key);
  var ty1 = String(dp.y), ty2 = dp.m + ". " + dp.d, mk = dayHeroMask(ty1, ty2, red);
  var y1 = heroDateSvg(ty1, { h: 15, red: red, lv: lv, draw: an.draw, t: an.t, d0: 0, anim: mk.y1, uniform: HD_CHAR_MS, seq: HD_STEP_MS });
  var y2 = heroDateSvg(ty2, { h: 30, red: red, lv: lv, draw: an.draw, t: an.t, d0: 0, anim: mk.y2, uniform: HD_CHAR_MS, seq: HD_STEP_MS });   // 두 줄이 동시에 그어지기 시작
  // 스크롤해서 작아진 상태면 처음부터 작게 그림 (1분마다 다시 그려도 커졌다 작아졌다 하지 않게)
  var h = '<div class="hero hero-stroke hero-day' + (state.heroCompact ? " compact" : "") + (state.lvPop === key ? " lvpop" : "") + (state.heroMinis ? " minis" : "") + '">' + y1.svg +
    '<div class="hero-main">' + y2.svg +
    '<span class="hero-pill wpill ' + dowCls(key) + '">' + DAYS_EN[dp.dow] + "</span>" +
    (isToday ? '<span class="hero-pill hot">TODAY</span>' : "") + "</div>" + miniHtml(key) + "</div>";
  return h;
}

// (v201) 미정 일정은 바탕이 투명 → 뒤에 비치면 안 되는 것만 골라 숨김 (시간표)
//  · 칸 줄: 카드 안을 지나는 줄은 숨김 — 1시간 단위 줄은 카드가 직접 그리므로(.eline) 30분 줄만 사라져 보임
//  · 시간 글자: 카드에 같은 글자가 있으므로 겹치는 칸은 숨김
//  · FROM 줄: 예전처럼 카드 뒤에 가려진 부분은 안 보이게 (글자끼리 겹치지 않게)
//  돌려주는 값: 칸마다 { cls, css }
function tbdRows(segs) {
  var rows = [], list = segs.filter(function (g) { return g.ev.kind === "norm" && g.ev.mark === "tbd"; });
  if (!segs.Y || !list.length) return rows;
  var colX = function (g, c) { return "calc(var(--gut) + (100% - var(--gut)) * " + c + " / " + g.n + ")"; };
  for (var i = 0; i < 48; i++) {
    var y = segs.Y(i * 30), cls = "", css = "";
    var hit = list.filter(function (g) { return y > g.top + .5 && y < g.bot - .5; }).sort(function (a, b) { return a.col - b.col; });
    if (hit.some(function (g) { return g.n <= 1; })) cls += " nl";
    else if (hit.length) {                                       // 나란히 놓인 일정: 미정 일정 폭만큼만 줄을 비움
      css = "--rlx:linear-gradient(90deg," + hit.map(function (g) {
        var a = g.col ? colX(g, g.col) : "0px", b = colX(g, g.col + 1);
        return "var(--rl) " + a + ",transparent " + a + ",transparent " + b + ",var(--rl) " + b;
      }).join(",") + ");";
      cls += " nlx";
    }
    if (list.some(function (g) { return !g.col && y + SLOT - 9 > g.top && y + 9 < g.bot; })) cls += " ng";
    rows.push({ cls: cls, css: css });
  }
  segs.forEach(function (f) {
    if (f.ev.kind !== "in") return;                              // UNTIL 태그는 원래 카드 위에 그려지므로 그대로
    list.forEach(function (g) {
      if (f.top < g.top - .5 || f.top >= g.bot - .5) return;
      if (g.n <= 1) f.hid = true;
      else f.clip = "clip-path:inset(-8px " + (g.col ? "calc((100% - var(--gut)) * " + (g.n - g.col) + " / " + g.n + ")" : "0px") + " -8px " + (g.col ? "0px" : colX(g, 1)) + ");";
    });
  });
  return rows;
}
// 날짜 화면 본문 (위 날짜 아래: 핵심 일정 · 메모 · 시간표) — 옆으로 끌 때 옆 날짜 미리 보기에도 같이 씀
function dayBodyHtml(key) {
  var isToday = key === todayKey();
  var nm = nowMin();
  var h = "";
  var keysH = dayKeysHtml(key);
  // 아직 안 끝난(회색이 아닌) 메모가 있을 때만 위에 고정 — 모두 회색이면 메모가 없을 때처럼 스크롤하면 사라짐
  var anyMemo = state.all.memos.some(function (m) { return m.date === key && String(m.text).trim() !== "" && !m.done; });
  if (anyMemo) h += '<div class="pinned">' + keysH + memosHtml(key) + "</div>";
  else {
    // 회색 메모만 있으면 요약하기 화면에서도 보여 줌 (다시 꾹 눌러 되돌릴 수 있게)
    var anyWritten = state.all.memos.some(function (m) { return m.date === key && String(m.text).trim() !== ""; });
    h += (keysH ? '<div class="pinned">' + keysH + "</div>" : "") + (state.hideEmpty && !anyWritten ? "" : memosHtml(key));
  }

  var segs = segsFor(key);
  if (state.hideEmpty) {
    // 일정만 차례대로
    h += '<div class="dlist" style="margin-top:14px">';
    var nowPut = !isToday;
    segs.forEach(function (g) {
      if (!nowPut && g.s > nm) { h += '<div class="nowdiv">' + nowLineHtml("50%") + "</div>"; nowPut = true; }
      h += cardHtml(g, isToday, nm, true);
    });
    if (!nowPut) h += '<div class="nowdiv">' + nowLineHtml("50%") + "</div>";
    if (!segs.length) h += '<div class="none" style="margin-top:8px">NO EVENTS</div>';
    h += "</div>";
  } else {
    var nowY = isToday ? (segs.Y ? segs.Y(nm) : nm / 30 * SLOT) : null;
    var g = '<div class="grid">' + (isToday ? '<i class="pastbg" style="height:' + nowY + 'px"></i>' : ""), tr = tbdRows(segs);
    NOW_Y = nowY;
    for (var i = 0; i < 48; i++) {
      var past = isToday && (i + 1) * 30 <= nm, rhi = segs.rh ? segs.rh[i] : SLOT, tb = tr[i] || { cls: "", css: "" };
      g += '<div class="row' + (i % 2 === 0 ? " hour" : "") + (past ? " past" : "") + (rhi > SLOT ? " tall" : "") + tb.cls + '" data-add="' + i + '"' + (rhi > SLOT || tb.css ? ' style="' + (rhi > SLOT ? "height:" + rhi + "px;" : "") + tb.css + '"' : "") + ">" +
        '<div class="gut">' + (i % 2 === 0 ? '<span class="elt">' + fmtMinAmPm(i * 30) + "</span>" : "") + "</div></div>";
    }
    g += '<div class="ovl">';
    segs.forEach(function (sg) { if (!sg.hid) g += cardHtml(sg, isToday, nm, false); });
    NOW_Y = null;
    g += "</div>";
    if (isToday) g += nowLineHtml(nowY + "px");
    h += g + "</div>";
  }
  return h;
}

// ---------- 메모 꾹 누르기 → 완료(회색) 켜고 끄기 ----------
var press = { t: null, el: null, fired: false, x: 0, y: 0 };
function pressStart(e) {
  var el = e.target.closest && e.target.closest(".memo:not(.empty)");
  if (!el || state.view === "TIMELINE") return;
  var pt = e.touches ? e.touches[0] : e;
  press.el = el; press.fired = false; press.x = pt.clientX; press.y = pt.clientY;
  el.classList.add("pressing");
  clearTimeout(press.t);
  press.t = setTimeout(function () {
    press.fired = true;
    el.classList.remove("pressing");
    if (navigator.vibrate) { try { navigator.vibrate(15); } catch (err) {} }
    toggleMemoDone(Number(el.getAttribute("data-memo")));
  }, 500);
}
function pressCancel() {
  clearTimeout(press.t);
  if (press.el) press.el.classList.remove("pressing");
  press.el = null;
}
function pressMove(e) {
  if (!press.el) return;
  var pt = e.touches ? e.touches[0] : e;
  if (Math.abs(pt.clientX - press.x) > 8 || Math.abs(pt.clientY - press.y) > 8) pressCancel();
}
$("main").addEventListener("touchstart", pressStart, { passive: true });
$("main").addEventListener("touchmove", pressMove, { passive: true });
$("main").addEventListener("touchend", pressCancel);
$("main").addEventListener("touchcancel", pressCancel);
$("main").addEventListener("mousedown", pressStart);
$("main").addEventListener("mousemove", pressMove);
$("main").addEventListener("mouseup", pressCancel);
$("main").addEventListener("mouseleave", pressCancel);
$("main").addEventListener("contextmenu", function (e) { if (e.target.closest(".memo")) e.preventDefault(); });

// ---------- 날짜 화면 옆으로 넘기기 (달력 넘기기와 같은 방식) ----------
//  · 누른 채 좌우로 끌면 본문(핵심 일정 · 메모 · 시간표)이 손가락을 그대로 따라 움직이고, 옆 날짜 본문이 나란히 붙어 들어옴
//  · 위 날짜(2026 · 11. 20 · 요일)는 제자리 — 끄는 만큼 바뀐 숫자만 흐려지며 사라지고 새 숫자가 그어짐 (달력 제목처럼 앞뒤로 돌릴 수 있음)
//  · 왼쪽으로 끌어 놓으면 다음 날 (끝없이) / 오른쪽으로 → 이전 날 (오늘까지 — 더 앞은 고무줄처럼 살짝만 끌리고 돌아옴)
//  · 화면 폭의 22% 넘게 끌었거나 빠르게 휙 넘기면 넘어가고, 아니면 제자리로 돌아감
//  · 옆 날짜는 지금 보던 시각과 같은 높이에 맞춰 둠 → 넘어간 뒤에도 보던 시각 그대로 (화살표로 넘길 때와 같은 자리)
var daySwipe = null, daySwipeT = 0, daySwipeAnim = false;
var DAY_GAP = 0;                                                   // 페이지 사이 간격: 본문 좌우 여백(16px씩)이 이미 있어서 따로 두지 않음
// 움직일 것: 지금 날짜 본문 (위 날짜 · 옆 날짜 미리 보기는 빼고) — 고정 칸(.pinned)도 통째로
function dayMovers() { return $("main").querySelectorAll("#main > :not(.hero):not(.day-ghost)"); }
function dayW() { return ($("main").clientWidth || 360) + DAY_GAP; }
// 지금 날짜는 dx 만큼, 옆 날짜는 그 옆(side: 1 = 오른쪽 · -1 = 왼쪽)에 붙어서 같이 움직임
function daySet(dx, tr) {
  [].forEach.call(dayMovers(), function (el) {
    el.style.transition = tr || "none";
    el.style.transform = dx ? "translateX(" + dx + "px)" : "";
  });
  var g = $("main").querySelector(".day-ghost");
  if (g) {
    g.style.transition = tr || "none";
    g.style.transform = "translateX(" + (dx + Number(g.getAttribute("data-side")) * dayW()) + "px)";
  }
}
function dayCanSwipe() {
  return state.all && state.view !== "TIMELINE" && !state.calOpen && !state.edit && !state.memo &&
    !document.body.hasAttribute("data-lock") && !daySwipeAnim;
}

// 옆 날짜 미리 보기 만들기
//  · 시간표가 위 고정 영역 밑으로 들어가 있으면: 시간표 줄을 지금 시간표와 같은 높이에 맞춤 (같은 시각이 같은 자리)
//  · 아직 맨 위 근처면: 본문 시작(위 날짜 바로 아래)을 맞춤
function dayGhostMake(key, side) {
  dayGhostDrop();
  var m = $("main"), g = document.createElement("div");
  g.className = "day-ghost";
  g.setAttribute("data-side", side);
  g.setAttribute("aria-hidden", "true");
  // 빈 .hero 를 앞에 둠: 본문 여백 규칙(.hero + .memos 등)이 실제 화면과 똑같이 적용되게 (보이지 않음)
  g.innerHTML = '<div class="hero" style="display:none"></div>' + dayBodyHtml(key);
  m.appendChild(g);
  fixDigits(g);
  var a = scrollAnchor(), cur = anchorEl(), ga = g.querySelector(".grid, .dlist");
  var top;
  if (a.g != null && cur && ga) {
    top = cur.offsetTop - ga.offsetTop;
    // 둘 다 시간표면: 지금 맨 위에 보이는 시각이 옆 날짜에서도 같은 높이에 오게 (칸 높이가 달라도)
    if (a.m != null && cur.classList.contains("grid") && ga.classList.contains("grid")) top += gridYAt(cur, a.m) - gridYAt(ga, a.m);
  }
  else {
    var first = m.querySelector("#main > :not(.hero):not(.day-ghost)");
    top = first ? first.offsetTop - (parseFloat(getComputedStyle(first).marginTop) || 0) : 0;
  }
  g.style.top = top + "px";
  return g;
}
function dayGhostDrop() {
  var g = $("main").querySelector(".day-ghost");
  if (g) g.remove();
}

// ---------- 위 날짜: 끄는 만큼 바뀜 ----------
//  · 바뀐 글자만: 앞 글자는 흐려지며 사라지고 그 자리에 새 글자를 그음 (색이 바뀌는 날 — 일요일 · 빨간 날 · 특별한 날 — 은 줄 전체)
//  · 요일 알약은 반쯤 끌었을 때 바뀌고, TODAY 알약 · 날짜 옆 작은 칩은 흐려짐
function dayHeroEl() { return document.querySelector("#main .hero-day"); }
//  · 같은 숫자인지는 글자로만 봄 (색이 달라도 같은 숫자면 다시 긋지 않음)
//    → 색만 바뀌는 숫자(일요일 · 빨간 날 · 특별한 날로 넘어갈 때)는 끄는 만큼 앞 색에서 새 색으로 서서히 물듦
function dayScrubDiff(from, to) {
  var diff = to.split("").map(function (c, i) { return from.length !== to.length || c !== from.charAt(i); });
  var n = 0;
  to.split("").forEach(function (c, i) { if (diff[i] && HD_GLYPHS[c] && HD_GLYPHS[c][1]) n++; });
  return { diff: diff, n: n, D: n ? 150 + (n - 1) * HD_STEP_MS + HD_CHAR_MS : 0 };
}
// D: 위 날짜 전체가 바뀌는 시간 (두 줄 중 긴 쪽) — 색이 물드는 것도 이 시간에 맞춰 끝까지 끈 순간 다 바뀜
function dayScrubLine(from, to, h, fc, tc, df, D) {
  var recolor = fc.red !== tc.red || fc.lv !== tc.lv, sameLen = from.length === to.length;
  var base = { h: h, d0: 150, uniform: HD_CHAR_MS, seq: HD_STEP_MS, noT: true };
  if (!df.n && !recolor) return { svg: heroDateSvg(to, Object.assign({}, base, { red: tc.red, lv: tc.lv })).svg, old: "" };
  var nw = heroDateSvg(to, Object.assign({}, base, df.n ? { red: tc.red, lv: tc.lv, draw: true, anim: df.diff } : { red: tc.red, lv: tc.lv })).svg;
  var old = heroDateSvg(from, Object.assign({}, base, {
    red: fc.red, lv: fc.lv,
    groups: from.split("").map(function (c, i) {
      if (!sameLen || df.diff[i]) return "animation: calTOut .2s ease both; animation-delay: var(--t)";   // 바뀌는 숫자: 흐려지며 사라짐
      return recolor ? "animation: hdRecolor " + D + "ms linear both; animation-delay: var(--t)"         // 같은 숫자 · 색만 바뀜: 앞 색이 서서히 걷힘
        : "opacity: 0";                                                                                  // 같은 숫자 · 같은 색: 그대로
    })
  })).svg.replace('class="hero-date', 'class="hero-date hd-old');
  return { svg: nw, old: old };
}
function dayScrubStart(fromK, toK) {
  var hero = dayHeroEl();
  if (!hero) return null;
  var a = dateParts(keyMs(fromK)), b = dateParts(keyMs(toK));
  var fc = { red: isRed(fromK), lv: isLv(fromK) }, tc = { red: isRed(toK), lv: isLv(toK) };
  var y1f = String(a.y), y1t = String(b.y), y2f = a.m + ". " + a.d, y2t = b.m + ". " + b.d;
  var d1 = dayScrubDiff(y1f, y1t), d2 = dayScrubDiff(y2f, y2t), D = Math.max(d1.D, d2.D, 300);
  var l1 = dayScrubLine(y1f, y1t, 15, fc, tc, d1, D);
  var l2 = dayScrubLine(y2f, y2t, 30, fc, tc, d2, D);
  hero.classList.add("scrub");
  hero.style.setProperty("--t", "0ms");
  // 새 글자로 바꿔 끼우고, 바뀌기 전 글자는 같은 자리에 겹쳐 둠
  var ySvg = hero.querySelector(":scope > .hero-date"), row = hero.querySelector(".hero-main"), mSvg = row && row.querySelector(":scope > .hero-date");
  function swap(svgEl, line, host) {
    if (!svgEl) return;
    svgEl.insertAdjacentHTML("afterend", line.svg);
    var nEl = svgEl.nextElementSibling;
    svgEl.remove();
    if (line.old) {
      host.insertAdjacentHTML("beforeend", line.old);
      // 새 글자 자리에 겹침 (svg 는 offsetLeft 가 없어서 화면 위치로 잼 — 작아진 상태(scale)면 원래 크기로 되돌려서)
      var o = host.lastElementChild, hr = host.getBoundingClientRect(), nr = nEl.getBoundingClientRect(), k = hr.width / host.offsetWidth || 1;
      o.style.left = ((nr.left - hr.left) / k) + "px";
      o.style.top = ((nr.top - hr.top) / k) + "px";
    }
  }
  swap(ySvg, l1, hero);
  swap(mSvg, l2, row);
  var pill = row && row.querySelector(".hero-pill:not(.hot)"), hot = row && row.querySelector(".hero-pill.hot"), pillTo = null;
  if (pill) {
    pill.insertAdjacentHTML("beforeend", '<span class="hero-pill wpill pill-to ' + dowCls(toK) + '" aria-hidden="true">' + DAYS_EN[b.dow] + "</span>");
    pillTo = pill.lastElementChild;
  }
  if (!hot && row && toK === todayKey()) {                       // 오늘로 돌아가는 중: TODAY 알약이 서서히 나타남
    row.insertAdjacentHTML("beforeend", '<span class="hero-pill hot" style="opacity:0;transition:none">TODAY</span>');
    hot = row.lastElementChild;
    hot.setAttribute("data-in", "1");
  }
  var minis = hero.querySelector(".hero-minis");
  if (minis) minis.style.transition = "none";
  // 날짜 옆 작은 칩 (스크롤해서 핵심 일정 · 메모가 날짜 밑으로 들어간 상태): 옆 날짜 칩을 미리 만들어 두고 끄는 만큼 나타나게
  //  · 넘어간 뒤 그 날짜도 칩이 보이는 상태일 때만 (그 날짜의 핵심 일정 · 메모 칸이 날짜 밑으로 들어가 있을 때)
  var nextMinis = null, showNext = false, nh = miniHtml(toK);
  if (nh && hero.classList.contains("compact")) {
    var gp = $("main").querySelector(".day-ghost .pinned");
    showNext = !!gp && gp.getBoundingClientRect().bottom <= heroGeo.stuck + 6;
  }
  if (showNext) {
    hero.insertAdjacentHTML("beforeend", nh);
    nextMinis = hero.lastElementChild;
    nextMinis.classList.add("hd-next");
    nextMinis.style.cssText = "transition:none;opacity:0;transform:none;pointer-events:none";
    if (!minis) placeMinis(hero);                                // 칩 자리(요일 알약 바로 오른쪽)를 아직 안 쟀으면 지금 잼
    fitMinis(hero, nextMinis);                                   // 다 안 들어가면 +N
  }
  return {
    hero: hero, D: D, p: 0, pill: pill, pillTo: pillTo, hot: hot, minis: minis, nextMinis: nextMinis, showNext: showNext
  };
}
function dayScrubSet(sc, p) {
  if (!sc) return;
  p = Math.max(0, Math.min(1, p));
  sc.p = p;
  sc.hero.style.setProperty("--t", (-Math.round(p * sc.D)) + "ms");
  if (sc.pillTo) sc.pillTo.style.opacity = String(p);           // 다음 날 알약(색 · 글자)이 끄는 만큼 겹쳐 나타남
  if (sc.hot) {
    sc.hot.style.transition = "none";
    sc.hot.style.opacity = String(sc.hot.getAttribute("data-in") ? p : 1 - p);
  }
  // 칩: 앞 날짜 칩은 반까지 끄는 동안 흐려지며 사라지고, 그 뒤 반 동안 옆 날짜 칩이 서서히 나타남
  if (sc.minis && sc.hero.classList.contains("minis")) sc.minis.style.opacity = String(Math.max(0, 1 - p * 2));
  if (sc.nextMinis) sc.nextMinis.style.opacity = String(Math.max(0, Math.min(1, p * 2 - 1)));
}
// 손을 뗀 뒤: 위 날짜도 본문과 같은 곡선으로 끝까지(1) 또는 처음(0)으로 마저 진행
function dayScrubTo(sc, target, ms, done) {
  if (!sc) { if (done) done(); return; }
  var p0 = sc.p || 0, t0 = performance.now();
  cancelAnimationFrame(dayScrubTo._r);
  (function step(now) {
    var k = Math.min(1, (now - t0) / ms), e = 1 - Math.pow(1 - k, 3);   // 본문 움직임(cubic-bezier .2 .8 .2 1)과 비슷하게
    dayScrubSet(sc, p0 + (target - p0) * e);
    if (k < 1) dayScrubTo._r = requestAnimationFrame(step); else if (done) done();
  })(t0);
}
// 원래 날짜로 되돌림 (그어지는 효과 없이 다 쓴 그대로)
function dayScrubUndo() {
  var hero = dayHeroEl();
  if (!hero || !hero.classList.contains("scrub")) return;
  cancelAnimationFrame(dayScrubTo._r);
  hero.insertAdjacentHTML("afterend", dayHeroHtml(state.view, { draw: false, t: 0 }));
  hero.remove();
  fixDigits(dayHeroEl());
  measureHero();
  updateHeroCompact();
}

// 끄는 방향이 정해지거나 바뀔 때: 그쪽 옆 날짜 미리 보기 · 위 날짜 바뀜 준비 (넘어갈 수 없는 쪽이면 없음)
function daySide(d, side) {
  if (d.side === side) return;
  dayGhostDrop();
  dayScrubUndo();
  d.sc = null;
  d.side = side;
  if (!side) return;
  var to = addDays(state.view, side);
  dayGhostMake(to, side);
  d.sc = dayScrubStart(state.view, to);
}
function dayCanGo(dir) { return dir > 0 ? isDayKey(addDays(state.view, 1)) : state.view > todayKey(); }

// 화면 전체에서 받음: 일정이 적어서(요약하기 등) 본문 아래가 비어 있어도 빈 곳을 끌어 넘길 수 있게 (상단 바 · 달력 · 창은 빼고)
function dayInArea(t) { return $("main").contains(t) || t === document.body || t === document.documentElement; }
document.addEventListener("touchstart", function (e) {
  if (e.touches.length !== 1 || !dayInArea(e.target) || !dayCanSwipe()) { daySwipe = null; return; }
  var x = e.touches[0].clientX;
  daySwipe = { x: x, y: e.touches[0].clientY, lock: 0, dx: 0, lastX: x, lastT: Date.now(), v: 0, side: 0, sc: null };
}, { passive: true });
document.addEventListener("touchmove", function (e) {
  var d = daySwipe;
  if (!d) return;
  if (e.touches.length !== 1) { dayDragEnd(true); return; }
  var x = e.touches[0].clientX, dx = x - d.x, dy = e.touches[0].clientY - d.y;
  if (!d.lock) {
    if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
    d.lock = Math.abs(dx) > Math.abs(dy) ? 1 : -1;               // 처음 움직인 방향으로 고정 (세로면 스크롤 그대로)
    if (d.lock !== 1) { daySwipe = null; return; }
    pressCancel();                                               // 옆으로 끌기 시작하면 메모 꾹 누르기는 취소
    var m = $("main");
    m.classList.remove("slide-next", "slide-prev");             // 막 넘어온 효과가 남아 있으면 끝내고 바로 끌기
    m.classList.add("swiping");
    state.swiping = true;                                        // 끄는 동안 자동 새로고침 등으로 화면을 다시 그리지 않음
  }
  if (e.cancelable) e.preventDefault();                          // 옆으로 끄는 동안은 화면이 위아래로 흔들리지 않게
  var now = Date.now();
  if (now > d.lastT) { d.v = (x - d.lastX) / (now - d.lastT); d.lastX = x; d.lastT = now; }
  var dir = dx < 0 ? 1 : dx > 0 ? -1 : 0;                        // 1 = 다음 날 쪽, -1 = 이전 날 쪽
  if (dir && !dayCanGo(dir)) { dx = dx * .3; dir = 0; }          // 오늘보다 앞은 없음 → 고무줄 (옆 날짜 · 날짜 바뀜 없음)
  daySide(d, dir);
  d.dx = dx;
  daySet(dx);
  dayScrubSet(d.sc, Math.abs(dx) / dayW());
}, { passive: false });
function dayEndSwipe() {
  state.swiping = false;
  $("main").classList.remove("swiping");
  if (state.renderLater) { state.renderLater = false; renderPage(); }
}
function dayDragEnd(cancel) {
  var d = daySwipe; daySwipe = null;
  if (!d || d.lock !== 1) return;
  daySwipeT = Date.now();                                        // 끌고 난 직후 눌림(일정 추가 · 열기)으로 이어지지 않게
  var w = dayW(), dx = d.dx;
  var dir = dx < 0 ? 1 : -1;                                     // 1 = 다음 날, -1 = 이전 날
  var go = cancel !== true && d.side === dir && (Math.abs(dx) > w * .22 || (Math.abs(d.v) > .45 && Math.abs(dx) > 24));
  daySwipeAnim = true;
  var done = false, ease = "transform .3s cubic-bezier(.2, .8, .2, 1)";
  if (!go) {                                                     // 제자리로: 위 날짜도 원래대로 되돌아감
    daySet(0, ease);
    dayScrubTo(d.sc, 0, 280);
    setTimeout(function () {
      if (done) return; done = true;
      daySwipeAnim = false;
      dayGhostDrop();
      dayScrubUndo();
      [].forEach.call(dayMovers(), function (el) { el.style.transition = el.style.transform = ""; });
      dayEndSwipe();
    }, 320);
    return;
  }
  // 끌던 방향으로 옆 날짜가 끝까지 들어와 자리를 잡은 뒤 → 그 날짜를 제대로 다시 그림 (보이는 건 그대로)
  var to = addDays(state.view, dir);
  daySet(-dir * w, ease);
  dayScrubTo(d.sc, 1, 300);
  setTimeout(function () {
    if (done) return; done = true;
    cancelAnimationFrame(dayScrubTo._r);
    daySwipeAnim = false;
    state.swiping = false;
    state.renderLater = false;
    state.calOpen = false;
    state.swipeIn = true;
    state.heroMinis = !!(d.sc && d.sc.showNext);                 // 새 날짜도 칩이 이미 다 나타난 그대로 그림 (한 번 더 깜빡이지 않게)
    selectView(to);                                              // 새로 그리므로 붙여 둔 움직임 · 미리 보기는 함께 사라짐
    $("main").classList.remove("swiping");
  }, 330);
}
document.addEventListener("touchend", function () { dayDragEnd(); }, { passive: true });
document.addEventListener("touchcancel", function () { dayDragEnd(); }, { passive: true });
// 끌기 직후에 따라오는 눌림은 무시 (빈 칸을 눌러 일정 추가 · 일정 열기 등이 잘못 열리지 않게)
$("main").addEventListener("click", function (e) {
  if (Date.now() - daySwipeT < 400) { e.stopPropagation(); e.preventDefault(); }
}, true);

function toggleMemoDone(slot) {
  var m = state.all.memos.filter(function (x) { return x.date === state.view && x.slot === slot; })[0];
  if (!m) return;
  // (v154) 완료 표시는 바로 시트에 (한 번 누르는 작업) — 시트에 아직 없는 새 메모는 저장한 뒤에
  var bm = (state.base.memos || []).filter(function (x) { return x.date === m.date && x.slot === slot; })[0];
  if (!bm) { toast("새 메모는 저장한 뒤에 완료 표시할 수 있어요"); return; }
  var done = !m.done;
  m.done = bm.done = done;       // 화면 · 서버 사본 같이 (수정 대기를 다시 얹어도 그대로 보이게)
  renderPage();
  state.pending++;
  state.seq++;                   // 진행 중인 갱신 결과로 덮어쓰지 않게
  google.script.run
    .withSuccessHandler(function () { state.pending--; saveCache(); })
    .withFailureHandler(function (err) {   // 실패하면 되돌림
      state.pending--;
      m.done = bm.done = !done;
      renderPage();
      toast(saveErr(err));
    })
    .setMemoDone({ date: m.date, slot: slot, done: done });
}

// ---------- 화면 안 클릭 ----------
$("main").addEventListener("click", function (e) {
  if (e.target.closest("a.lnk")) return;                      // 카드 안 링크: 링크만 열고 날짜 화면으로 넘어가지 않음
  var kvBox = e.target.closest(".daykey[data-kv]");
  if (kvBox) { openKeyView(Number(kvBox.getAttribute("data-kv")), kvBox); return; }   // (v145) 핵심 일정 → 사진 크게 보기
  var open = e.target.closest("[data-open]");
  if (open) { selectView(open.getAttribute("data-open")); return; }
  var mini = e.target.closest(".mini");
  if (mini) {                                                  // 날짜 옆 칩: 핵심 일정 → 맨 위로 / 메모 · +N → 메모 자리로 (메모를 바로 열지 않음)
    if (mini.classList.contains("mk")) fastScrollTop();
    else scrollToMemo(mini.getAttribute("data-mslot") || "");
    return;
  }
  var mm = e.target.closest("[data-memo]");
  if (mm) {
    if (press.fired) { press.fired = false; return; }
    openMemo(Number(mm.getAttribute("data-memo")));
    return;
  }
  var ed = e.target.closest("[data-edit]");
  if (ed) { openEdit(Number(ed.getAttribute("data-edit")), ed); return; }
  var add = e.target.closest("[data-add]");
  if (add) {
    var s0 = Number(add.getAttribute("data-add")) * 30;
    if (state.view === todayKey()) {
      var nm = nowMin();
      // 회색(이미 지난 30분 칸): 추가 불가 안내
      if (s0 + 30 <= nm) { toast("지난 시간입니다."); return; }
      // 지금이 들어 있는 칸: 지난 부분을 빼고 지금 이후 10분 단위부터 시작
      if (s0 < nm) {
        s0 = Math.ceil(nm / 10) * 10;
        if (s0 >= 1440) { toast("지난 시간입니다."); return; }
      }
    }
    openAdd(s0);
  }
});

// ---------- (v145) 핵심 일정 사진 크게 보기 ----------
//  · 날짜 화면 위 핵심 일정 상자를 누르면: 누른 사진 자리에서 창이 커지며 열림 → 닫으면 그 자리로 다시 줄어듦
//  · 창 모양은 theme.css
//  · 닫기: X · 바깥 누르기 · 사진 아래로 끌어내리기 · 뒤로 가기 · Esc
//  · 사진은 앱이 이미 받아 둔 것(imgCache)을 씀 → 서버를 다시 부르지 않음
function kvThumb(i) {
  var box = document.querySelector('#main .daykey[data-kv="' + i + '"]');
  return box && (box.querySelector(".thumb") || box);
}
function kvFlip(from) {
  // from(사진 칸)의 자리 · 크기 ↔ 창 안 사진 칸 자리 · 크기 사이를 잇는 transform
  var kv = $("kv"), ph = $("kvPh");
  if (!from || !from.isConnected) return null;
  var a = from.getBoundingClientRect(), b = ph.getBoundingClientRect(), k = kv.getBoundingClientRect();
  if (!a.width || !b.width || a.bottom < 0 || a.top > innerHeight) return null;   // 사진이 화면 밖이면 그냥 페이드
  var s = a.width / b.width;
  kv.style.transformOrigin = (b.left - k.left + b.width / 2) + "px " + (b.top - k.top + b.height / 2) + "px";
  return "translate(" + ((a.left + a.width / 2) - (b.left + b.width / 2)) + "px," + ((a.top + a.height / 2) - (b.top + b.height / 2)) + "px) scale(" + s + ")";
}
// 머리 날짜: "2026. 12. 15"
function kvDateHtml(e) {
  if (e.time === null || e.time === undefined) return esc(e.dateText || "");
  var p = dateParts(e.time);
  return esc(p.y + ". " + p.m + ". " + p.d);
}
function kvSrc(u) {
  $("kvBlur").style.backgroundImage = 'url("' + imgCache[u].replace(/"/g, "%22") + '")';
  $("kvImg").src = imgCache[u];
}
// 사진 칸 상태: 받는 중(.wait) · 못 받음(.fail) · 사진 있음(둘 다 없음)
function kvWait(u) {
  var ph = $("kvPh"), got = !!imgCache[u];
  ph.classList.toggle("wait", !got && !imgFailed[u]);
  ph.classList.toggle("fail", !got && !!imgFailed[u]);
}
// 창이 열려 있는 동안 사진이 도착함(또는 실패) → 창은 그대로 두고 사진 칸만 바꿈
function kvArrive(u) {
  if (!state.kv || state.kv.url !== u) return;
  if (!imgCache[u]) { kvWait(u); return; }
  var my = state.kv, img = $("kvImg"), ph = $("kvPh");
  if (img.getAttribute("src")) return;
  kvSrc(u);
  var show = function () {
    if (state.kv !== my) return;
    var h0 = ph.offsetHeight;
    kvWait(u);
    var h1 = ph.offsetHeight, still = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (ph.animate && !still) {
      if (Math.abs(h1 - h0) > 1) ph.animate([{ height: h0 + "px" }, { height: h1 + "px" }], { duration: 240, easing: "cubic-bezier(.2, .7, .2, 1)" });
      img.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: "ease-out" });
    }
    setTimeout(function () { if (state.kv === my && hasFx()) FX.view({ ph: ph, img: img, bg: $("kvbg") }); }, still ? 0 : 260);   // 칸 크기가 자리 잡은 뒤 홀로그램
  };
  if (img.decode) img.decode().then(show, show); else img.onload = show;
}
function openKeyView(i, box) {
  var e = state.all && state.all.events[i];
  if (!e || state.kv) return;
  var bg = $("kvbg"), kv = $("kv"), img = $("kvImg");
  state.kv = { i: i, url: e.img };
  $("kvTitle").textContent = e.title || "";
  $("kvDate").innerHTML = kvDateHtml(e);
  var dd = e.dday && ddayClass(e.dday) !== "now" ? ddayText(e.dday) : "";   // NOW(당일 · 진행 중)는 표시 안 함
  $("kvDd").textContent = dd;
  $("kvDd").className = "kv-dd bng " + (dd ? ddayClass(e.dday) : "none");
  var ln = $("kvLink");
  if (safeUrl(e.link)) { ln.href = e.link; ln.hidden = false; } else { ln.removeAttribute("href"); ln.hidden = true; }
  // (v237) 사진을 받는 중이거나 못 받았어도 창은 열림 → 반짝이는 자리 · 사진 아이콘을 보여 주다가, 받으면 그 자리에서 사진으로 바뀜
  var got = !!imgCache[e.img];
  if (got) kvSrc(e.img); else { img.removeAttribute("src"); if (!imgFailed[e.img]) wantImg(e.img); }
  kvWait(e.img);
  kv.classList.add("hide");
  bg.classList.add("open");
  bg.setAttribute("aria-hidden", "false");
  bgAnims(true);
  var go = function () {
    if (!state.kv || state.kv.i !== i) return;
    if (got && hasFx()) FX.view({ ph: $("kvPh"), img: img, bg: bg });   // (v170) 홀로그램
    kv.style.transition = "none";
    kv.classList.remove("hide");
    var t = kvFlip(box && (box.querySelector(".thumb") || box));
    kv.style.transform = t || "scale(.92) translateY(14px)";
    kv.style.opacity = "0";
    void kv.offsetWidth;
    kv.style.transition = "";
    kv.style.transform = "";
    kv.style.opacity = "";
    kv.classList.add("in");
    setTimeout(function () { try { $("kvClose").focus({ preventScroll: true }); } catch (x) {} }, 60);
  };
  if (got && img.decode) img.decode().then(go, go); else requestAnimationFrame(go);
}
// (v170) 사진 창이 열려 있는 동안 뒤 화면의 애니메이션을 멈춤 (흐림 처리된 뒤 화면을 매번 다시 흐리게 만들지 않게 → 배터리 · 부드러움)
var bgHeld = [];
function bgAnims(hold) {
  bgHeld.forEach(function (a) { try { if (a.playState === "paused") a.play(); } catch (x) {} });
  bgHeld = [];
  if (!hold) return;
  [$("main"), $("tabs")].forEach(function (el) {
    if (!el.getAnimations) return;
    el.getAnimations({ subtree: true }).forEach(function (a) {
      var t = a.effect && a.effect.getComputedTiming && a.effect.getComputedTiming();
      if (a.playState === "running" && t && t.iterations === Infinity) { a.pause(); bgHeld.push(a); }   // 끝없이 도는 것만
    });
  });
}
function closeKeyView(fly) {
  if (!state.kv) return;
  bgAnims(false);
  var i = state.kv.i, bg = $("kvbg"), kv = $("kv");
  state.kv = null;
  kv.classList.remove("in");
  kv.style.transition = "";
  // fly: 위로 밀어 올려 닫음 → 손가락 방향 그대로 위로 날아가며 사라짐 / 그 밖: 누른 사진 자리로 줄어듦
  var t = fly ? "translateY(" + Math.round(-Math.max(260, innerHeight * .6)) + "px) scale(.96)" : kv.classList.contains("hide") ? null : kvFlip(kvThumb(i));
  kv.style.transform = t || "scale(.94) translateY(10px)";
  kv.style.opacity = "0";
  bg.classList.remove("open");
  bg.setAttribute("aria-hidden", "true");
  var box = document.querySelector('#main .daykey[data-kv="' + i + '"]');
  setTimeout(function () {
    if (state.kv) return;                                       // 그새 다시 열었으면 그대로
    kv.style.transition = "none"; kv.style.transform = ""; kv.style.opacity = ""; kv.classList.add("hide");
    if (hasFx()) FX.viewStop();
    $("kvImg").removeAttribute("src"); $("kvBlur").style.backgroundImage = ""; $("kvPh").classList.remove("wait", "fail");
    drawPending();
  }, 340);
  if (box && document.activeElement && bg.contains(document.activeElement)) { try { box.focus({ preventScroll: true }); } catch (x) {} }
}
$("kvClose").onclick = function () { closeKeyView(); };
$("kvbg").addEventListener("click", function (e) {
  if (e.target.closest("a.kv-link")) return;
  if (!e.target.closest(".kv") && !kvDrag.moved) closeKeyView();   // 창 바깥을 누르면 닫힘 (끌어내리던 중이면 무시)
});
// (v149) 창을 위로 밀어 올리면 닫힘 (손가락 · 마우스 모두) — 아래로는 살짝만 끌리고 놓으면 제자리
//  · 110px 넘게 올리거나, 짧아도 빠르게 휙 올리면 닫힘
var kvDrag = { y: null, dy: 0, t: 0, moved: false, id: null };
$("kvbg").addEventListener("pointerdown", function (e) {
  if (!state.kv || !e.isPrimary || e.button > 0 || e.target.closest("a.kv-link, .kv-x")) { kvDrag.y = null; return; }
  kvDrag.y = e.clientY; kvDrag.dy = 0; kvDrag.t = Date.now(); kvDrag.moved = false; kvDrag.id = e.pointerId;
});
$("kvbg").addEventListener("pointermove", function (e) {
  if (kvDrag.y === null || !state.kv || e.pointerId !== kvDrag.id) return;
  var dy = e.clientY - kvDrag.y;
  if (!kvDrag.moved && Math.abs(dy) < 8) return;
  if (!kvDrag.moved) { kvDrag.moved = true; try { this.setPointerCapture(e.pointerId); } catch (x) {} }
  kvDrag.dy = dy < 0 ? dy : dy / 5;                            // 위로는 그대로 따라오고, 아래로는 버티듯 조금만
  var kv = $("kv"), up = Math.max(0, -kvDrag.dy);
  kv.style.transition = "none";
  kv.style.transform = "translateY(" + kvDrag.dy + "px) scale(" + (1 - Math.min(up, 400) / 2400) + ")";
  kv.style.opacity = String(Math.max(.35, 1 - up / 520));
  $("kvbg").style.setProperty("--kvdim", String(Math.max(0, 1 - up / 360)));
});
function kvDragEnd() {
  if (kvDrag.y === null) return;
  kvDrag.y = null;
  $("kvbg").style.removeProperty("--kvdim");
  if (!kvDrag.moved) return;
  setTimeout(function () { kvDrag.moved = false; }, 60);
  var fast = kvDrag.dy < -40 && Date.now() - kvDrag.t < 260;
  if (kvDrag.dy < -110 || fast) { closeKeyView(true); return; }
  var kv = $("kv");
  kv.style.transition = ""; kv.style.transform = ""; kv.style.opacity = "";
}
$("kvbg").addEventListener("pointerup", kvDragEnd);
$("kvbg").addEventListener("pointercancel", kvDragEnd);
// 키보드: 핵심 일정 상자에서 Enter · Space 로도 열림
$("main").addEventListener("keydown", function (e) {
  if (e.key !== "Enter" && e.key !== " ") return;
  var box = e.target.closest && e.target.closest(".daykey[data-kv]");
  if (!box || e.target !== box) return;
  e.preventDefault();
  openKeyView(Number(box.getAttribute("data-kv")), box);
});

// ---------- 일정 편집 ----------
function openAdd(startMin) {
  if (state.flushing) { toast("저장 중이에요. 잠시 후 다시 눌러 주세요"); return; }
  openSheet({ mode: "add", date: state.view, start: startMin, name: "", dur: fmtDur(60) });   // 새 일정은 기본 1시간
}

function openEdit(id, src) {
  if (state.flushing) { toast("저장 중이에요. 잠시 후 다시 눌러 주세요"); return; }   // (v154) 저장 안 한 새 일정(임시 번호)도 열어서 고칠 수 있음
  var e = state.all.sched.filter(function (x) { return x.id === id; })[0];
  if (!e) return;
  if (evLocked(e)) { toast("종료된 일정입니다."); return; }   // 끝난 일정은 열리지 않음
  openSheet({
    mode: "edit", id: id,
    old: { date: e.date, name: e.name, start: e.start, dur: e.dur, mark: e.mark || "" },
    date: e.date, start: e.start, name: e.name, dur: e.dur, mark: e.mark || ""
  }, src);
}

// 창 안에서는 항상 "종료 = 시작 + 지속시간" 으로 맞춰 둠 (종료는 직접 고르지 않고 자동 계산)
//  · BASIC: 시작 날짜 · 시작 시간 + 지속시간
//  · FROM : 시작되는 일정 — 시작 시각만 씀
//  · UNTIL: 종료되는 일정 — 그 시각만 씀 → 시트에는 예전과 똑같이 그 시각 + "UNTIL" 로 저장
//  · ed.s / ed.e = { key: "yyyy-MM-dd", min: 분 }  (UNTIL 은 ed.e 가 그 시각)
function openSheet(ed, src) {
  state.edit = ed;
  ed.kind = kindOf(ed.dur);
  ed.mark = ed.kind === "norm" ? (ed.mark || "") : "";   // 중요(imp) / 미정(tbd)
  ed.dur0 = ed.dur;                                  // 시트에 적혀 있던 원래 표기 (FROM/IN, UNTIL/OUT 그대로 유지용)
  // 수정: 원래 일정의 시각 (진행 중인 일정은 이보다 더 과거로 못 옮김)
  //  · (v188) 시트에 있는 원래 시각 기준 — 저장 안 한 새 일정은 원래 시각이 없음 (지난 시간이면 새로 골라야 저장됨)
  var so = ed.mode !== "edit" || ed.id < 0 ? null : srvEv(ed.id) || ed.old;
  ed.origAbs = so ? keyMs(so.date) + Number(so.start) * 60000 : null;
  ed.len = ed.kind === "norm" ? durMin(ed.dur) : 30;
  ed.custom = ed.kind === "norm" && !isSliderLen(ed.len);   // 10분 단위 · 2시간 안이 아니면 직접 입력(잠김)으로 열림
  ed.pop = null;
  $("edTitle").textContent = ed.mode === "add" ? "일정 추가" : "일정 수정";
  $("edName").value = ed.name;
  if (ed.kind === "out") {
    setEnd({ key: ed.date, min: ed.start });
    setStart(addMin(ed.date, ed.start, -ed.len));
  } else {
    setStart({ key: ed.date, min: ed.start });
    setEnd(addMin(ed.date, ed.start, ed.len));
  }
  $("edSrc").innerHTML = ed.mode === "edit" && ed.old ? edSrcHtml(ed) : "";
  setTimeout(tbdDash, 0);                                       // 창이 열려 크기가 정해진 뒤
  ed.sig0 = null;
  renderEditor();
  ed.sig0 = ed.mode === "edit" ? editSig(ed) : null;            // 처음 모습 (이것과 같으면 저장 버튼 꺼짐)
  setBusy(false);
  var bg = $("sheetbg"), sh = bg.querySelector(".sheet");
  sheetAnimStop(sh);
  sh.scrollTop = 0;
  if (!(src && unfoldFrom(src, bg, sh))) bg.classList.add("open");   // 수정: 카드에서 펼쳐짐 / 추가: 아래에서 올라옴
  placeEdSrc();
  lockScroll(true);
}

// (v166 · v167) 일정 수정 중 표: 창 바로 위에 고치는 일정(원래 모습)을 띄움
//  · 요약하기 화면의 일정 상자를 그대로 씀 → 몇 분짜리든 몇 시간짜리든 같은 크기
//  · 위에 "EDITING · 날짜" 꼬리표 하나 (글꼴 하나로 한 덩어리)
//  · 창 위에 자리가 모자라면(창이 길거나 키보드가 올라와서) 표는 숨김
function edSrcHtml(ed) {
  var o = ed.old, mine = function (x) { return x.ev.id === ed.id; };
  var gk = o.date, g = segsFor(gk).filter(mine)[0];
  if (!g) { gk = addDays(o.date, 1); g = segsFor(gk).filter(mine)[0]; }   // 그날 밤 12시를 넘겨 시작하는 일정
  if (!g) return "";
  var p = o.date.split("-"), dw = DAYS_EN[new Date(keyMs(o.date)).getDay()];
  return '<span class="es-st"><svg viewBox="0 0 12 12" aria-hidden="true"><path d="M1.4 10.6l.7-2.900L8.300 1.500l2.200 2.200-6.200 6.200z"/></svg>EDITING<b>' + Number(p[1]) + "." + p[2] + " " + dw + "</b></span>" +
    cardHtml(g, gk === todayKey(), nowMin(), true).replace(/ data-edit="[^"]*"/, "");
}
function placeEdSrc() {
  var bg = $("sheetbg"), sh = bg.querySelector(".sheet"), box = $("edSrc");
  var on = !!box.innerHTML && bg.classList.contains("open");
  if (on) {
    var room = bg.clientHeight - sh.offsetHeight;
    box.style.bottom = (sh.offsetHeight + 12) + "px";
    box.style.setProperty("--esh", (box.offsetHeight + 14) + "px");   // 시작 위치: 창 뒤에 딱 숨는 거리
    on = room >= box.offsetHeight + 24;
  }
  bg.classList.toggle("srcon", on);
}
if (window.ResizeObserver) new ResizeObserver(function () { if ($("sheetbg").classList.contains("open")) placeEdSrc(); }).observe(document.querySelector("#sheetbg .sheet"));
window.addEventListener("resize", function () { if ($("sheetbg").classList.contains("open")) placeEdSrc(); });
function setStart(p) { state.edit.s = { key: p.key, min: p.min }; }
function setEnd(p) { state.edit.e = { key: p.key, min: p.min }; }
function readStart() { var ed = state.edit; return ed && ed.s ? { key: ed.s.key, min: ed.s.min } : null; }
function readEnd() { var ed = state.edit; return ed && ed.e ? { key: ed.e.key, min: ed.e.min } : null; }
// 창에서 고치는 시각: UNTIL 이면 그 시각(ed.e), 아니면 시작(ed.s)
function mainPt(ed) {
  // UNTIL 을 시간 휠로 고칠 때: "그날 24:00" 은 휠에 없으므로 "다음 날 0:00" 으로 바꿔서 씀
  if (ed.kind === "out" && ed.e && ed.e.min >= 1440) ed.e = addMin(ed.e.key, ed.e.min, 0);
  return ed.kind === "out" ? ed.e : ed.s;
}

// ----- 창 그리기 -----
var ICON_CAL = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/></svg>';
var ICON_PLAY = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M10.5 9l4 3-4 3z" fill="currentColor"/></svg>';
var ICON_STOP = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 21V4"/><path d="M5 4h11l-2.5 4L16 12H5" fill="currentColor" fill-opacity=".25"/></svg>';   // 종료: 깃발
var PK_PREV = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
var PK_NEXT = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l7 7-7 7"/></svg>';
function koDate(k) { var p = k.split("-"); return p[1] + ". " + p[2] + ' <span class="dw">(' + DAYS_KO[new Date(keyMs(k)).getDay()] + ")</span>"; }
function koTime(min) {
  if (min >= 1440) return "밤 12:00";                     // 그날 자정에 끝남 (낮 12시 "오후 12:00" 과 헷갈리지 않게)
  var h = Math.floor(min / 60), m = min % 60, h12 = h % 12 === 0 ? 12 : h % 12;
  return (h < 12 ? "오전 " : "오후 ") + h12 + ":" + pad(m);
}

// 지속시간 버튼: 10m · 30m · 1h · 2h (+ 직접). 시트에는 예전처럼 fmtDur 표기로 저장
// 진행 시간 슬라이드 바: 10분 ~ 2시간 (10분 단위) / 톡 누르면 가는 자리 5곳
var SL_MIN = 0, SL_MAX = 120, SL_STEP = 10;   // 0 = FROM (시작만 있는 일정), 10분 ~ 2시간
var SL_OVER_MS = 1000;                         // (v167) "2h" 넘겨 끌고 버티는 시간: 1.5초 → 1초

function renderEditor() {
  var ed = state.edit, k = ed.kind, m = mainPt(ed);
  // 종류: FROM / UNTIL / 중요 / 미정 중 하나만 — 아무것도 안 고르면 BASIC(기본 일정)
  var sel = selKind(ed);
  // FROM 은 버튼 대신 진행 시간 바를 맨 왼쪽(0분)으로
  // 종류 칸: 처음 한 번만 만들고 그 뒤로는 흰 칸 위치(--ki)와 글자 색만 바꿈 → 흰 칸이 미끄러지며 옮겨 감
  var kb = $("exKind");
  if (!kb.querySelector(".ex-ind")) {
    kb.innerHTML = '<i class="ex-ind"></i>' + KIND_OPTS.map(function (o) {
      return '<button class="ex-sb" data-kind="' + o[0] + '"><b>' + o[1] + "</b><small>" + o[2] + "</small></button>";
    }).join("");
  }
  var ki = kindIdx(sel);
  [].forEach.call(kb.querySelectorAll(".ex-sb"), function (bt, i) { bt.classList.toggle("on", i === ki); });
  if (ki >= 0) kb.style.setProperty("--ki", ki);
  kb.setAttribute("data-sel", sel || "");
  kb.classList.toggle("none", ki < 0);                         // FROM(바 맨 왼쪽)일 때는 아무 칸도 안 고름
  function field(id, icon, lab, val, cls) {
    return '<button class="pk-f' + (ed.pop === id ? " on" : "") + '" data-pf="' + id + '"><span class="pk-l">' + icon + lab + "</span>" +
      '<span class="pk-v' + (cls ? " " + cls : "") + '">' + val + "</span></button>";
  }
  var w = k === "out" ? "종료" : "시작";
  $("exStart").innerHTML = field("sd", ICON_CAL, w + " 날짜", koDate(m.key)) + field("st", ICON_CLOCK, w + " 시간", koTime(m.min), "tm");
  $("exStart").className = "ex-pair" + (k === "out" ? " end" : "");
  // 종료 칸 (윗선에 길이 알약) — 다른 날로 넘어가면 "종료 · 11. 07"
  var pill = '<span class="ex-len' + (k === "norm" ? "" : " mute") + '"><span class="lct">' + (k === "norm" ? esc(lenText(ed.len).trim()) : kindLabel(k)) + "</span></span>";
  var ek = ed.e.key, ep = ek.split("-");
  $("exEnd").innerHTML = pill + '<span class="pk-l">' + ICON_STOP.replace('width="13" height="13"', 'width="12" height="12"') + "종료" +
    (k === "norm" && ek !== ed.s.key ? ' <span class="ed2">· ' + ep[1] + ". " + ep[2] + "</span>" : "") + "</span>" +
    (k === "norm" ? '<span class="ev2">' + koTime(ed.e.min) + "</span>" : '<span class="ev2 none">-</span>');
  $("exEnd").className = "ex-end" + (k === "norm" ? "" : " off") + (ed.pop === "et" ? " on" : "");
  renderSlider(ed);
  fixDigits($("exStart")); fixDigits($("exEnd"));
  updateSaveState();
}
// 수정 창: 이름 · 종류 · 표시 · 날짜 · 시간 · 진행 시간이 처음과 완전히 같으면 저장 버튼을 끔
function editSig(ed) {
  var m = ed.kind === "out" ? ed.e : ed.s;
  return [$("edName").value.trim(), ed.kind, ed.kind === "norm" ? (ed.mark || "") : "", m ? m.key : "", m ? m.min : "", ed.kind === "norm" ? ed.len : 0].join("|");
}
function updateSaveState() {
  var ed = state.edit;
  if (!ed) return;
  $("edSave").disabled = !!ed.busy || (ed.mode === "edit" && ed.sig0 != null && editSig(ed) === ed.sig0);
}

// 시작(UNTIL 은 그 시각)을 바꾸면 지속시간은 그대로 두고 종료가 같이 따라감 → 막히는 일 없음
function startTo(np) {
  var ed = state.edit;
  if (ed.kind === "out") { setEnd(np); setStart(addMin(np.key, np.min, -ed.len)); }
  else { setStart(np); setEnd(addMin(np.key, np.min, ed.len)); }
  return true;
}
// 지속시간을 바꾸면 시작은 그대로, 종료 = 시작 + 지속시간
function lenTo(mins) {
  var ed = state.edit;
  if (!(mins > 0)) { toast("진행 시간을 확인해 주세요"); return false; }
  var te = timeErr(ed, ed.s, mins);                  // 진행 중인 일정: 끝이 이미 지난 시간이 되면 안 됨
  if (te) { toast(te); return false; }
  ed.len = mins;
  ed.dur = fmtDur(mins);
  setEnd(addMin(ed.s.key, ed.s.min, ed.len));
  return true;
}

// 지금 켜진 종류 버튼: "in" / "out" / "imp" / "tbd" / ""(BASIC)
function selKind(ed) { return ed.kind === "norm" ? (ed.mark || "") : ed.kind; }

// 종류 바꾸기 (UNTIL ↔ 다른 종류: 화면에 보이는 시각이 바뀌지 않게 맞춤)
//  · 켜진 버튼을 다시 누르면 꺼지고 BASIC 으로
//  · 중요 / 미정 은 BASIC 과 똑같은 일정에 표시만 다르게
// 종류: BASIC · UNTIL · TBD · MAJOR
var KIND_OPTS = [["", "BASIC", "기본 일정"], ["out", "UNTIL", "종료 일정"], ["tbd", "TBD", "미정 일정"],
  ["imp", '<span class="ex-maj">MAJOR<span class="sb-star"></span></span>', "중요 일정"]];   // (v165) 저장 막대 문구 class(sb-t)와 이름이 겹쳐 MAJOR 만 다른 글꼴로 보이던 것 → 전용 class
function kindIdx(sel) { for (var i = 0; i < KIND_OPTS.length; i++) if (KIND_OPTS[i][0] === sel) return i; return -1; }
function pickKind(pick) {                                      // UNTIL ↔ 다른 종류: 화면에 보이는 시각이 바뀌지 않게 맞춤
  var ed = state.edit, m = mainPt(ed);
  if (pick === selKind(ed)) return;
  var nk = pick === "out" ? "out" : "norm";
  ed.mark = (pick === "imp" || pick === "tbd") ? pick : "";
  ed.kind = nk;
  ed.dur = nk === "norm" ? fmtDur(ed.len) : kindLabel(nk);
  startTo({ key: m.key, min: m.min });
  renderEditor();
}
// 톡 누르거나, 누른 채 좌우로 밀면 흰 칸이 손가락을 따라 옮겨 가고 놓은 칸으로 정해짐
var kdrag = null;
function kindAt(x) {
  var r = $("exKind").getBoundingClientRect(), w = (r.width - 8) / KIND_OPTS.length;
  return Math.max(0, Math.min(KIND_OPTS.length - 1, Math.floor((x - r.left - 4) / w)));
}
$("exKind").addEventListener("pointerdown", function (e) {
  if (!state.edit || e.button > 0) return;
  kdrag = { x0: e.clientX, moved: false, i: kindAt(e.clientX) };
  try { this.setPointerCapture(e.pointerId); } catch (err) {}
});
$("exKind").addEventListener("pointermove", function (e) {
  if (!kdrag) return;
  if (!kdrag.moved && Math.abs(e.clientX - kdrag.x0) < 6) return;
  kdrag.moved = true;
  var i = kindAt(e.clientX), kb = this;
  kb.classList.add("drag"); kb.classList.remove("none");
  var r = kb.getBoundingClientRect(), w = (r.width - 8) / KIND_OPTS.length;
  // 끄는 동안 흰 칸이 손가락을 바로 따라옴 (칸 사이에서도)
  var f = Math.max(0, Math.min(KIND_OPTS.length - 1, (e.clientX - r.left - 4 - w / 2) / w));
  kb.style.setProperty("--ki", f.toFixed(3));
  [].forEach.call(kb.querySelectorAll(".ex-sb"), function (bt, j) { bt.classList.toggle("on", j === i); });
  kb.setAttribute("data-sel", KIND_OPTS[i][0]);
  if (i !== kdrag.i) { kdrag.i = i; vib(4); }
});
function kindEnd(e, cancel) {
  if (!kdrag) return;
  var d = kdrag; kdrag = null;
  $("exKind").classList.remove("drag");
  if (cancel || !state.edit) { if (state.edit) renderEditor(); return; }
  var i = d.moved ? kindAt(e.clientX) : d.i;
  if (KIND_OPTS[i][0] === selKind(state.edit)) { renderEditor(); return; }   // 그대로면 흰 칸만 제자리로
  pickKind(KIND_OPTS[i][0]);
}
$("exKind").addEventListener("pointerup", function (e) { kindEnd(e, false); });
$("exKind").addEventListener("pointercancel", function (e) { kindEnd(e, true); });

// ----- 진행 시간 슬라이드 바 -----
//  · 끌기: 손가락을 따라 10분 단위로 (끝 시간도 같이 바뀌어 보임)
//  · 톡: 가장 가까운 글자 자리(10m · 30m · 1h · 1h30 · 2h)로
//  · 꾹(0.5초): 직접 입력 → 시간 휠에서 아무 길이나 → 확인하면 잠김 / 잠긴 바를 다시 꾹 → 잠금 풀림 (10분 ~ 2시간 안으로 맞춤)
//  · 잠긴 바를 톡: 자물쇠가 흔들리고 시간 휠이 열려서 직접 입력한 길이만 바꿈
//  · 지난 시간 규칙에 걸리면(진행 중인 일정의 끝이 지나 버리는 길이) 안내하고 원래 길이로
function slFrac(m) { return (Math.max(SL_MIN, Math.min(SL_MAX, m)) - SL_MIN) / (SL_MAX - SL_MIN); }
function isSliderLen(m) { return m >= SL_STEP && m <= SL_MAX && m % SL_STEP === 0; }
// 자물쇠: 몸통은 꽉 찬 모양 + 고리 + 열쇠 구멍 (원 테두리 없음)
var ICON_LOCK_BAR = '<svg viewBox="0 0 18 20"><path d="M5.6 9V6.6a3.4 3.4 0 0 1 6.8 0V9" fill="none" stroke="#fff" stroke-width="4.6" stroke-linecap="round"/><path d="M5.6 9V6.6a3.4 3.4 0 0 1 6.8 0V9" fill="none" stroke="#4a4a54" stroke-width="2" stroke-linecap="round"/><rect x="3" y="8.6" width="12" height="9.4" rx="2.4" fill="#4a4a54" stroke="#fff" stroke-width="1.8" paint-order="stroke"/><circle cx="9" cy="13.1" r="1.35" fill="#fff"/></svg>';
// 손잡이: 시계 바늘 (테두리 원은 손잡이 자체)
var ICON_HANDS = '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path class="hand" d="M10 10V5.2"/><circle cx="10" cy="10" r="1.3" fill="currentColor" stroke="none"/></svg>';
// 잠김: 넘친 시간만큼 한 겹 더 칠함
//  · 1겹 (0 ~ 2시간): 연한 회색 / 2겹 (2 ~ 4시간 넘친 만큼): 회색 / 3겹 (4 ~ 12시간 넘친 만큼): 진한 회색
//  · 예: 2시간 35분 → 바 전체 연한 회색 + 왼쪽부터 35분(2시간 바 기준) 만큼 회색이 한 번 더
//  · 12시간 넘으면 가장 진한 회색으로 꽉
function lockLayers(m) {
  function c(v) { return Math.max(0, Math.min(1, v)); }
  return { a: c(m / 120), b: c((m - 120) / 120), c: c((m - 240) / 480), max: m > 720 };
}
function renderSlider(ed) {
  var sl = $("exLens"), on = ed.kind === "norm" || ed.kind === "in", from = ed.kind === "in", lock = ed.kind === "norm" && ed.custom;
  if (!sl.querySelector(".sl-rail")) {                        // 처음 한 번만 만들고 그 뒤로는 값만 바꿈 → 부드럽게 움직임
    sl.innerHTML = '<span class="sl-end l">FROM</span><div class="sl-rail"><div class="sl-track"><div class="sl-fill"></div><div class="sl-f2"></div><div class="sl-f3"></div></div><i class="sl-cap">' +
      ICON_HANDS + '</i><i class="sl-lk">' + ICON_LOCK_BAR + '</i><span class="sl-sc"><b class="sz"></b></span></div><span class="sl-end r"><span class="sl-t">2h</span></span>';
  }
  sl.className = "ex-slider" + (on ? "" : " off") + (lock ? " lock" : "") + (from ? " from" : "") + (ed.kind === "norm" && !lock && ed.len === SL_MAX ? " max" : "");
  sl.style.setProperty("--x", from ? 0 : slFrac(ed.len));
  var L = lockLayers(ed.len);
  sl.style.setProperty("--l1", L.a); sl.style.setProperty("--l2", L.b); sl.style.setProperty("--l3", L.c);
  sl.classList.toggle("lkmax", lock && L.max);
  var sc = sl.querySelector(".sl-sc");                        // 바 위: 바뀌는 종료 시각 (손잡이 위)
  sc.children[0].textContent = ed.kind === "norm" && ed.e ? koTime(ed.e.min) : "";
  var v = $("exLenVal");
  v.className = "ex-lenval" + (lock ? " lock" : "");
  v.textContent = from ? "FROM" : ed.kind === "norm" ? lenText(ed.len).trim() : "";
}
var slDrag = null;
function slVal(d, clientX) {                                   // 손가락 위치(바 기준) → 길이 (10분 단위)
  var cap = d.cap || (d.cap = parseFloat(getComputedStyle(d.el).getPropertyValue("--cap")) || 20);   // 손잡이 크기 (CSS --cap)
  var f = (clientX - d.box.left - cap / 2) / (d.box.width - cap);   // 손잡이 가운데 기준
  f = Math.max(0, Math.min(1, f));
  return SL_MIN + Math.round(f * (SL_MAX - SL_MIN) / SL_STEP) * SL_STEP;
}
// 바 위치 → 일정: 0 = FROM (중요 · 미정 표시는 잠깐 맡아 뒀다가 다시 길이를 주면 돌려줌) / 10분~ = 보통 일정
function slApply(m) {
  var ed = state.edit;
  if (m === 0) {
    if (ed.kind !== "in") { ed.markKeep = ed.mark || ""; ed.kind = "in"; ed.mark = ""; ed.dur = "FROM"; }
    setEnd(addMin(ed.s.key, ed.s.min, 30));
  } else {
    if (ed.kind === "in") { ed.kind = "norm"; ed.mark = ed.markKeep || ""; }
    ed.len = m; ed.dur = fmtDur(m);
    setEnd(addMin(ed.s.key, ed.s.min, m));
  }
}
function slPreview(m) { slApply(m); renderEditor(); }        // 끄는 동안: 미리 보여 줌 (저장 규칙 확인은 놓을 때)
$("exLens").addEventListener("pointerdown", function (e) {
  var ed = state.edit;
  if (!ed || (ed.kind !== "norm" && ed.kind !== "in")) return;
  var el = this;
  var rail = el.querySelector(".sl-rail").getBoundingClientRect(), lab = el.querySelector(".sl-end.r"), lr = lab && lab.getBoundingClientRect();
  // 2h 넘겨 끌기: 손가락이 오른쪽 "2h" 글자에 닿은 채 SL_OVER_MS(1초) 있으면 진행 시간 창 (아래 pointermove)
  var over = lr && lr.width ? Math.max(rail.right + 2, lr.left + lr.width * .3) : rail.right + 16;
  slDrag = { box: rail, over: over, x0: e.clientX, moved: false, held: false, el: el,
    snap: { kind: ed.kind, mark: ed.mark, len: ed.len, dur: ed.dur, markKeep: ed.markKeep, e: { key: ed.e.key, min: ed.e.min } } };
  try { el.setPointerCapture(e.pointerId); } catch (err) {}
  slDrag.t = setTimeout(function () {                          // 꾹 → 직접 입력 / 잠금 풀기
    if (!slDrag || slDrag.moved) return;
    slDrag.held = true;
    state.slHeldAt = Date.now();
    el.classList.add("holding");
    vib(20);
    if (state.edit.kind === "norm" && state.edit.custom) slUnlock(); else openPop("du");
  }, 500);
});
$("exLens").addEventListener("pointermove", function (e) {
  var d = slDrag, ed = state.edit;
  if (!d || d.held || !ed) return;
  // "2h" 글자에 닿은 채 SL_OVER_MS → 진행 시간 창 (2시간보다 길게 고르고 싶다는 뜻)
  //  · 닿으면 바는 2시간에 붙고 "2h" 아래 줄이 같은 시간 동안 차오름(CSS --ovms) → 다 차면 열림 / 그 전에 왼쪽으로 돌아오거나 손을 떼면 취소
  if (!ed.custom && e.clientX > d.over) {
    clearTimeout(d.t);
    if (!d.moved) { d.moved = true; d.el.classList.add("drag"); }
    if ((ed.kind === "in" ? 0 : ed.len) !== SL_MAX) slPreview(SL_MAX);
    if (!d.ot) {
      d.el.style.setProperty("--ovms", SL_OVER_MS + "ms"); d.el.classList.add("overhold"); vib(8);
      d.ot = setTimeout(function () {
        if (slDrag !== d) return;
        d.ot = null; d.held = true; state.slHeldAt = Date.now();
        d.el.classList.remove("drag", "overhold");
        vib(20);
        openPop("du");
      }, SL_OVER_MS);
    }
    return;
  }
  if (d.ot) { clearTimeout(d.ot); d.ot = null; d.el.classList.remove("overhold"); }
  if (!d.moved && Math.abs(e.clientX - d.x0) < 6) return;
  if (ed.custom) return;                                       // 잠겨 있으면 끌리지 않음
  if (!d.moved) { d.moved = true; clearTimeout(d.t); d.el.classList.add("drag"); }
  var m = slVal(d, e.clientX), cur = ed.kind === "in" ? 0 : ed.len;
  if (m !== cur) { slPreview(m); vib(4); }
});
function slEnd(e, cancel) {
  var d = slDrag, ed = state.edit;
  if (!d) return;
  slDrag = null;
  clearTimeout(d.t); clearTimeout(d.ot);
  d.el.classList.remove("drag", "holding", "overhold");
  if (d.held) state.slHeldAt = Date.now();                     // (v188) 오래 누르다 떼도 뒤따르는 클릭이 시간 휠을 열지 않게 (뗀 때부터 셈)
  if (!ed || d.held) return;
  function restore() { var o = d.snap; ed.kind = o.kind; ed.mark = o.mark; ed.len = o.len; ed.dur = o.dur; ed.markKeep = o.markKeep; setEnd(o.e); }
  if (cancel) { if (d.moved) { restore(); renderEditor(); } return; }
  if (ed.kind === "norm" && ed.custom) { slLockedTap(); return; }   // 잠긴 바(자물쇠 포함)를 톡 → 바로 길이 바꾸기 (잠금 풀기만 꾹)
  var m = d.moved ? (ed.kind === "in" ? 0 : ed.len) : slVal(d, e.clientX);   // 끌었으면 놓은 자리 / 톡 → 누른 자리
  restore();                                                   // 규칙 확인은 원래 상태에서 다시
  if (m === 0) slApply(0);                                     // 맨 왼쪽 = FROM
  else {
    var was = { kind: ed.kind, mark: ed.mark };
    if (ed.kind === "in") { ed.kind = "norm"; ed.mark = ed.markKeep || ""; }
    if (!lenTo(m)) { ed.kind = was.kind; ed.mark = was.mark; }   // 안 되는 길이면 안내하고 원래대로
  }
  renderEditor();
}
function slLockedTap() {
  var el = $("exLens");
  state.slTapAt = Date.now();
  el.classList.remove("jiggle"); void el.offsetWidth; el.classList.add("jiggle");
  openPop("du");
}
// 휴대폰에서 손가락이 살짝 미끄러져 누르기가 취소돼도, 잠긴 바를 톡 했으면 길이 바꾸기가 열리게
// "진행 시간" 오른쪽 길이 글자를 눌러도 길이 바꾸기 (잠겼든 아니든 시간 휠)
$("exLenVal").addEventListener("click", function () {
  var ed = state.edit;
  if (ed && (ed.kind === "norm" || ed.kind === "in") && !ed.pop) { if (ed.kind === "norm" && ed.custom) slLockedTap(); else openPop("du"); }
});
// 휴대폰 터치로도 한 번 더: 잠긴 바를 짧게 톡(0.45초 안 · 거의 안 움직임) 했으면 길이 바꾸기
(function () {
  var t0 = 0, x0 = 0, y0 = 0;
  $("exLens").addEventListener("touchstart", function (e) { t0 = Date.now(); x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
  $("exLens").addEventListener("touchend", function (e) {
    var ed = state.edit, pt = e.changedTouches[0];
    if (!ed || ed.kind !== "norm" || !ed.custom || ed.pop) return;
    if (Date.now() - t0 > 450 || Math.abs(pt.clientX - x0) > 12 || Math.abs(pt.clientY - y0) > 12) return;
    setTimeout(function () { if (state.edit && state.edit.custom && !state.edit.pop && Date.now() - (state.slTapAt || 0) > 500) slLockedTap(); }, 30);
  });
})();
$("exLens").addEventListener("click", function () {
  var ed = state.edit;
  if (ed && ed.kind === "norm" && ed.custom && !ed.pop && Date.now() - (state.slTapAt || 0) > 500 && Date.now() - (state.slHeldAt || 0) > 800) slLockedTap();
});
function slUnlock() {                                          // 잠금 풀기: 10분 ~ 2시간 안으로 맞춤
  var ed = state.edit, m = Math.max(SL_MIN, Math.min(SL_MAX, Math.round(ed.len / SL_STEP) * SL_STEP));
  ed.custom = false;
  if (!lenTo(m)) ed.custom = true;
  renderEditor();
}
$("exLens").addEventListener("pointerup", function (e) { slEnd(e, false); });
$("exLens").addEventListener("pointercancel", function (e) { slEnd(e, true); });
$("exLens").addEventListener("contextmenu", function (e) { e.preventDefault(); });

// ----- 날짜 · 시간 · 지속시간 고르는 창 -----
//  칸을 누르면 창이 열리고, "확인"을 눌러야 반영 (취소 · 바깥 누르면 그대로)
// (v146) 종료 칸을 누르면 → 종료 시간 휠 (시작 시간과 같은 오전·오후 / 시 / 분 휠, 보통 일정만)
//  · 고른 시각이 시작보다 이르거나 같으면 다음 날로 (최대 24시간) → 오른쪽 위에 진행 시간 · 넘어간 날짜가 같이 보임
//  · 정한 길이가 바로 나타낼 수 없는 길이(2시간 넘음 · 10분 단위 아님)면 진행 시간 바는 잠김
$("exEnd").addEventListener("click", function () {
  var ed = state.edit;
  if (!ed || ed.kind !== "norm" || ed.pop) return;
  openPop("et");
});
$("exEnd").addEventListener("contextmenu", function (e) { e.preventDefault(); });
$("exStart").addEventListener("click", function (e) {
  var t = e.target.closest("[data-pf]");
  if (t && state.edit) openPop(t.getAttribute("data-pf"));
});
function openPop(which) {
  var ed = state.edit, bg = $("popbg"), out = ed.kind === "out", w = out ? "종료" : "시작";
  ed.pop = which;
  state.popAt = Date.now();
  bg.setAttribute("data-k", which === "sd" ? "date" : "time");
  bg.setAttribute("data-w", out ? "e" : "s");
  if (which === "et") bg.setAttribute("data-w", "e");
  $("popT").textContent = which === "du" ? "진행 시간" : which === "et" ? "종료 시간" : w + (which === "st" ? " 시간" : " 날짜");
  $("popTag").innerHTML = which === "du" || which === "et" ? "" : out ? ICON_STOP + "종료" : ICON_PLAY + "시작";
  bg.classList.add("open");
  var m = mainPt(ed);
  if (which === "st") buildWheel(m.min);             // 휠 위치를 잡으려면 먼저 화면에 있어야 함
  else if (which === "du") { buildDurWheel(ed.len); durEndTag(); }
  else if (which === "et") { buildEndWheel(); etTag(); }
  else { ed.pv = m.key; ed.vm = monthPage(ed.pv); renderPop(); }
  renderEditor();
}
function closePop() {
  $("popbg").classList.remove("open");
  if (state.edit) { state.edit.pop = null; renderEditor(); }
}
function renderPop() { var ed = state.edit; if (ed && ed.pop === "sd") $("pkCal").innerHTML = pickCalHtml(ed); }
$("popCancel").onclick = closePop;
// 바깥(어두운 곳)을 누르면 닫힘 — 단, 방금 연 직후(0.45초)는 무시
//  · 휴대폰에서 바를 톡 해서 창을 열면, 손을 뗀 뒤 따라오는 "클릭"이 새로 깔린 어두운 막에 떨어져서 바로 닫혀 버리던 문제
$("popbg").addEventListener("click", function (e) { if (e.target === $("popbg") && Date.now() - (state.popAt || 0) > 450) closePop(); });
$("popOk").onclick = function () {
  var ed = state.edit;
  if (!ed || !ed.pop) return;
  var m = mainPt(ed), ok;
  if (ed.pop === "et") {                                      // 종료 시간 → 진행 시간 = 종료 - 시작
    if (!etOk(etVal())) { toast("고를 수 없는 시간이에요"); etSnap(); return; }
    ok = lenTo(etLen());
    if (ok) ed.custom = !isSliderLen(ed.len);
  }
  else if (ed.pop === "du") {
    var wasK = ed.kind, wasM = ed.mark;
    if (ed.kind === "in") { ed.kind = "norm"; ed.mark = ed.markKeep || ""; }   // FROM 에서 직접 입력 → 보통 일정
    if (durWheelRaw() > DUR_MAX) { toast("진행 시간은 최대 24시간이에요"); setCol("dm", ed.wm.indexOf(0) < 0 ? 0 : ed.wm.indexOf(0)); ed.kind = wasK; ed.mark = wasM; durEndTag(); return; }
    ok = lenTo(durWheelValue());
    if (!ok) { ed.kind = wasK; ed.mark = wasM; }
    if (ok) ed.custom = !isSliderLen(ed.len);                  // 시간 휠로 정한 길이: 바로 나타낼 수 없는 길이(2시간 넘음 등)만 잠김
  }
  else {
    // 지난 시간은 고를 수 없음 → 창은 그대로 두고 안내만
    var np = ed.pop === "st" ? { key: m.key, min: wheelValue() } : { key: ed.pv, min: m.min };
    var te = timeErr(ed, np, ed.len);
    if (te) { toast(te); return; }
    ok = startTo(np);
  }
  if (ok) closePop();
};
// ---------- 일정 · 메모 창이 열려 있는 동안 뒤 화면(달력 · 시간표)이 스크롤되지 않게 ----------
//  · 뒤 화면은 그 자리에 고정 (닫으면 보던 위치 그대로 돌아옴, 아이폰 포함)
//  · 창 안에서 정말 스크롤이 필요한 곳(내용이 긴 창 · 긴 메모 · 시간 휠)만 움직임
function lockScroll(on) {
  var b = document.body;
  if (on && !b.hasAttribute("data-lock")) {
    state.scrollY = window.scrollY;
    b.setAttribute("data-lock", "1");
    b.style.position = "fixed"; b.style.top = -state.scrollY + "px"; b.style.left = "0"; b.style.right = "0";
  } else if (!on && b.hasAttribute("data-lock") && !state.edit && !state.memo) {
    b.removeAttribute("data-lock");
    b.style.position = b.style.top = b.style.left = b.style.right = "";
    window.scrollTo(0, state.scrollY || 0);
  }
}
function canScrollIn(el, stop) {
  for (; el && el !== stop && el.nodeType === 1; el = el.parentNode) {
    if (el.scrollHeight > el.clientHeight + 1) {
      var oy = getComputedStyle(el).overflowY;
      if (oy === "auto" || oy === "scroll" || el.tagName === "TEXTAREA") return true;
    }
  }
  return false;
}
document.addEventListener("touchmove", function (e) {
  var t = e.target;
  if ($("popbg").classList.contains("open")) {
    if (t.closest && t.closest(".wcol")) return;            // 시간 휠은 굴러가게
    e.preventDefault();
    return;
  }
  var bg = document.querySelector("#sheetbg.open, #memobg.open");
  if (!bg) return;
  var sh = bg.querySelector(".sheet");
  if (sh.contains(t) && canScrollIn(t, bg)) return;          // 창 안에서 스크롤이 필요한 곳만
  e.preventDefault();
}, { passive: false });

// 달력: 월 단위 (page 0 = 이번 달)
function monthPage(k) { var p = k.split("-"), n = new Date(); return (+p[0] * 12 + (+p[1] - 1)) - (n.getFullYear() * 12 + n.getMonth()); }
function monthInfo(page) { var n = new Date(), f = new Date(n.getFullYear(), n.getMonth() + page, 1); return { y: f.getFullYear(), m: f.getMonth() + 1, first: f }; }
function monthKeys(page) {
  var mi = monthInfo(page), first = mi.first, last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  var d = new Date(first); d.setDate(1 - first.getDay());
  var end = new Date(last); end.setDate(last.getDate() + (6 - last.getDay()));
  var out = [];
  while (d <= end) { out.push(keyOf(d)); d.setDate(d.getDate() + 1); }
  return out;
}
// 달력에 보이는 기간: 고른 날 ~ (BASIC 이면) 지속시간만큼 뒤 종료 날 (아주 옅게)
function pendingRange(ed) {
  if (ed.kind !== "norm") return { s: ed.pv, e: ed.pv };
  return { s: ed.pv, e: addMin(ed.pv, ed.s.min, ed.len).key };
}
function pickCalHtml(ed) {
  var tk = todayKey(), keys = monthKeys(ed.vm), mo = monthInfo(ed.vm);
  var slide = ed.slide; ed.slide = null;
  var just = ed.just; ed.just = null;
  var r = pendingRange(ed), rng = r.e > r.s;
  var minK = minPickKey(ed);                       // 이 날 전은 누를 수 없음 (지난 날)
  var h = '<div class="pk-nav"><div class="pk-title"><span class="pk-year">' + mo.y + "</span>" + mo.m + "월</div>" +
    '<button class="pk-arrow" data-vm="' + (ed.vm - 1) + '" aria-label="이전">' + PK_PREV + "</button>" +
    '<button class="pk-arrow" data-vm="' + (ed.vm + 1) + '" aria-label="다음">' + PK_NEXT + "</button></div>";
  h += '<div class="pk-cal' + (slide ? " slide-" + slide : "") + '"><div class="pk-head">' +
    DAYS_KO.map(function (d, i) { return '<span class="' + (i === 0 ? "sun" : "") + '">' + d + "</span>"; }).join("") + '</div><div class="pk-grid">';
  keys.forEach(function (k) {
    var d = new Date(keyMs(k));
    if (d.getMonth() + 1 !== mo.m) { h += "<span></span>"; return; }       // 앞뒤 달은 빈칸
    var cls = "pd" + (isRed(k) ? " sun" : "") + (k < tk ? " old" : "") + (k === tk ? " today" : "") +
      (k === r.s ? " s" : "") + (k === r.e ? " e" : "") + (k > r.s && k < r.e ? " inr" : "") + (rng ? " rng" : "") + (k === just ? " just" : "");
    h += '<button class="' + cls + '" data-pk="' + k + '"' + (k < minK && k !== r.s ? " disabled" : "") + '><span class="pn">' + d.getDate() + "</span></button>";
  });
  return h + "</div></div>";
}
function pickVm(p) {
  var ed = state.edit;
  if (!ed || p === ed.vm) return;
  ed.slide = p > ed.vm ? "next" : "prev";
  ed.vm = p;
  renderPop();
}
$("pkCal").addEventListener("click", function (e) {
  var ed = state.edit, t = e.target.closest("[data-vm],[data-pk]");
  if (!ed || !t || t.disabled) return;
  if (t.hasAttribute("data-vm")) { pickVm(+t.getAttribute("data-vm")); return; }
  ed.pv = t.getAttribute("data-pk");
  ed.just = ed.pv;                       // 방금 누른 날: 동그라미가 톡 튀어나옴
  renderPop();
});
var pkSwipe = null;
$("pkCal").addEventListener("touchstart", function (e) { pkSwipe = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }, { passive: true });
$("pkCal").addEventListener("touchend", function (e) {
  if (!pkSwipe || !state.edit) return;
  var dx = e.changedTouches[0].clientX - pkSwipe.x, dy = e.changedTouches[0].clientY - pkSwipe.y;
  pkSwipe = null;
  if (Math.abs(dx) > 50 && Math.abs(dy) < 40) pickVm(state.edit.vm + (dx < 0 ? 1 : -1));
});

// ---------- 넓은 화면: 앱 위치 (왼쪽 -1 · 가운데 0 · 오른쪽 1) ----------
var POS_KEY = "timeline_pos", WIDE_MIN = 600;
var appPos = 0;
try { appPos = Math.max(-1, Math.min(1, parseInt(localStorage.getItem(POS_KEY), 10) || 0)); } catch (e) {}
function appShift() {
  var root = document.documentElement, mw = parseFloat(getComputedStyle(root).getPropertyValue("--maxw")) || 470, vw = root.clientWidth;
  return vw >= WIDE_MIN ? Math.round(appPos * Math.max(0, (vw - mw) / 2 - 8)) : 0;
}
function applyPos() {
  var root = document.documentElement, wide = root.clientWidth >= WIDE_MIN;
  root.classList.toggle("wide", wide);
  root.setAttribute("data-pos", wide ? appPos : 0);
  root.style.setProperty("--shift", appShift() + "px");
}
function movePos(d) {
  var n = Math.max(-1, Math.min(1, appPos + d));
  if (n === appPos) return;
  appPos = n;
  try { localStorage.setItem(POS_KEY, String(n)); } catch (e) {}
  applyPos();
}
function mvTap(el, d) {
  el.classList.add("tap"); setTimeout(function () { el.classList.remove("tap"); }, 180);
  el.blur(); movePos(d);
}
$("mvL").onclick = function () { mvTap(this, -1); };
$("mvR").onclick = function () { mvTap(this, 1); };
window.addEventListener("resize", applyPos);
applyPos();
// 앱 바깥 빈 곳을 옆으로 쓸어도 옮겨짐
(function () {
  var sx = null, sy = 0, st = 0;
  function outside(e) {
    if (!document.documentElement.classList.contains("wide") || document.querySelector(".sheetbg.open, .popbg.open")) return false;
    if (e.target.closest && e.target.closest(".mvh, header, .sheetbg, .popbg, .keybg")) return false;
    var r = $("main").getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right;
  }
  document.addEventListener("pointerdown", function (e) {
    sx = e.isPrimary && outside(e) ? e.clientX : null; sy = e.clientY; st = Date.now();
    if (sx != null && e.pointerType === "mouse") e.preventDefault();   // 마우스로 끌 때 글자가 선택되지 않게
  });
  document.addEventListener("pointercancel", function () { sx = null; });
  document.addEventListener("pointerup", function (e) {
    if (sx == null) return;
    var dx = e.clientX - sx, dy = e.clientY - sy; sx = null;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.8 && Date.now() - st < 900) movePos(dx > 0 ? 1 : -1);
  });
})();

// ---------- 시간 휠: 오전·오후 / 시(12,1~11) / 분(10분 단위 — 10분 단위가 아닌 시간이 있으면 그 분도 넣어 둠) ----------
//  · 시 · 분은 같은 묶음을 9번 이어 붙여 끝없이 돌고, 멈추면(160ms) 가운데 묶음으로 조용히 옮김
//  · 고른 줄은 줄이 아니라 안쪽 글자(span)만 키움 → 칸 폭을 넘지 않아 옆으로 밀리지 않음
var WH = 48;    // 휠 한 줄 높이 (CSS .wi 와 같게)
var WREP = 9;   // 끝없이 도는 칸의 묶음 반복 수
function wheelCols(cols) {
  $("pkWheel").innerHTML = '<div class="wsel"></div>' + cols.map(function (c) {
    if (c === ":") return '<div class="wsep">:</div>';
    var all = [], rep = c.loop ? WREP : 1;
    for (var r = 0; r < rep; r++) c.items.forEach(function (v, i) {
      all.push('<div class="wi" data-i="' + i + '" data-r="' + (r * c.items.length + i) + '"><span>' + v + "</span></div>");
    });
    return '<div class="wcol ' + c.n + '" data-w="' + c.n + '" data-n="' + c.items.length + '"' + (c.loop ? ' data-loop="1"' : "") + ">" + all.join("") + "</div>";
  }).join("");
  $("pkWheel").querySelectorAll(".wcol").forEach(function (c) {
    c.addEventListener("scroll", function () {
      if (!c._raf) c._raf = requestAnimationFrame(function () { c._raf = 0; markCol(c); if (state.edit && state.edit.pop === "du") { durEndTag(); durLock(); } if (state.edit && state.edit.pop === "et") { etMark(); etTag(); } });
      clearTimeout(c._end);
      c._end = setTimeout(function () { wrapCol(c); durSnap(); etSnap(); }, 160);
    }, { passive: true });
  });
}
// (v83) 진행 시간: 24시간이면 분 휠을 흐리게 하고, 멈추면 00분으로 돌려 놓음 (확인 누른 뒤 튕기지 않게)
function durLock() {
  var dm = colEl("dm"), dh = colEl("dh");
  if (dm && dh) dm.classList.toggle("lock", colIdx(dh) * 60 >= DUR_MAX);
}
function durSnap() {
  var ed = state.edit;
  if (!ed || ed.pop !== "du" || !colEl("dh") || durWheelRaw() <= DUR_MAX) return;
  var c = colEl("dm"), n = +c.getAttribute("data-n"), r = colRaw(c), i0 = Math.max(0, ed.wm.indexOf(0));
  c.scrollTo({ top: (r - r % n + i0) * WH, behavior: "smooth" });
}
// 진행 시간 창: 오른쪽 위에 끝나는 시각 (휠을 돌리면 같이 바뀜 · 다른 날로 넘어가면 날짜도)
function durEndTag() {
  var ed = state.edit;
  if (!ed || !ed.s || !colEl("dh")) return;
  var en = addMin(ed.s.key, ed.s.min, durWheelValue());
  $("popTag").innerHTML = (en.key !== ed.s.key ? ICON_NEXTNIGHT : ICON_STOP) + koTime(en.min);   // 진행 시간 창도 다음 날이면 날짜 대신 "달력 +" 표시
}
// (v156) 다음 날 표시: 보내 준 그림 그대로 — 분홍 칸 안 흰 달력, 오른쪽 아래 모서리가 열리며 "+" (날짜가 하루 더해짐)
var ICON_NEXTNIGHT = '<svg class="nxt" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-label="다음 날"><path d="M5.4 1.8v2.4M10.6 1.8v2.4M2.8 6.6h10.4"/><path d="M9 13.4H4.8a2 2 0 0 1-2-2V5.4a2 2 0 0 1 2-2h6.4a2 2 0 0 1 2 2v3.4"/><path d="M12.5 10.4v4.2M10.4 12.5h4.2"/></svg>';
// 종료 시간 휠: [시 (24시간 · 00 ~ 23)] : [분]
//  · 시 칸은 그 일정 날 00시부터 "시작 + 24시간" 까지 한 줄로 (끝없이 돌지 않음) · 아래로 갈수록 늦은 시각
//  · 시작 시각(또는 지금) 이전 · 24시간 넘는 시각은 회색 → 고를 수 없음 (멈추면 가장 가까운 고를 수 있는 시각으로 돌아감)
//  · 다음 날 시각은 숫자 왼쪽에 작은 "달력 +" 표시 (숫자 자리는 다른 줄과 같게 그대로)
//  · 값은 모두 "시작 날 0시부터 몇 분" (rel)
function etRange() {
  var ed = state.edit, nowRel = Math.floor((nowAbs() - keyMs(ed.s.key)) / 60000);
  return { lo: Math.max(ed.s.min, nowRel), hi: ed.s.min + DUR_MAX };   // 고를 수 있는 끝: lo 보다 늦고 hi 까지
}
function etOk(v, r) { r = r || etRange(); return v > r.lo && v <= r.hi; }
function etCur(ed) { return Math.round((keyMs(ed.e.key) - keyMs(ed.s.key)) / 864e5) * 1440 + ed.e.min; }
function buildEndWheel() {
  var ed = state.edit, r = etRange(), cur = etCur(ed), last = Math.floor(r.hi / 60), rows = [];
  for (var h = 0; h <= last; h++) {
    var hh = h % 24;
    rows.push((h >= 24 ? '<em class="wnd">' + ICON_NEXTNIGHT + "</em>" : "") + pad(hh));
  }
  var mins = ed.wm = minList(((cur % 60) + 60) % 60);
  wheelCols([{ n: "eh", items: rows }, ":", { n: "mi", items: mins.map(pad), loop: true }]);
  setCol("eh", Math.max(0, Math.min(last, Math.floor(cur / 60)))); setCol("mi", mins.indexOf(((cur % 60) + 60) % 60));
  etMark();
  if (!etOk(etVal(), r)) etSnap(true);
}
function etVal() { return colRaw(colEl("eh")) * 60 + state.edit.wm[colIdx(colEl("mi"))]; }
function etLen() { return etVal() - state.edit.s.min; }
// 회색 표시: 시 칸 = 그 시간 안에 고를 수 있는 분이 하나도 없으면 / 분 칸 = 지금 고른 시간에서 안 되는 분
function etMark() {
  var ed = state.edit, eh = colEl("eh"), mi = colEl("mi");
  if (!ed || !eh || !mi) return;
  var r = etRange(), wm = ed.wm, h0 = colRaw(eh);
  [].forEach.call(eh.children, function (el, h) {
    el.classList.toggle("dis", !wm.some(function (m) { return etOk(h * 60 + m, r); }));
  });
  var mid = eh.children[24] && eh.children[24].querySelector(".wnd");
  if (mid) mid.style.visibility = wm[colIdx(mi)] === 0 ? "hidden" : "";      // 00:00 정각 = 그날의 끝 → 다음 날 표시 안 함
  [].forEach.call(mi.children, function (el) { el.classList.toggle("dis", !etOk(h0 * 60 + wm[+el.getAttribute("data-i")], r)); });
}
// 고를 수 없는 곳에서 멈추면 → 가장 가까운 고를 수 있는 시각으로 (같은 시간 안 → 없으면 처음 / 마지막 시각)
function etSnap(now) {
  var ed = state.edit;
  if (!ed || ed.pop !== "et" || !colEl("eh")) return;
  var r = etRange(), v = etVal();
  if (etOk(v, r)) return;
  var wm = ed.wm, h = colRaw(colEl("eh")), best = null;
  wm.forEach(function (m) { var x = h * 60 + m; if (etOk(x, r) && (best === null || Math.abs(x - v) < Math.abs(best - v))) best = x; });
  if (best === null) {                                         // 그 시간 전체가 안 됨 → 처음(이른 쪽) / 마지막(늦은 쪽)
    var all = [];
    for (var hh = 0; hh <= Math.floor(r.hi / 60); hh++) wm.forEach(function (m) { if (etOk(hh * 60 + m, r)) all.push(hh * 60 + m); });
    if (!all.length) return;
    best = v <= r.lo ? all[0] : all[all.length - 1];
  }
  var eh = colEl("eh"), mi = colEl("mi"), n = +mi.getAttribute("data-n"), mr = colRaw(mi), mIdx = wm.indexOf(best % 60);
  var mTo = mr - (mr % n) + mIdx;
  if (now) { eh.scrollTop = Math.floor(best / 60) * WH; mi.scrollTop = mTo * WH; markCol(eh); markCol(mi); }
  else { eh.scrollTo({ top: Math.floor(best / 60) * WH, behavior: "smooth" }); mi.scrollTo({ top: mTo * WH, behavior: "smooth" }); }
  vib(6);
}
// 종료 시간 창 오른쪽 위: 진행 시간 (다음 날로 넘어가면 그 날짜도)
function etTag() {
  var ed = state.edit;
  if (!ed || !ed.s || !colEl("eh")) return;
  var v = etVal();
  if (!etOk(v)) { $("popTag").innerHTML = '<span class="pt-dim">고를 수 없는 시간</span>'; return; }
  var len = v - ed.s.min;
  $("popTag").innerHTML = (v > 1440 ? ICON_NEXTNIGHT : "") + esc(lenText(len).trim());   // 다음 날로 넘어가면 (00:00 정각은 그날의 끝이라 빼고) "달력 +" 표시 — 휠과 같은 기준
}
// 분 목록: 10분 단위 (10분 단위가 아닌 시간이 이미 있으면 그 분도 넣어 둠)
function minList(m) {
  var mins = [];
  for (var i = 0; i < 60; i += 10) mins.push(i);
  if (mins.indexOf(m) < 0) { mins.push(m); mins.sort(function (a, b) { return a - b; }); }
  return mins;
}
function buildWheel(t) {
  var hrs = [12]; for (var j = 1; j < 12; j++) hrs.push(j);
  var mins = state.edit.wm = minList(t % 60);
  wheelCols([{ n: "ap", items: ["오전", "오후"] }, { n: "hr", items: hrs, loop: true }, ":", { n: "mi", items: mins.map(pad), loop: true }]);
  var h = Math.floor(t / 60);
  setCol("ap", h >= 12 ? 1 : 0); setCol("hr", h % 12); setCol("mi", mins.indexOf(t % 60));
}
function wheelValue() { return (colIdx(colEl("ap")) * 12 + colIdx(colEl("hr"))) * 60 + state.edit.wm[colIdx(colEl("mi"))]; }
// 지속시간 휠: 시간(0~48) / 분(10분 단위)
var DUR_MAX_H = 24, DUR_MAX = 1440;                              // 진행 시간은 최대 24시간
function buildDurWheel(len) {
  var hrs = []; for (var j = 0; j <= Math.max(DUR_MAX_H, Math.floor(Math.min(len, DUR_MAX) / 60)); j++) hrs.push(j + "시간");
  len = Math.min(len, DUR_MAX);
  var mins = state.edit.wm = minList(len % 60);
  wheelCols([{ n: "dh", items: hrs }, { n: "dm", items: mins.map(function (m) { return pad(m) + "분"; }), loop: true }]);
  setCol("dh", Math.floor(len / 60)); setCol("dm", mins.indexOf(len % 60));
  durLock();
}
function durWheelValue() { return Math.min(DUR_MAX, colIdx(colEl("dh")) * 60 + state.edit.wm[colIdx(colEl("dm"))]); }
function durWheelRaw() { return colIdx(colEl("dh")) * 60 + state.edit.wm[colIdx(colEl("dm"))]; }
function colEl(name) { return $("pkWheel").querySelector('[data-w="' + name + '"]'); }
function colRaw(c) { return Math.max(0, Math.min(c.children.length - 1, Math.round(c.scrollTop / WH))); }   // 줄 번호 (반복 포함)
function colIdx(c) { return colRaw(c) % (+c.getAttribute("data-n")); }                                     // 실제 값 번호
function setCol(name, i) {
  var c = colEl(name), n = +c.getAttribute("data-n"), raw = c.hasAttribute("data-loop") ? Math.floor(WREP / 2) * n + i : i;
  c.scrollTop = raw * WH;
  markCol(c, raw);
}
function markCol(c, raw) {
  if (raw == null) raw = colRaw(c);
  [].forEach.call(c.children, function (el, j) { el.classList.toggle("on", j === raw); });
}
// 멈춘 뒤 끝 쪽 묶음이면 같은 숫자가 있는 가운데 묶음으로 조용히 옮김 (보이는 모습은 그대로)
function wrapCol(c) {
  if (!c.hasAttribute("data-loop") || !c.isConnected) return;
  var n = +c.getAttribute("data-n"), raw = colRaw(c), mid = Math.floor(WREP / 2);
  if (Math.floor(raw / n) === mid || Math.abs(c.scrollTop - raw * WH) > 1) return;
  var to = mid * n + raw % n;
  c.style.scrollSnapType = "none";
  c.scrollTop = to * WH;
  c.style.scrollSnapType = "";
  markCol(c, to);
}
$("pkWheel").addEventListener("click", function (e) {
  var it = e.target.closest(".wi");
  if (it && it.classList.contains("dis")) { vib(6); return; }
  if (it) it.parentNode.scrollTo({ top: +it.getAttribute("data-r") * WH, behavior: "smooth" });
});

function closeSheet() {
  var bg = $("sheetbg"), sh = bg.querySelector(".sheet"), ed = state.edit;
  $("popbg").classList.remove("open");
  // 카드에서 펼쳐진 창은 그 카드 자리로 다시 접히며 닫힘 (카드가 없으면 살짝 내려가며 사라짐)
  if (bg.classList.contains("flip") && bg.classList.contains("open")) foldTo(ed && ed.id ? document.querySelector('#main [data-edit="' + ed.id + '"]') : null, bg, sh);
  bg.classList.remove("open");
  state.edit = null;
  lockScroll(false);
}

// ---------- 일정 수정 창: 카드에서 촥 펼쳐지기 / 접히기 ----------
//  · 창은 원래 자리(화면 아래)에 그대로 두고, 처음엔 카드 크기 · 위치만큼만 보이게 잘라 둔 뒤(clip-path) 한 번에 펼침
//  · 바탕색도 카드 색 → 흰색으로, 안의 내용은 펼쳐지는 중간부터 나타남
var SHEET_STILL = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
function sheetAnimStop(sh) {
  if (sh.getAnimations) sh.getAnimations({ subtree: true }).forEach(function (a) { a.cancel(); });
  var bg = sh.parentNode;
  if (bg.classList.contains("flip") && !bg.classList.contains("open")) {   // 접히던 중이었으면 원래 상태로
    // 뒤 어두운 막이 잠깐 다시 진해졌다 사라지며 깜빡이지 않게: 전환 효과 없이 바로 숨은 상태로
    sh.style.transition = bg.style.transition = "none";
    bg.classList.remove("flip");
    void bg.offsetWidth;
    sh.style.transition = bg.style.transition = "";
  }
}
// 열기 (0.4초): 누른 카드 크기 · 자리에서 창 크기로 한 번에 쫙 커지며 펼쳐짐 (끝에서 아주 살짝 지나쳤다 돌아옴)
//  · 카드 색 막이 덮여 있다가 걷히고, 안의 내용은 위에서부터 차례로 나타남 / 카드는 창이 열려 있는 동안 숨김
//  · 위치 · 크기(transform)와 투명도만 움직임 → 휴대폰에서도 버벅이지 않음
var flipSrc = null;
function cardFrom(src, sh) {
  var card = src.querySelector(".evcard") || src, r = card.getBoundingClientRect(), s = sh.getBoundingClientRect();
  var col = getComputedStyle(card).backgroundColor;
  if (!col || col === "rgba(0, 0, 0, 0)" || col === "transparent") col = getComputedStyle(document.querySelector("main")).getPropertyValue("--soft").trim() || "#ffeef2";
  return {
    t: "translate(" + (r.left - s.left).toFixed(1) + "px, " + (r.top - s.top).toFixed(1) + "px) scale(" +
      Math.max(.05, r.width / s.width).toFixed(4) + ", " + Math.max(.04, r.height / s.height).toFixed(4) + ")",
    col: col
  };
}
function sheetKids(sh) { return [].filter.call(sh.children, function (c) { return !c.classList.contains("sheet-tint"); }); }
function unfoldFrom(src, bg, sh) {
  if (SHEET_STILL || !sh.animate) return false;
  bg.classList.add("flip", "open");                          // 창은 바로 제자리 (아래에서 올라오지 않음)
  var f = cardFrom(src, sh), tint = sh.querySelector(".sheet-tint");
  sh.style.transformOrigin = "0 0";
  sh.animate([{ transform: f.t }, { transform: "none" }], { duration: 400, easing: "cubic-bezier(.2, .9, .3, 1.04)" });
  tint.style.background = f.col;
  tint.animate([{ opacity: 1 }, { opacity: 1, offset: .3 }, { opacity: 0 }], { duration: 400, easing: "ease-out", fill: "forwards" });
  sheetKids(sh).forEach(function (c, i) {
    c.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }],
      { duration: 240, delay: 150 + i * 28, easing: "cubic-bezier(.2, .8, .2, 1)", fill: "backwards" });
  });
  flipSrc = src;
  src.style.visibility = "hidden";
  return true;
}
// 닫기: 거꾸로 — 창이 카드 자리 · 크기로 쏙 줄어들며 카드 색으로 (카드가 없으면 살짝 내려가며 사라짐)
function foldTo(src, bg, sh) {
  var hidden = flipSrc; flipSrc = null;
  function show() { if (hidden) hidden.style.visibility = ""; if (src) src.style.visibility = ""; }
  if (!sh.animate) { show(); return; }
  var tint = sh.querySelector(".sheet-tint"), a;
  if (src) {
    src.style.visibility = "hidden";
    var f = cardFrom(src, sh);
    a = sh.animate([{ transform: "none" }, { transform: f.t }], { duration: 280, easing: "cubic-bezier(.5, 0, .3, 1)", fill: "forwards" });
    tint.style.background = f.col;
    tint.animate([{ opacity: 0 }, { opacity: 1, offset: .6 }, { opacity: 1 }], { duration: 280, fill: "forwards" });
  } else a = sh.animate([{ transform: "none", opacity: 1 }, { transform: "translateY(40px)", opacity: 0 }], { duration: 260, easing: "ease-in", fill: "forwards" });
  sheetKids(sh).forEach(function (c) { c.animate([{ opacity: 1 }, { opacity: 0, offset: .4 }, { opacity: 0 }], { duration: 280, fill: "forwards" }); });
  a.onfinish = function () { show(); if (!bg.classList.contains("open")) sheetAnimStop(sh); };
}
function setBusy(b) { if (state.edit) state.edit.busy = b; updateSaveState(); }

$("edClose").onclick = closeSheet;
// ---------- 일정 · 메모 창: 아래로 끌어내려 닫기 (X 와 같음) ----------
//  · 창 어디든 손가락으로 아래로 끌면 따라 내려옴 → 많이 내리거나 빠르게 튕기면 닫히고, 조금만 내리면 제자리로
//  · 진행 시간 손잡이 · 위로 스크롤할 내용이 남은 곳 · 글 칸을 꾹 눌러 고르는 중에는 움직이지 않음
[["sheetbg", closeSheet], ["memobg", closeMemo]].forEach(function (x) {
  var bg = $(x[0]), sh = bg.querySelector(".sheet"), box = bg.querySelector(".edsrc"), d = null;
  function move(y, ease) {
    [sh, box].forEach(function (el) { if (el) { el.style.transition = ease ? "transform .24s cubic-bezier(.2, .8, .2, 1)" : "none"; el.style.transform = y ? "translateY(" + y.toFixed(1) + "px)" : "none"; } });
  }
  function clear() { [sh, box].forEach(function (el) { if (el) el.style.transition = el.style.transform = ""; }); }
  function scrolled(el) { for (; el && el !== bg; el = el.parentNode) if (el.scrollTop > 0) return true; return false; }
  sh.addEventListener("touchstart", function (e) {
    if (d && d.on) back();
    d = null;
    if (e.touches.length !== 1 || !bg.classList.contains("open") || e.target.closest(".ex-slider") || scrolled(e.target)) return;
    var t = e.touches[0]; clearTimeout(sh._t); d = { x: t.clientX, y: t.clientY, at: Date.now(), on: false, txt: /^(INPUT|TEXTAREA)$/.test(e.target.tagName), v: 0 };
  }, { passive: true });
  sh.addEventListener("touchmove", function (e) {
    if (!d) return;
    if (e.touches.length !== 1) { end(true); return; }
    var t = e.touches[0], dx = t.clientX - d.x, dy = t.clientY - d.y, now = Date.now();
    if (!d.on) {
      if (d.txt && now - d.at > 350) { d = null; return; }
      if (dy < 0 || Math.abs(dx) > Math.max(6, dy)) { if (Math.hypot(dx, dy) > 6) d = null; return; }
      if (e.cancelable && dy > 0) e.preventDefault();            // 아이폰: 처음부터 막아야 창이 튕기듯 스크롤되지 않음
      if (dy < 8) return;
      d.on = true; d.y += 8; dy -= 8; d.ly = t.clientY; d.lt = now;
    }
    if (e.cancelable) e.preventDefault();
    if (now > d.lt) { var v1 = (t.clientY - d.ly) / (now - d.lt); d.v = d.v ? (d.v + v1) / 2 : v1; d.ly = t.clientY; d.lt = now; }
    d.dy = Math.max(0, dy); move(d.dy);
  }, { passive: false });
  function back() { move(0, true); sh._t = setTimeout(clear, 260); }
  function end(cancel) {
    var o = d; d = null; if (!o || !o.on) return;
    if (cancel || !(o.dy > 110 || (o.dy > 24 && o.v > .55 && Date.now() - o.lt < 120))) { back(); return; }
    if (document.activeElement && sh.contains(document.activeElement)) document.activeElement.blur();
    if (bg.classList.contains("flip")) {                         // 카드로 접히지 않고 그대로 내려감
      sh.getAnimations && sh.getAnimations({ subtree: true }).forEach(function (a) { a.cancel(); });
      bg.classList.remove("flip"); if (flipSrc) { flipSrc.style.visibility = ""; flipSrc = null; }
    }
    [sh, box].forEach(function (el) { if (el) el.style.transition = ""; });
    void sh.offsetWidth;
    x[1]();                                                      // 닫기 → 지금 자리에서 화면 아래로 이어서 내려감
    if (box) box.style.transform = "translateY(" + (o.dy + sh.offsetHeight) + "px)";
    sh.style.transform = "";
    sh._t = setTimeout(clear, 320);
  }
  sh.addEventListener("touchend", function () { end(false); });
  sh.addEventListener("touchcancel", function () { end(true); });
});
$("sheetbg").addEventListener("click", function (e) {
  if (e.target !== $("sheetbg")) return;
  closeSheet();
});
$("edSave").onclick = function () { if (!this.disabled) submit(state.edit.mode); };

// =============================================================
// 티켓 뜯기 = 삭제 (딕스 사이트의 공지 뜯기와 같은 방식) — 날짜 화면의 시간표 · 요약 화면에서 일정(메모지)을 바로 뜯음
//  · 휴대폰: 티켓 하나를 두 손가락으로 잡고 좌우로 벌림 (한 손가락 옆으로 밀기는 날짜 넘기기라 겹치지 않음)
//  · PC: 점선 위쪽을 누르고 아래로 그음 (메모지는 가운데)
//  · 손을 따라 점선이 위에서부터 고르게 뜯기고 흰 종이 조각이 조금 떨어짐 → 끝까지 가면 두 쪽이 떨어지며 삭제(수정 대기) · 중간에 놓으면 다시 붙음
// =============================================================
var TEAR_SPREAD = 70;                                          // 끝까지 뜯는 데 필요한 거리(px)
(function () {
  var t = null, two = null, cutm = null, noClick = 0, main = $("main");
  function can() { return state.all && state.view !== "TIMELINE" && !state.calOpen && !state.edit && !state.memo && !state.kv && !state.killing && !document.body.hasAttribute("data-lock"); }
  function perf(el, r) { return el.classList.contains("memo") || el.classList.contains("narrow") ? r.width / 2 : (parseFloat(getComputedStyle(el).getPropertyValue("--gut")) || 68) + 6; }   // 뜯기는 자리 (왼쪽에서)
  function find(pts) {                                           // 점들이 모두 들어 있는 티켓 (낮은 칸은 위아래로 조금 너그럽게)
    var best = null, bd = 1e9;
    main.querySelectorAll("[data-edit], .memo:not(.empty)").forEach(function (el) {
      if (el.closest(".day-ghost")) return;
      var r = el.getBoundingClientRect(), pad = r.height < 44 ? 10 : 2;
      if (!pts.every(function (p) { return p.clientX >= r.left && p.clientX <= r.right && p.clientY >= r.top - pad && p.clientY <= r.bottom + pad; })) return;
      var d = Math.abs((r.top + r.bottom) / 2 - pts[0].clientY); if (d < bd) { bd = d; best = el; }
    });
    return best;
  }
  function okTo(el) {                                            // 지울 수 있는 것만
    if (state.flushing) { toast("저장 중이에요. 잠시 후 다시 해 주세요"); return false; }
    if (el.classList.contains("memo")) return true;
    var e = evOf(el); if (!e) return false;
    if (evLocked(e)) { toast("종료된 일정입니다."); return false; }
    return true;
  }
  function evOf(el) { var id = Number(el.getAttribute("data-edit")); return state.all.sched.filter(function (x) { return x.id === id; })[0]; }
  function build(el) {
    var r = el.getBoundingClientRect(), W = el.offsetWidth, H = el.offsetHeight, X = perf(el, { width: W });
    var x0 = (r.left + r.right) / 2 - W / 2, y0 = (r.top + r.bottom) / 2 - H / 2;
    t = { ev: el, W: W, H: H, X: X, q: 0, bit: 0, zz: [] };
    for (var y = -6, k = 0; y < H + 6; k++, y += 2.5) t.zz.push([k % 2 ? .9 : -.9, y]);   // 고른 톱니 (점선 자국)
    t.w = document.createElement("div"); t.w.id = "edSrc"; t.w.className = "edsrc tkfall"; t.w.setAttribute("aria-hidden", "true");   // 일정 모양 규칙(#edSrc …)이 그대로 먹게 같은 이름의 칸
    t.lay = document.createElement("div"); t.lay.className = "tklay"; t.lay.style.cssText = "left:" + x0 + "px;top:" + y0 + "px;width:" + W + "px;height:" + H + "px";
    t.h = [0, 1].map(function () {
      var h = document.createElement("div"), c = document.createElement("div"), n = el.cloneNode(true), st = n.style;
      h.className = "tkhalf"; c.className = "tkclip"; n.removeAttribute("data-edit"); n.removeAttribute("data-memo");
      st.margin = "0"; st.position = "absolute"; st.left = st.top = "0"; st.right = "auto"; st.width = W + "px"; st.height = H + "px";
      if (el.classList.contains("memo")) memoArt(n, W, H);
      c.appendChild(n); h.appendChild(c);
      h.insertAdjacentHTML("beforeend", '<svg class="tkedge" width="' + W + '" height="' + H + '"><path/></svg>');
      t.lay.appendChild(h);
      return { el: h, clip: c, edge: h.querySelector(".tkedge path") };
    });
    if (el.querySelector(".pin")) {                              // 메모지의 핀은 갈라지지 않고 통째로
      t.pin = el.cloneNode(true); t.pin.className += " tkpin"; t.pin.removeAttribute("data-memo");
      t.pin.style.cssText += ";margin:0;position:absolute;left:0;top:0;width:" + W + "px;height:" + H + "px"; t.lay.appendChild(t.pin);
    }
    t.w.appendChild(t.lay); document.body.appendChild(t.w); el.style.visibility = "hidden";
    state.killing = true;                                        // 뜯는 동안 자동 갱신이 화면을 다시 그리지 않음
    paint(0);
  }
  // 뜯는 동안의 메모지: 테두리 그림(border-image) 대신 한 장짜리 그림 → 기울어질 때 조각 사이로 줄이 비치지 않음
  function memoArt(n, W, H) {
    var dn = n.classList.contains("done"), c = dn ? ["#633159", "#4f2849", "#7d4274"] : ["#ffeaf3", "#f4c9dc", "#fff6fa"], id = "mg" + (memoArt.n = (memoArt.n || 0) + 1);
    function o(i, k) { return "M" + [[i + k, i], [W - i - k, i], [W - i, i + k], [W - i, H - i - k], [W - i - k, H - i], [i + k, H - i], [i, H - i - k], [i, i + k]].map(function (p) { return p.join(" "); }).join("L") + "Z"; }
    n.classList.add("tkmemo");
    n.insertAdjacentHTML("afterbegin", '<svg class="tkart" width="' + W + '" height="' + H + '"><linearGradient id="' + id + '" x1="0" x2="0" y1="0" y2="1"><stop stop-color="' + c[0] + '"/><stop offset="1" stop-color="' + c[1] + '"/></linearGradient>' +
      '<path d="' + o(0, 8) + '" transform="translate(0 2)" fill="#2b0a26" stroke="#2b0a26" stroke-width="3" opacity=".6"/><path d="' + o(0, 8) + '" fill="#2b0a26" stroke="#2b0a26" stroke-width="3"/>' +
      '<path d="' + o(.6, 7.7) + '" fill="url(#' + id + ')" stroke="' + c[2] + '" stroke-width="1.2"/>' + (n.classList.contains("unsaved") ? '<path d="' + o(5, 5) + '" fill="none" stroke="#d8709f" stroke-width="1.3" stroke-dasharray="4 3"/>' : "") + "</svg>");
  }
  function paint(q) {                                            // q = 뜯긴 정도 (0 ~ 1, 위에서부터)
    var X = t.X, H = t.H, W = t.W, yq = H * q, cp = [], P = 30;
    if (q) t.zz.forEach(function (z) { if (z[1] < yq || q >= 1) cp.push([X + z[0], z[1]]); }); else cp.push([X, -8]);
    if (q < 1) cp.push([X, yq]);
    cp.push([X, H + 8]);
    var line = cp.map(function (p) { return p[0].toFixed(1) + "px " + p[1].toFixed(1) + "px"; });
    var d = cp.filter(function (p) { return p[1] >= 5 && p[1] <= Math.min(yq, H - 5); }).map(function (p) { return p[0].toFixed(1) + " " + Math.max(0, p[1]).toFixed(1); }).join("L");
    var a = q ? Math.min(5, (3 + 9 * q) / yq * 57.3) : 0, sh = q * 1.2;   // 위쪽 틈이 3 → 12px 로 벌어짐 (긴 일정도 같은 틈)
    t.h.forEach(function (h, i) {
      var e = (i ? W + P : -P) + "px ";
      h.clip.style.clipPath = h.clip.style.webkitClipPath = "polygon(" + e + "-8px," + line.join(",") + "," + e + (H + 8) + "px)";
      h.edge.setAttribute("d", q && d ? "M" + d : "");
      h.el.style.transformOrigin = X + "px " + yq + "px";
      h.el.style.transform = "translateX(" + (i ? sh : -sh).toFixed(2) + "px) rotate(" + (i ? a * .4 : -a * .6).toFixed(2) + "deg)";
    });
  }
  function rip(q) {
    var was = t.q; t.q = q; paint(q);
    var b = Math.floor(q * 8 + .001); if (b <= t.bit) return;    // 여덟 칸마다 톡 · 흰 조각 조금
    t.bit = b; vib(b >= 8 ? 20 : 7);
    var top = t.lay.getBoundingClientRect(), x = top.left + t.X;
    if (hasFx() && FX.scraps) { if (b >= 8) FX.scraps(x, top.top, top.top + t.H, 14); else FX.scraps(x, top.top + t.H * was, top.top + t.H * q, 2); }
  }
  function reset() {                                             // 그만둠: 다시 붙음
    var o = t; t = null; if (!o) return;
    o.h.forEach(function (h) { h.el.style.transition = "transform .18s ease-out"; h.el.style.transform = "none"; });
    setTimeout(function () { o.w.remove(); o.ev.style.visibility = ""; state.killing = false; drawPending(); }, o.q ? 180 : 0);
  }
  function pull(p) {                                             // p = 뜯은 정도 (0 ~ 1)
    if (p >= 1) { finish(); return; }
    rip(Math.max(0, p - .06) / .94);                             // 처음 살짝 움직인 건 아직 안 뜯음
  }
  function finish() {
    var o = t; t = null; two = cutm = null; noClick = Date.now() + 900;
    var blk = document.createElement("div"); blk.className = "delblock"; document.body.appendChild(blk);   // 떨어지는 동안은 눌러도 아무 일 없음
    var q0 = o.q, t0 = performance.now(), ms = SHEET_STILL ? 0 : 60 + (1 - q0) * 160;
    (function next() {                                           // 남은 점선은 한 번에 주르륵
      var k = ms ? Math.min(1, (performance.now() - t0) / ms) : 1;
      t = o; rip(q0 + (1 - q0) * k); t = null;
      if (k < 1) { setTimeout(next, 16); return; }
      drop(o);
      setTimeout(function () { blk.remove(); state.killing = false; remove(o.ev); drawPending(); }, SHEET_STILL ? 0 : 620);
    })();
  }
  function drop(o) {                                             // 깔끔하게 양옆으로 떨어진 뒤, 두 쪽이 차례로 내려가며 옅어짐
    if (SHEET_STILL || !o.lay.animate) { o.w.remove(); return; }
    o.h.forEach(function (h, i) {
      var b = h.el.style.transform, s = i ? 1 : -1;
      h.el.animate([
        { transform: b, opacity: 1, easing: "cubic-bezier(.2, .8, .3, 1)" },
        { transform: "translate(" + s * (i ? 7 : 9) + "px,0) rotate(" + (i ? 1 : -2) + "deg)", opacity: 1, offset: .24, easing: "cubic-bezier(.5, 0, .9, .6)" },
        { transform: "translate(" + s * (i ? 9 : 13) + "px,62px) rotate(" + (i ? 2.2 : -5) + "deg)", opacity: 1, offset: .68, easing: "linear" },
        { transform: "translate(" + s * (i ? 12 : 18) + "px,170px) rotate(" + (i ? 4 : -9) + "deg)", opacity: 0 }
      ], { duration: 620, delay: i ? 70 : 0, fill: "both" });
    });
    if (o.pin) o.pin.animate([{ transform: o.pin.style.transform, opacity: 1 }, { translate: "0 120px", opacity: 0 }], { duration: 480, delay: 120, easing: "cubic-bezier(.5, 0, .9, .6)", fill: "both" });
    setTimeout(function () { o.w.remove(); }, 720);
  }
  function remove(el) {                                          // 바로 시트에 쓰지 않고 "수정 대기"에 담음 (저장 전에는 취소할 수 있음)
    if (el.classList.contains("memo")) { state.memo = { date: state.view, slot: Number(el.getAttribute("data-memo")) }; saveMemoText(""); return; }
    var e = evOf(el); if (!e) { renderPage(); return; }
    var old = { date: e.date, name: e.name, start: e.start, dur: e.dur, mark: e.mark || "" };
    qEv({ mode: "delete", id: e.id, old: old, date: e.date, name: e.name, start: e.start, dur: e.dur, mark: old.mark });
    schedRev++;
    refreshView();
    toast("수정 대기 추가 · " + (e.name || "일정") + " 삭제 (" + state.q.length + "건)");
  }
  // 휴대폰: 두 손가락
  function gap(e) { return Math.abs(e.touches[0].clientX - e.touches[1].clientX); }
  main.addEventListener("touchstart", function (e) {
    if (e.touches.length !== 2) { if (two) { two = null; reset(); } return; }
    if (t || !can()) return;
    var el = find([e.touches[0], e.touches[1]]); if (!el) return;
    pressCancel();                                               // 메모 꾹 누르기는 취소
    if (e.cancelable) e.preventDefault();
    if (!okTo(el)) return;
    build(el); two = { d: gap(e) };
  }, { passive: false });
  document.addEventListener("touchmove", function (e) {
    if (!two || !t) return;
    if (e.cancelable) e.preventDefault();
    if (e.touches.length === 2) pull(Math.max(0, gap(e) - two.d) / TEAR_SPREAD);
  }, { passive: false });
  function tEnd() { noClick = Math.max(noClick, two ? Date.now() + 350 : 0); if (two) { two = null; reset(); } }
  document.addEventListener("touchend", tEnd); document.addEventListener("touchcancel", tEnd);
  // PC: 점선 위쪽을 누르고 아래로 긋기
  function zone(e) {
    if (e.pointerType !== "mouse" || !can()) return null;
    var el = find([e]); if (!el) return null;
    var r = el.getBoundingClientRect();
    return Math.abs(e.clientX - r.left - perf(el, r)) < 9 && e.clientY - r.top < Math.max(14, Math.min(40, r.height * .4)) ? el : null;
  }
  main.addEventListener("pointerdown", function (e) {
    if (e.button || t) return;
    var el = zone(e); if (!el) return;
    e.preventDefault(); pressCancel();
    if (!okTo(el)) { noClick = Date.now() + 350; return; }
    cutm = { x: e.clientX, y: e.clientY, len: 0, id: e.pointerId }; build(el);
    cutm.len = Math.max(26, Math.min(t.H * .85, 120));           // 아주 긴 일정도 120px 만 그으면 됨
  });
  main.addEventListener("mousedown", function (e) { if (cutm) e.stopPropagation(); }, true);
  document.addEventListener("pointermove", function (e) {
    if (!cutm) { if (e.pointerType === "mouse") main.classList.toggle("cutcur", !e.buttons && !!zone(e)); return; }
    if (e.pointerId !== cutm.id || !t) return;
    if (Math.abs(e.clientX - cutm.x) > 40) { cutm = null; noClick = Date.now() + 1500; reset(); return; }   // 옆으로 벗어나면 그만
    pull(Math.max(0, e.clientY - cutm.y) / cutm.len);
  });
  function mEnd() { if (!cutm) return; var moved = t && t.q; cutm = null; if (moved) noClick = Date.now() + 350; reset(); }
  document.addEventListener("pointerup", mEnd); document.addEventListener("pointercancel", mEnd);
  main.addEventListener("click", function (e) { if (Date.now() < noClick) { e.stopPropagation(); e.preventDefault(); } }, true);   // 뜯다 놓은 손가락이 일정을 누른 것으로 되지 않게
})();

// 키보드의 "이동"(Enter): 저장하지 않고 키보드만 닫음 (저장은 저장 버튼으로만)
$("edName").addEventListener("keydown", function (e) { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); $("edName").blur(); } });
$("edName").addEventListener("input", updateSaveState);

function submit(mode) {
  var ed = state.edit;
  if (!ed) return;
  var name = $("edName").value.trim();
  // 시트에 저장되는 시각: UNTIL 이면 종료 칸의 시각, 아니면 시작 칸의 시각 (예전과 같은 형식)
  var st = ed.kind === "out" ? readEnd() : readStart();
  if (mode !== "delete") {
    if (!name) { toast("일정 명칭을 입력해 주세요"); return; }
    if (!st) { toast(ed.kind === "out" ? "종료 날짜와 시간을 골라 주세요" : "시작 날짜와 시간을 골라 주세요"); return; }
    if (ed.kind === "norm" && !(ed.len > 0)) { toast("종료 시간을 확인해 주세요"); return; }
  }
  // 창을 열어 둔 사이에 일정이 끝났으면 수정 · 삭제 불가
  if (mode === "edit" || mode === "delete") {
    var orig = state.all.sched.filter(function (x) { return x.id === ed.id; })[0];
    if (orig && evLocked(orig)) { toast("종료된 일정입니다."); closeSheet(); renderPage(); return; }
  }
  // 지난 시간이 들어간 일정은 저장 불가 (진행 중인 일정은 원래 시작까지 허용)
  if (mode !== "delete") {
    var terr = timeErr(ed, st, ed.len);
    if (terr) { toast(terr); return; }
  }
  // 지속시간 칸: 보통 일정은 길이 표기, FROM/UNTIL 은 원래 적혀 있던 표기를 그대로 (바꿨으면 새 표기)
  var dur = ed.kind === "norm" ? fmtDur(ed.len) : (kindOf(ed.dur0) === ed.kind ? ed.dur0 : kindLabel(ed.kind));
  if (mode !== "delete") {
    var hit = findOverlap(st.key, st.min, dur, ed.id || 0);
    if (hit) { toast("겹치는 일정: " + hit); return; }
  }
  var req = {
    mode: mode, id: ed.id || 0, old: ed.old || null,
    date: st ? st.key : ed.date, name: name, start: st ? st.min : ed.start, dur: dur,
    mark: ed.kind === "norm" ? (ed.mark || "") : ""
  };
  // (v154) 바로 시트에 쓰지 않고 "수정 대기"에 담음 → 화면에는 바로 보이고, 아래 저장 막대의 [저장]으로 한 번에 시트에 반영
  qEv(req);
  schedRev++;
  closeSheet();
  refreshView();
  toast("수정 대기 추가 · " + (req.name || (req.old && req.old.name) || "일정") + " " + (mode === "delete" ? "삭제" : mode === "add" ? "추가" : "수정") + " (" + state.q.length + "건)");
}

// [시작, 끝) 이 1분이라도 겹치면 그 일정 이름을 돌려줌 (FROM/UNTIL 은 1분짜리)
function spanOf(key, start, dur) {
  var len = kindOf(dur) === "norm" ? durMin(dur) : 1;
  var s0 = keyMs(key) + start * 60000;
  return { s: s0, e: s0 + len * 60000 };
}
function findOverlap(key, start, dur, skipId) {
  var me = spanOf(key, start, dur), hit = "";
  state.all.sched.some(function (x) {
    if (x.id === skipId || x.noTime) return false;
    var o = spanOf(x.date, x.start, x.dur);
    if (o.s < me.e && me.s < o.e) { hit = x.name + " (" + fmtMinAmPm(x.start) + ")"; return true; }
    return false;
  });
  return hit;
}

// ---------- 메모 편집 ----------
function openMemo(slot) {
  if (state.flushing) { toast("저장 중이에요. 잠시 후 다시 눌러 주세요"); return; }
  var m = state.all.memos.filter(function (x) { return x.date === state.view && x.slot === slot; })[0];
  state.memo = { date: state.view, slot: slot };
  var mp = dateParts(keyMs(state.view));
  state.memo.text0 = m ? m.text : "";
  $("mmTitle").textContent = m ? "메모 수정" : "메모 추가";
  $("mmSub").textContent = mp.y + ". " + mp.m + ". " + mp.d;
  $("mmSs").innerHTML = m ? "&nbsp;메모 수정 중.." : "";
  fixDigits($("mmSub").parentNode);
  $("mmText").value = state.memo.text0;
  setMemoBusy(false);
  $("memobg").classList.add("open");
  lockScroll(true);
}
function closeMemo() { $("memobg").classList.remove("open"); state.memo = null; lockScroll(false); }
function setMemoBusy(b) { if (state.memo) state.memo.busy = b; updateMemoSave(); }
// 메모: 내용이 처음과 같으면 저장 버튼을 끔 (새 메모는 빈칸이면 끔)
function updateMemoSave() {
  var mm = state.memo;
  if (!mm) return;
  $("mmSave").disabled = !!mm.busy || $("mmText").value.replace(/\s+$/, "") === mm.text0.replace(/\s+$/, "");
}
$("mmText").addEventListener("input", updateMemoSave);
$("mmClose").onclick = closeMemo;
$("memobg").addEventListener("click", function (e) { if (e.target === $("memobg")) closeMemo(); });
$("mmSave").onclick = function () { if (!this.disabled) saveMemoText($("mmText").value); };
// (v154) 메모도 "수정 대기"에 담음 → 화면에 바로 보이고, 저장 막대의 [저장]으로 한 번에 반영
function saveMemoText(text) {
  var mm = state.memo;
  if (!mm) return;
  var t = String(text || "").replace(/\s+$/, "");                 // 서버와 같은 규칙 (끝 공백 제거)
  qMemo(mm.date, mm.slot, t);
  closeMemo();
  refreshView();
  toast("수정 대기 추가 · 메모 " + (t ? "저장" : "삭제") + " (" + state.q.length + "건)");
}

// =============================================================
// (v154) 한 번에 저장 — 일정 · 메모 변경을 바로 시트에 쓰지 않고 모아 두었다가 [저장] 한 번으로
//  · state.q = 수정 대기 목록 (휴대폰에 보관 → 앱을 닫거나 자동 갱신이 와도 사라지지 않음)
//      일정: { t:"ev", mode:"add"|"edit"|"delete", id, old, date, name, start, dur, mark, err }
//        · 한 일정에 한 줄만 (여러 번 고쳐도 마지막 내용 / 새로 만든 걸 지우면 아예 빠짐 / 원래대로 되돌리면 빠짐)
//        · old = 시트에 있던 원래 내용 → 서버가 "그 사이 시트가 바뀌지 않았는지" 확인할 때 씀
//      메모: { t:"memo", date, slot, text }  (text "" = 지움)
//  · 화면(state.all) = 서버 내용(state.base) + 수정 대기 → 아직 저장 안 된 일정 · 메모는 "미저장" 표시
//  · [저장]: 서버 saveBatch 한 번 (잠금 · 정렬 · 다시 읽기 모두 한 번) → 안 된 건만 대기에 남고 이유 표시
//      서버를 아직 새로 배포하지 않았으면(saveBatch 없음) 예전 saveEvent · saveMemo 를 차례로 불러 똑같이 저장
//  · 시트가 그 사이 바뀌어 원래 일정을 못 찾으면(다른 기기에서 지움 등) 그 변경은 빼고 알려 줌
//  · 휴일 · 특별한 날 · 메모 완료 표시는 지금처럼 바로 시트에 (한 번 누르는 작업)
// =============================================================
var QUEUE_KEY = "rundown_queue_v1";
var tmpId = -1;                                                  // 아직 저장 안 한 새 일정의 임시 번호 (음수)
state.q = (function () { try { var q = JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); return Array.isArray(q) ? q : []; } catch (e) { return []; } })();
state.q.forEach(function (o) { if (o.t === "ev" && o.id < 0 && o.id <= tmpId) tmpId = o.id - 1; });
function saveQueue() {
  try { if (state.q.length) localStorage.setItem(QUEUE_KEY, JSON.stringify(state.q)); else localStorage.removeItem(QUEUE_KEY); } catch (e) {}
}
function snapEv(e) { return { date: e.date, name: e.name, start: e.start, dur: e.dur, mark: e.mark || "" }; }
function sameSnap(a, b) {
  return !!a && !!b && a.date === b.date && a.name === b.name && Number(a.start) === Number(b.start) && a.dur === b.dur && (a.mark || "") === (b.mark || "");
}
function evFields(e, r) {
  e.date = r.date; e.name = r.name; e.start = r.start; e.noTime = false;
  e.dur = r.dur; e.len = durMin(r.dur); e.kind = kindOf(r.dur);
  e.mark = e.kind === "norm" ? (r.mark || "") : "";
}
function qFind(fn) { for (var i = 0; i < state.q.length; i++) if (fn(state.q[i])) return i; return -1; }
// 일정 변경 담기 (submit 에서)
function qEv(req) {
  var f = { date: req.date, name: req.name, start: req.start, dur: req.dur, mark: req.mark || "" };
  var i = qFind(function (o) { return o.t === "ev" && o.id === req.id; });
  if (req.mode === "add") { state.q.push(Object.assign({ t: "ev", mode: "add", id: tmpId-- }, f)); saveQueue(); return; }
  if (req.id < 0) {                                              // 아직 저장 안 한 새 일정
    if (i < 0) return;
    if (req.mode === "delete") state.q.splice(i, 1);
    else { Object.assign(state.q[i], f); delete state.q[i].err; }
    saveQueue(); return;
  }
  var be = (state.base.sched || []).filter(function (x) { return x.id === req.id; })[0];
  var old = i >= 0 ? state.q[i].old : (be ? snapEv(be) : req.old);
  var op = req.mode === "delete" ? { t: "ev", mode: "delete", id: req.id, old: old, name: old && old.name }
    : sameSnap(f, old) ? null                                    // 원래대로 되돌림 → 대기에서 빠짐
    : Object.assign({ t: "ev", mode: "edit", id: req.id, old: old }, f);
  if (i >= 0) { if (op) state.q[i] = op; else state.q.splice(i, 1); }
  else if (op) state.q.push(op);
  saveQueue();
}
// 메모 변경 담기 (시트 내용과 같아지면 대기에서 빠짐)
function qMemo(date, slot, text) {
  var bm = (state.base.memos || []).filter(function (x) { return x.date === date && x.slot === slot; })[0];
  var i = qFind(function (o) { return o.t === "memo" && o.date === date && o.slot === slot; });
  var same = text === (bm ? String(bm.text || "").replace(/\s+$/, "") : "");
  if (same) { if (i >= 0) state.q.splice(i, 1); }
  else if (i >= 0) { state.q[i].text = text; delete state.q[i].err; }
  else state.q.push({ t: "memo", date: date, slot: slot, text: text });
  saveQueue();
}
// 서버 내용 위에 수정 대기를 얹은 화면용 데이터 (서버 내용은 건드리지 않음)
function overlayQueue(base) {
  if (!base || !state.q.length) return base;
  var v = Object.assign({}, base), flag = state.flushing ? "saving" : "unsaved";
  var sched = base.sched.map(function (x) { return Object.assign({}, x); });
  var memos = base.memos.map(function (x) { return Object.assign({}, x); });
  var at = function (list, fn) { for (var i = 0; i < list.length; i++) if (fn(list[i])) return i; return -1; };
  state.q.forEach(function (o) {
    if (o.t === "ev") {
      if (o.mode === "add") { var e = { id: o.id }; evFields(e, o); e[flag] = true; if (o.err) e.qerr = o.err; sched.push(e); return; }
      var k = at(sched, function (x) { return x.id === o.id; });
      if (k < 0) return;
      if (o.mode === "delete") sched.splice(k, 1);
      else { evFields(sched[k], o); sched[k][flag] = true; if (o.err) sched[k].qerr = o.err; }
    } else {
      var j = at(memos, function (x) { return x.date === o.date && x.slot === o.slot; });
      if (!o.text) { if (j >= 0) memos.splice(j, 1); }
      else if (j >= 0) { memos[j].text = o.text; memos[j][flag] = true; }
      else { var m = { id: -1, date: o.date, slot: o.slot, text: o.text, done: false }; m[flag] = true; memos.push(m); }
    }
  });
  v.sched = sched; v.memos = memos;
  return v;
}
// 새 서버 내용이 오면: 고치거나 지울 일정을 다시 찾아 행 번호를 맞춤 (정렬로 행이 옮겨졌을 수 있음)
//  · 원래 내용 그대로인 행이 없으면(그 사이 시트에서 바뀌거나 지워짐) 그 변경은 뺌
function rebaseQueue() {
  if (!state.q.length || !state.base) return;
  var list = state.base.sched || [], gone = [];
  state.q = state.q.filter(function (o) {
    if (o.t !== "ev" || o.mode === "add") return true;
    var e = list.filter(function (x) { return x.id === o.id; })[0];
    if (e && sameSnap(snapEv(e), o.old)) return true;
    var m = list.filter(function (x) { return sameSnap(snapEv(x), o.old); })[0];
    if (m) { o.id = m.id; return true; }
    gone.push((o.old && o.old.name) || "일정");
    return false;
  });
  if (gone.length) { saveQueue(); toast("시트에서 바뀐 일정이라 수정 대기에서 뺐어요: " + gone.join(", ")); }
}
// 수정 대기를 다시 얹어 화면을 새로 그림
function refreshView() {
  if (!state.base) state.base = state.all;
  state.all = overlayQueue(state.base);
  state.sig = "";
  renderTabs();
  renderPage();
  updateSaveBar();
}
// (v156) 수정 대기 목록: 막대(글자 쪽)를 누르면 위로 쭉 열림 — 한 줄씩 무엇이 · 언제 · 어떻게 바뀌는지 (로그처럼)
//  · 줄을 누르면 그 날짜로 이동 / 오른쪽 × 는 그 한 건만 대기에서 뺌 / 실패한 건은 이유가 빨갛게
function qDay(k) { var p = k.split("-"), d = new Date(+p[0], +p[1] - 1, +p[2]); return (+p[1]) + ". " + (+p[2]) + " (" + DAYS_KO[d.getDay()] + ")"; }
// (v157) 추가 · 수정 · 삭제 · 메모 표시는 글자 대신 아이콘 (색 · 선 느낌은 CSS)
//  · (v164) 추가 · 수정 = 열린 네모 + 오른쪽 위로 빠져나온 연필 / + (네모는 옅게, 연필 · + 는 진하게 꽉 채움)
//    메모 = 귀퉁이 접힌 메모지 / 삭제 = 뚜껑 달린 휴지통 · 그림 안 옅은 채움은 없앰 (뒤에 그림자처럼 보여서)
var SBI_ICON = (function () {
  var BOX = '<path class="bx" d="M11.2 5.2H7.4a2.2 2.2 0 0 0-2.2 2.2v9.2a2.2 2.2 0 0 0 2.2 2.2h9.2a2.2 2.2 0 0 0 2.2-2.2v-3.8"/>';
  var P = {
    add: BOX + '<path class="pt" d="M17.4 3.4v6.4M14.2 6.6h6.4"/>',
    edit: BOX + '<path class="sd" d="M16.3 5.7l2 2-6.6 6.6-2.8.8.8-2.8z"/><path class="sd" d="M17.4 4.6l.5-.5a1.4 1.4 0 0 1 2 0 1.4 1.4 0 0 1 0 2l-.5.5z"/>',
    memo: '<path d="M5.5 6.3a1.8 1.8 0 0 1 1.8-1.8h9.4a1.8 1.8 0 0 1 1.8 1.8v8.2l-5 5H7.3a1.8 1.8 0 0 1-1.8-1.8z"/><path d="M13.5 19.5v-3.2a1.8 1.8 0 0 1 1.8-1.8h3.2"/><path d="M9 9h6M9 12h3.5"/>',
    del: '<path d="M4.5 7h15"/><path d="M9.5 7V5.3a.8.8 0 0 1 .8-.8h3.4a.8.8 0 0 1 .8.8V7"/><path d="M6.5 7l.8 11.2a1.8 1.8 0 0 0 1.8 1.6h5.8a1.8 1.8 0 0 0 1.8-1.6L17.5 7"/><path d="M10 10.5v5.5M14 10.5v5.5"/>'
  }, o = {};
  for (var k in P) o[k] = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + P[k] + "</svg>";
  return o;
})();
function sbListHtml() {
  if (!state.q.length) return "";
  return state.q.map(function (o, i) {
    var tag, name, when, k;
    if (o.t === "memo") {
      tag = o.text ? ["memo", "메모"] : ["del", "메모 삭제"];
      // (v202) "메모"만 쓰고 자리 번호(1 · 2 · 3)는 안 보여 줌 — 지운 메모는 시트에 있던 내용 첫 줄로 구분
      var bm = o.text ? null : ((state.base && state.base.memos) || []).filter(function (m) { return m.date === o.date && m.slot === o.slot; })[0];
      name = (o.text || (bm && String(bm.text || "").trim()) || "메모").split("\n")[0];
      when = qDay(o.date) + " · 메모"; k = o.date;
    } else {
      var f = o.mode === "delete" ? (o.old || {}) : o, kind = kindOf(f.dur);
      tag = o.mode === "add" ? ["add", "추가"] : o.mode === "delete" ? ["del", "삭제"] : ["edit", "수정"];
      name = f.name || "일정";
      when = qDay(f.date) + " · " + koTime(Number(f.start)) + (kind === "in" ? " 부터" : kind === "out" ? " 까지" : " · " + lenText(durMin(f.dur)).trim());
      k = f.date;
    }
    return '<div class="sbi' + (o.err ? " err" : "") + '" data-qi="' + i + '" data-k="' + esc(k || "") + '">' +
      '<span class="sbi-tag t-' + tag[0] + '" title="' + tag[1] + '" aria-label="' + tag[1] + '">' + SBI_ICON[tag[0]] + "</span>" +
      '<span class="sbi-tx"><b' + (o.t === "memo" ? "" : ' class="evn"') + ">" + esc(name) + "</b><small>" + esc(when).replace(/\d+(?:[.:]\d+)?/g, '<i class="sbn">$&</i>') + (o.err ? " · " + esc(o.err) : "") + "</small></span>" +   // (v164) 숫자만 <i class="sbn">
      '<button class="sbi-x" type="button" data-qx="' + i + '" aria-label="이 변경만 취소">' + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M7 7l10 10M17 7L7 17"/></svg></button></div>';
  }).join("");
}
// (v203) 목록 채우기 + 실제 높이를 CSS 에 알려 줌 (--lh) → 여닫을 때 빈 높이만큼 멈칫하거나 뚝 끊기지 않음
function sbFill() {
  var l = $("sbList");
  if (sbDrag && sbDrag.on) return;                               // 끌어내리는 중에는 그대로 (손을 떼면 다시 채움)
  l.innerHTML = sbListHtml();
  l.style.setProperty("--lh", [].reduce.call(l.children, function (h, c) { return h + c.offsetHeight; }, 0) + 6 + "px");   // 6 = 위아래 여백 4 + 아래 선 (최대 2)
}
function sbOpen(on) {
  var bar = $("savebar");
  if (on && !state.q.length) on = false;
  if (on) sbFill();
  bar.classList.toggle("expanded", !!on);
  document.body.classList.toggle("sb-open", !!on);               // 목록이 열려 있는 동안 알림은 화면 위쪽에 (목록을 가리지 않게)
  $("sbHead").setAttribute("aria-expanded", on ? "true" : "false");
}
$("sbHead").addEventListener("click", function () { if (!state.flushing) sbOpen(!$("savebar").classList.contains("expanded")); });
// (v233) 열린 목록을 아래로 쓸어내려 닫기: 손가락을 따라 목록이 막대 쪽으로 내려감 → 70px 넘게 내렸거나 빠르게 휙 쓸면 닫히고, 아니면 다시 펴짐
//  · 목록이 길어 아래로 스크롤해 둔 상태면 먼저 맨 위까지 스크롤 (맨 위에서 다시 쓸면 닫힘) · 막대 줄에서 쓸어도 됨
var sbDrag = null;
(function () {
  var bar = $("savebar"), l = $("sbList");
  bar.addEventListener("touchstart", function (e) {
    if (sbDrag && sbDrag.on) end(true);
    sbDrag = null;
    if (e.touches.length !== 1 || !bar.classList.contains("expanded") || (l.contains(e.target) && l.scrollTop > 0)) return;
    var t = e.touches[0];
    sbDrag = { x: t.clientX, y: t.clientY, on: false, dy: 0, v: 0, ly: t.clientY, lt: Date.now() };
  }, { passive: true });
  bar.addEventListener("touchmove", function (e) {
    var d = sbDrag; if (!d) return;
    if (e.touches.length !== 1) { end(true); return; }
    var t = e.touches[0], dx = t.clientX - d.x, dy = t.clientY - d.y, now = Date.now();
    if (!d.on) {
      if (dy < 0 || Math.abs(dx) > Math.max(6, dy)) { if (Math.hypot(dx, dy) > 6) sbDrag = null; return; }
      if (e.cancelable && dy > 0) e.preventDefault();            // 아이폰: 처음부터 막아야 목록이 튕기듯 스크롤되지 않음
      if (dy < 8) return;
      d.on = true; d.y += 8; dy -= 8;
      d.h = l.offsetHeight;
      l.style.transition = "none"; l.style.overflowY = "hidden";
    }
    if (e.cancelable) e.preventDefault();
    if (now > d.lt) { d.v = (t.clientY - d.ly) / (now - d.lt); d.ly = t.clientY; d.lt = now; }
    d.dy = Math.max(0, dy);
    l.style.maxHeight = Math.max(0, d.h - d.dy) + "px";
  }, { passive: false });
  function end(cancel) {
    var d = sbDrag; sbDrag = null;
    if (!d || !d.on) return;
    var close = !cancel && (d.dy > Math.min(70, d.h * .5) || (d.dy > 16 && d.v > .45 && Date.now() - d.lt < 120));
    l.style.transition = l.style.overflowY = "";
    void l.offsetHeight;                                         // 지금 높이에서 이어서 움직이게
    sbOpen(!close);
    l.style.maxHeight = "";
  }
  bar.addEventListener("touchend", function () { end(false); });
  bar.addEventListener("touchcancel", function () { end(true); });
})();
$("sbList").addEventListener("click", function (e) {
  var x = e.target.closest("[data-qx]");
  if (x) {                                                       // 한 건만 빼기
    var o = state.q[+x.getAttribute("data-qx")];
    if (!o) return;
    state.q.splice(state.q.indexOf(o), 1);
    saveQueue(); schedRev++;
    refreshView();
    toast("수정 대기에서 뺐어요 · " + (o.t === "memo" ? "메모" : (o.name || (o.old && o.old.name) || "일정")));
    return;
  }
  var row = e.target.closest(".sbi");
  if (row && row.getAttribute("data-k")) {                       // 그 날짜로
    sbOpen(false);
    selectView(row.getAttribute("data-k")); renderTabs();
  }
});
function updateSaveBar() {
  var n = state.q.length, bar = $("savebar");
  if (!bar) return;
  if (bar.classList.contains("expanded")) { if (!n || state.flushing) sbOpen(false); else sbFill(); }
  var fails = state.q.filter(function (o) { return o.err; }).length;
  bar.classList.toggle("open", n > 0);
  bar.classList.toggle("busy", !!state.flushing);
  bar.classList.toggle("fail", fails > 0 && !state.flushing);
  document.body.classList.toggle("has-savebar", n > 0);
  $("sbT").innerHTML = state.flushing ? "시트에 저장 중…" : "수정 대기 중.. <b>(" + n + "건" + (fails ? " · " + fails + "건 실패" : "") + ")</b>";
  $("sbSave").disabled = $("sbUndo").disabled = !!state.flushing;
  if (!n) undoArm(false);
}
// 보낼 내용 (화면용 표시는 빼고)
function qWire(o) {
  return o.t === "memo" ? { t: "memo", date: o.date, slot: o.slot, text: o.text }
    : { t: "ev", mode: o.mode, id: o.mode === "add" ? 0 : o.id, old: o.old || null, date: o.date, name: o.name, start: o.start, dur: o.dur, mark: o.mark || "" };
}
function flushQueue() {
  if (!state.q.length || state.flushing) return;
  if (state.edit || state.memo) return;
  var sent = state.q.slice();
  sent.forEach(function (o) { delete o.err; });
  state.flushing = true;
  state.pending++;
  state.seq++;                                                   // 진행 중인 자동 갱신 결과로 덮어쓰지 않게
  refreshView();
  google.script.run
    .withSuccessHandler(function (r) {
      if (!r || !okAll(r.all)) { flushDone(sent, [], null, "서버 응답이 이상해요"); return; }
      flushDone(sent, r.failed || [], r.all, "");
    })
    .withFailureHandler(function (err) {
      if (/알 수 없는 요청/.test(String((err && err.message) || err))) { flushOneByOne(sent); return; }   // 서버가 아직 예전 버전
      flushDone(sent, null, null, saveErr(err));
    })
    .saveBatch(sent.map(qWire));
}
// 서버를 아직 새로 배포하지 않았을 때: 예전 함수로 한 건씩 차례로 (매번 새 내용으로 행 번호를 다시 맞춤)
function flushOneByOne(sent) {
  var failed = [], last = null, k = 0;
  var step = function () {
    while (k < sent.length && state.q.indexOf(sent[k]) < 0) k++;   // 앞 단계에서 빠진 건 건너뜀
    if (k >= sent.length) { flushDone(sent, failed, last, ""); return; }
    var o = sent[k], i = k++;
    google.script.run
      .withSuccessHandler(function (all) {
        if (okAll(all)) { last = all; state.base = all; }
        state.q = state.q.filter(function (x) { return x !== o; });
        rebaseQueue();
        step();
      })
      .withFailureHandler(function (err) { failed.push({ i: i, error: saveErr(err) }); step(); })
      [o.t === "memo" ? "saveMemo" : "saveEvent"](o.t === "memo" ? { date: o.date, slot: o.slot, text: o.text } : qWire(o));
  };
  step();
}
// 저장 끝: 된 건은 대기에서 빼고, 안 된 건은 이유를 붙여 남김 / failed === null 이면 통째로 실패(전부 남김)
function flushDone(sent, failed, all, err) {
  state.flushing = false;
  state.pending--;
  if (failed) {
    var bad = failed.map(function (f) { var o = sent[f.i]; if (o) o.err = f.error; return o; }).filter(Boolean);
    state.q = state.q.filter(function (o) { return sent.indexOf(o) < 0 || bad.indexOf(o) >= 0; });
  }
  saveQueue();
  if (all) onAll(all, false); else refreshView();
  if (err) { toast(err); return; }
  var nOk = sent.length - (failed ? failed.length : 0);
  if (!failed || !failed.length) toast("저장 완료 · " + nOk + "건");
  else toast((nOk ? nOk + "건 저장 · " : "") + failed.length + "건 못 함: " + failed[0].error);
}
// 취소: 두 번 눌러야 (취소 → 취소 확정) (실수로 모두 날리지 않게)
var undoT = 0;
function undoArm(on) {
  clearTimeout(undoT);
  $("sbUndo").classList.toggle("arm", on);
  $("sbUndo").textContent = on ? "취소 확정" : "취소";
  if (on) undoT = setTimeout(function () { undoArm(false); }, 3000);
}
$("sbUndo").onclick = function () {
  if (state.flushing) return;
  if (!this.classList.contains("arm")) { undoArm(true); return; }
  undoArm(false);
  var n = state.q.length;
  state.q = [];
  saveQueue();
  schedRev++;
  refreshView();
  toast("저장 안 된 변경 " + n + "건을 취소했어요");
};
$("sbSave").onclick = function () { undoArm(false); flushQueue(); };

// ---------- 자동 갱신 ----------
function canRefresh() { return document.visibilityState === "visible" && state.pending === 0 && !state.edit && !state.memo && !state.kv && !state.killing; }

setInterval(function () { if (canRefresh()) load(); }, REFRESH_MS);

// ---------- 휴대폰 뒤로 가기: 한 단계씩 ----------
//  고르는 창 → 일정 · 메모 창 → 달력 → 날짜 화면(→ TIMELINE) → TIMELINE 에서 "한 번 더 누르면 종료됩니다" → 종료
//  · 방문 기록에 "가림막" 칸을 여러 개(GUARD_N) 미리 깔아 두고, 뒤로 가기 한 번에 한 칸씩 쓰며 맨 위 화면만 닫음
//  · 크롬은 화면을 "누르지 않은 상태에서" 깐 칸은 뒤로 가기에서 건너뛰고, 그 바로 앞 칸까지 건너뛰게 표시함
//    → 그래서 예전처럼 뒤로 가기 처리 중에 칸을 다시 깔면, 다음 뒤로 가기에서 앱이 바로 꺼졌음
//    → 칸은 화면을 누르거나(손을 뗄 때) 키를 칠 때만 깔고, 뒤로 가기 처리 중에는 절대 깔지 않음
var GUARD_N = 6, backArmed = 0, backSkip = 0;
function guardDepth() { return (history.state && history.state.tlGuard) || 0; }
function backGuard() {
  var d = guardDepth();
  try { while (d < GUARD_N) history.pushState({ tlGuard: ++d }, ""); } catch (e) {}
}
["pointerup", "touchend", "keydown", "click"].forEach(function (t) {
  document.addEventListener(t, function () { if (!backArmed) backGuard(); }, true);
});
window.addEventListener("popstate", function () {
  if (backSkip) { backSkip--; return; }                                 // 종료 준비로 남은 칸을 지우는 중
  var ed = state.edit;
  if ($("keybg").classList.contains("open")) return;
  if (state.killing) return;                      // 삭제 연출 중: 아무것도 안 함
  if (state.kv) closeKeyView();                                         // (v145) 사진 크게 보기
  else if ($("popbg").classList.contains("open")) closePop();
  else if (ed) closeSheet();
  else if (state.memo) closeMemo();
  else if (state.calOpen) setCal(false);
  else if (state.view !== "TIMELINE") { selectView("TIMELINE"); renderTabs(); }
  else {
    // TIMELINE: 첫 번째 → 알림 + 남은 칸을 모두 지워 둠 → 2초 안에 한 번 더 누르면 그대로 종료
    //  · 2초가 지나도 칸은 바로 깔지 않음 (누르지 않고 깐 칸은 크롬이 건너뜀) → 다음에 화면을 만지면 다시 깔림
    if (backArmed && Date.now() - backArmed < 2000) return;
    backArmed = Date.now();
    toast("한 번 더 누르면 종료됩니다.");
    var d = guardDepth();
    if (d > 0) { backSkip = 1; history.go(-d); }
    setTimeout(function () { if (backArmed && Date.now() - backArmed >= 1990) backArmed = 0; }, 2000);
  }
});
// (v83) 넓은 화면(PC) 키보드: Esc 로 맨 위 창만 닫음 (뒤로 가기와 같은 순서 · 앱 종료 안내는 없음)
document.addEventListener("keydown", function (e) {
  if (e.key !== "Escape" || e.isComposing) return;
  var ed = state.edit;
  if ($("keybg").classList.contains("open") || state.killing) return;
  if (state.kv) closeKeyView();
  else if ($("popbg").classList.contains("open")) closePop();
  else if (ed) closeSheet();
  else if (state.memo) closeMemo();
  else if (state.calOpen) setCal(false);
  else return;
  e.preventDefault();
});
// 분이 바뀌면 다시 그림 (서버 호출 없음): 현재 시각 선 · 진행 중/끝난 일정 · 달력 빗금
//  · 자동 갱신은 바뀐 게 없으면 다시 그리지 않으므로, 시간에 따라 달라지는 표시는 여기서 맞춤
setInterval(function () {
  if (!canRefresh() || !state.all) return;
  if (nowMin() === state.drawnMin && todayKey() === state.drawnDay) return;
  if (!validView(state.view)) { state.view = fallbackView(state.view); renderTabs(); }
  else if (state.calOpen) renderCal();
  renderPage();
}, 15000);
document.addEventListener("visibilitychange", function () { if (canRefresh()) load(); });

// 뒤로 가기 등으로 예전 화면이 그대로 되살아난 경우에도 TIMELINE 으로
window.addEventListener("pageshow", function (e) {
  if (!e.persisted) return;
  closeKeyView();
  closeSheet();
  closeMemo();
  state.view = "TIMELINE";
  state.calOpen = false;
  state.slide = null;
  window.scrollTo(0, 0);
  renderTabs();
  renderPage();
  load(true);
});

// (v229) 새로고침하면 보던 화면(TIMELINE · 날짜)과 스크롤 자리 그대로 — 앱을 새로 열었을 때는 해당 없음
var SPOT_KEY = "rundown_spot";
window.addEventListener("pagehide", function () {
  try { sessionStorage.setItem(SPOT_KEY, JSON.stringify({ v: state.view, y: document.body.hasAttribute("data-lock") ? state.scrollY || 0 : window.scrollY })); } catch (e) {}
});
function reloadSpot() {
  try {
    var nav = performance.getEntriesByType("navigation")[0], s = JSON.parse(sessionStorage.getItem(SPOT_KEY) || "null");
    sessionStorage.removeItem(SPOT_KEY);
    return nav && nav.type === "reload" && s && validView(s.v) ? s : null;
  } catch (e) { return null; }
}

// ---------- 시작: TIMELINE (새로고침이면 보던 화면) + 저장된 데이터를 먼저 보여주고 바로 최신으로 갱신 ----------
(function start() {
  var spot = reloadSpot();
  state.view = spot ? spot.v : "TIMELINE";
  state.heroDraw = true;
  if (hasFx() && FX.intro && FX.intro()) heroAnim.wait = 600;   // 여는 연출 (2초 · 위에서 아래로) · 맨 위에 있는 큰 날짜 글씨는 화면이 열릴 때부터 그어짐
  window.scrollTo(0, 0);
  var cached = null;
  try { cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch (e) {}
  if (cached && okAll(cached)) {
    state.loading = true;
    if (spot) state.scrollNow = false;                           // 지금 시각으로 옮기지 않고 보던 자리로
    onAll(cached, true);
    if (spot) window.scrollTo(0, spot.y || 0);
  }
  else renderTabs();
  // 링크 끝에 #key=앱키 를 붙여 열면 키를 자동으로 저장 (주소창에서는 바로 지움)
  var hk = /[#&]key=([0-9a-f]{32})/i.exec(location.hash);
  if (hk) {
    try { localStorage.setItem(KEY_STORE, hk[1]); } catch (e) {}
    history.replaceState(null, "", location.pathname + location.search);
  }
  if (!apiReady() || !apiKey()) askKey("");
  load();
  checkTitleFont();
})();

// =============================================================
// TIMELINE 중요 일정 빛 (v102): 날짜 화면 중요 일정 카드의 빛과 똑같은 모양 · 속도
//  · 한 번 지나간 뒤 0.8 · 1 · 1.2초 중 아무 간격을 쉬고 다시 (줄마다 따로 → 여러 줄이 같이 움직이지 않음)
//  · 빛 모양(색 · 굵기)은 CSS .impsh 배경, 여기서는 위치만 움직임
//  · 화면을 다시 그려 새로 생긴 줄은 처음 0.4 ~ 2초 사이에 시작
// =============================================================
var IMPSH_MS = 2700, IMPSH_GAPS = [800, 1000, 1200];   // (v102) 날짜 화면 중요 일정 빛 모양 · (v103) 속도 70%: 1.89초 → 2.7초 · (v104) 쉬는 간격 0.8 · 1 · 1.2초 중 아무거나
var impShMotion = !(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
function impShFrames() {
  // (v102) 날짜 화면 중요 일정 카드의 빛(theme.css impShineR)을 그대로: 150% → -60% 를 부드럽게(ease-in-out) 한 번
  //  · 날짜 화면은 4.2초 중 마지막 45%(1.89초) 동안 지나감 → 여기서도 한 번 = 1.89초 (IMPSH_MS)
  return [{ backgroundPosition: "150% 0" }, { backgroundPosition: "-60% 0" }];
}
var IMPSH_FRAMES = impShFrames();
//  · (v170) 0.1초마다 화면 전체를 뒤지던 것 → 다음 빛이 지나갈 시각에만 깨어남 (화면을 새로 그리면 renderPage 가 impShKick 으로 깨움)
function impShTick() {
  clearTimeout(impShTick._t); impShTick._t = 0;
  if (!impShMotion || document.hidden) return;                     // 앱이 뒤에 있으면 쉼 → 돌아오면 다시
  var now = Date.now(), wake = Infinity;
  document.querySelectorAll("#main .impsh").forEach(function (el) {
    if (!el.offsetParent) return;                                  // 안 보이는 줄 (지난 일정 등)
    if (!el._next) el._next = now + 400 + Math.random() * 1600;
    else if (now >= el._next) {
      if (el.animate && !state.kv) el.animate(IMPSH_FRAMES, { duration: IMPSH_MS, easing: "ease-in-out" });   // 사진 창 뒤에서는 쉼
      el._next = now + IMPSH_MS + IMPSH_GAPS[Math.floor(Math.random() * IMPSH_GAPS.length)];
    }
    wake = Math.min(wake, el._next);
  });
  if (wake < Infinity) impShTick._t = setTimeout(impShTick, Math.max(30, wake - now));
}
function impShKick() { if (IMPSH_FRAMES) impShTick(); }            // 맨 처음 그릴 때는 아직 준비 전 → 아래에서 한 번 부름
document.addEventListener("visibilitychange", impShKick);
impShTick();
if (hasFx()) setTimeout(fxWarm, 1800);                              // (v170) 첫 화면이 다 뜬 뒤 한가할 때 효과를 미리 준비

// 설치형 앱: 화면 파일 · 글꼴을 기기에 저장해 두고 바로 열기 (sw.js)
//  · (v83) 버전 숫자는 index.html 의 ?v= 한 곳에서만 관리: sw.js 에도 같은 숫자를 넘겨 줌
//  · 새 버전이 자리를 잡으면 창이 열려 있지 않을 때 조용히 새로고침 (예전엔 다음 실행 때에야 반영)
if ("serviceWorker" in navigator) {
  var appVer = (/[?&]v=([^&]+)/.exec((document.querySelector('script[src*="app.js"]') || {}).src || "") || [])[1] || "0";
  var hadSw = !!navigator.serviceWorker.controller, swReload = false;
  navigator.serviceWorker.addEventListener("controllerchange", function () {
    if (!hadSw || swReload) return;
    swReload = true;
  });
  // (v137) 새 버전 적용: 보는 도중엔 새로고침하지 않고, 앱이 뒤로 내려갈 때(다른 앱 · 홈 화면) 조용히 — 입력 중인 창 · 저장 중이면 다음 기회에
  document.addEventListener("visibilitychange", function () {
    if (swReload && document.visibilityState === "hidden" && !state.pending && !state.edit && !state.memo && !state.killing) location.reload();
  });
  navigator.serviceWorker.register("sw.js?v=" + appVer).catch(function () {});
}
