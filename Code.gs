// =============================================================
// RUNDOWN — Code.gs (정리본)
//  · 날짜 시트 / DRIFT / ROADMAP 관련 기능은 모두 제거
//    (일정은 DATA, 메모는 MEMO 시트 + 웹앱에서 관리)
//  · 남은 역할: TIMELINE 아래 핵심 이벤트 표 관리
//      - D열(TITLE) 내용이 바뀌면 날짜순 자동 정렬 + D-DAY 수식 다시 넣기
//      - 상단 메뉴 [RUNDOWN] → 핵심 이벤트 추가 · 앱 키 보기 / 새로 만들기
//  · 지난 이벤트 정리는 웹앱이 그날 첫 저장 때 자동으로 함 (WebApp.gs 의 webTidyTimeline_)
//  · DATA / MEMO / TIMELINE 을 직접 고치면 변경 번호를 올림 → 웹앱이 다음 자동 갱신 때 새로 읽음
// =============================================================

// TIMELINE 하단 표 설정
// B: VIEW | C: DATE | D: TITLE | E: IMG | F: LINK | G: D-DAY   (병합 없이 한 칸씩)
// ⚠️ 표의 첫 데이터 행 (11행: 머리글 / 12행부터 데이터)
//    위쪽 행을 삭제·추가해서 표 위치가 바뀌면 이 숫자도 같이 바꿔 주세요.
const TL_START_ROW = 12;
const TL_FIRST_COL = 2;   // B
const TL_NUM_COLS = 6;    // B ~ G
const TL_COL_VIEW = 2;    // B
const TL_COL_DATE = 3;    // C
const TL_COL_TITLE = 4;   // D — 이 열이 바뀌면 정렬
const TL_COL_IMG = 5;     // E
const TL_COL_LINK = 6;    // F
const TL_COL_DDAY = 7;    // G

// D-DAY 수식 (R1C1: 같은 행의 DATE 칸을 D-DAY 칸 기준 상대 위치로 참조 → 열 위치가 바뀌어도 위 상수만 고치면 됨)
const DDAY_REF_ = "RC[" + (TL_COL_DATE - TL_COL_DDAY) + "]";   // 지금은 RC[-4]
const DDAY_FORMULA_R1C1 =
  '=IF(' + DDAY_REF_ + '="", "", IF(' + DDAY_REF_ + '<TODAY(), "PAST", IF(' + DDAY_REF_ + '=TODAY(), "D-DAY", "D-" & (' + DDAY_REF_ + '-TODAY()))))';

// -------------------------------------------------------------
// 공통
// -------------------------------------------------------------
// 오늘 날짜를 자정(00:00:00) 기준으로 반환 (WebApp.gs 에서도 사용)
function getTodayZero() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

// TIMELINE 하단 표의 마지막 데이터 행 (데이터가 없으면 TL_START_ROW - 1) (WebApp.gs 에서도 사용)
function getTimelineLastRow(sheet) {
  return Math.max(sheet.getLastRow(), TL_START_ROW - 1);
}

// -------------------------------------------------------------
// 상단 메뉴 (시트를 열 때 생김 · PC 에서만 보임)
// -------------------------------------------------------------
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu("RUNDOWN")
    .addItem("핵심 이벤트 추가 (내일 날짜)", "menuAddTimelineEvent")
    .addSeparator()
    .addItem("앱 키 보기", "menuShowApiKey")
    .addItem("앱 키 새로 만들기 (예전 키는 못 쓰게 됨)", "menuRenewApiKey")
    .addToUi();
}

// TIMELINE 앱 키를 복사하기 쉬운 창으로 보여 줌 (WebApp.gs 의 webApiKey_)
function menuShowApiKey() { showApiKey_(false); }
function menuRenewApiKey() {
  const ui = SpreadsheetApp.getUi();
  if (ui.alert("앱 키 새로 만들기", "새 키를 만들면 지금 키를 넣어 둔 휴대폰은 새 키를 다시 넣어야 해요. 계속할까요?", ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  showApiKey_(true);
}
function showApiKey_(renew) {
  const key = webApiKey_(renew);
  const html = HtmlService.createHtmlOutput(
    '<div style="font-family:sans-serif;padding:4px 2px">' +
    '<p style="margin:0 0 10px;color:#555;font-size:13px">앱을 처음 열 때 이 키를 붙여 넣으세요.</p>' +
    '<input id="k" readonly value="' + key + '" onclick="this.select()" style="width:100%;box-sizing:border-box;padding:10px;font:600 15px monospace;border:1px solid #ddd;border-radius:8px">' +
    '<button onclick="var k=document.getElementById(\'k\');k.select();document.execCommand(\'copy\');this.textContent=\'복사됨 ✓\'" ' +
    'style="margin-top:10px;width:100%;padding:10px;border:0;border-radius:8px;background:#ff5a7a;color:#fff;font:700 14px sans-serif">복사</button></div>'
  ).setWidth(360).setHeight(150);
  SpreadsheetApp.getUi().showModalDialog(html, renew ? "새 앱 키" : "TIMELINE 앱 키");
}

function menuAddTimelineEvent() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("TIMELINE");
  if (!sheet) return;
  addTimelineEvent(sheet);
  try { webBumpVer_(); } catch (err) { }   // 스크립트로 고친 건 onEdit 이 안 불리므로 여기서 직접
  sheet.activate();
}

// -------------------------------------------------------------
// 편집 감지
//  · DATA / MEMO / TIMELINE 을 고치면 웹앱용 변경 번호를 올림 (WebApp.gs 의 webBumpVer_)
//  · TIMELINE 의 D열(TITLE) 내용이 바뀌면 (어느 행이든) 날짜순 정렬
//    DATE 만 고칠 때는 정렬하지 않음 → 이름까지 적은 뒤에 한 번에 정렬됨
// -------------------------------------------------------------
const WATCHED_SHEETS = ["DATA", "MEMO", "TIMELINE"];

function onEdit(e) {
  try {
    if (!e || !e.range) return;
    const range = e.range;
    const sheet = range.getSheet();
    const name = sheet.getName();
    if (WATCHED_SHEETS.indexOf(name) < 0) return;
    try { webBumpVer_(); } catch (err) { }                 // 실패해도 편집은 그대로 (웹앱은 2분마다 어차피 전체를 새로 읽음)
    if (name !== "TIMELINE") return;

    // TITLE(D열)이 편집 범위에 들어 있을 때만 (여러 칸 붙여넣기 · 지우기 포함)
    if (range.columnStart <= TL_COL_TITLE && range.columnEnd >= TL_COL_TITLE) {
      // 한 칸만 고쳤는데 내용이 그대로면 (같은 글자를 다시 입력) 정렬하지 않음
      const single = range.rowStart === range.rowEnd && range.columnStart === range.columnEnd;
      if (single && e.oldValue === e.value) return;
      sortTimelineTable(sheet);
    }
  } catch (error) {
    SpreadsheetApp.getUi().alert("⚠️ 스크립트 오류 발생: " + error.message);
  }
}

// -------------------------------------------------------------
// TIMELINE 하단 표
// -------------------------------------------------------------

// DATE 기준 오름차순 정렬
function sortTimelineTable(sheet) {
  const lastRow = getTimelineLastRow(sheet);
  if (lastRow < TL_START_ROW) return;

  sheet.getRange(TL_START_ROW, TL_FIRST_COL, lastRow - TL_START_ROW + 1, TL_NUM_COLS)
    .sort({ column: TL_COL_DATE, ascending: true });

  refreshDdayFormulas(sheet);
}

// D-DAY(G열) 수식을 모든 데이터 행에 다시 입력 (정렬/삽입/삭제 후 참조 꼬임 방지)
function refreshDdayFormulas(sheet) {
  const lastRow = getTimelineLastRow(sheet);
  if (lastRow < TL_START_ROW) return;

  sheet.getRange(TL_START_ROW, TL_COL_DDAY, lastRow - TL_START_ROW + 1, 1)
    .setFormulaR1C1(DDAY_FORMULA_R1C1);
}

// 표에 내일 날짜로 새 행 추가 (VIEW 체크 상태)
//  - 첫 행이 비어 있으면 거기에 바로 기록
//  - 아니면 바로 아래에 새 행을 넣고 첫 행의 서식/병합/체크박스를 복사
function addTimelineEvent(sheet) {
  const tomorrow = getTodayZero();
  tomorrow.setDate(tomorrow.getDate() + 1);

  const firstDate = sheet.getRange(TL_START_ROW, TL_COL_DATE).getValue();
  let targetRow = TL_START_ROW;

  if (firstDate !== "") {
    targetRow = TL_START_ROW + 1;
    sheet.insertRowAfter(TL_START_ROW);

    const sourceRange = sheet.getRange(TL_START_ROW, TL_FIRST_COL, 1, TL_NUM_COLS);
    const targetRange = sheet.getRange(targetRow, TL_FIRST_COL, 1, TL_NUM_COLS);
    sourceRange.copyTo(targetRange);   // 서식, 체크박스 복사
    targetRange.clearContent();        // 값은 비움
    sheet.setRowHeight(targetRow, sheet.getRowHeight(TL_START_ROW));
  }

  sheet.getRange(targetRow, TL_COL_VIEW).insertCheckboxes().setValue(true);   // 체크박스가 이미 있어도 그대로 체크
  sheet.getRange(targetRow, TL_COL_DATE).setValue(tomorrow);
  sheet.getRange(targetRow, TL_COL_DDAY).setFormulaR1C1(DDAY_FORMULA_R1C1);
}