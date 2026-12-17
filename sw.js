// TIMELINE 앱 서비스 워커 — 아이콘을 누르면 바로 열리게
//  · 앱 화면 파일(index.html · style.css · app.js · fx.js · 아이콘): 기기에 저장해 둔 걸 바로 보여 주고, 뒤에서 새 버전을 받아 둠
//    → GitHub 에서 파일을 고치면 "그다음 번" 실행부터 반영됨
//    → style.css / app.js 를 고칠 때는 index.html 의 ?v= 숫자를 올리면 화면 · 동작이 항상 같은 버전끼리 맞춰짐
//  · 글꼴(구글 폰트 · 에스코어드림 · 세방고딕): 한 번 받으면 계속 기기에 저장된 걸 씀
//    → SHELL 버전을 올려도 글꼴은 다시 받지 않음
//  · 일정 데이터(script.google.com)는 저장하지 않고 항상 서버에서 받음
//  · (v83) 버전 숫자는 index.html 의 ?v= 한 곳에서만 올리면 됨 — app.js 가 같은 숫자를 sw.js?v= 로 넘겨 줌
const V = new URL(self.location.href).searchParams.get("v") || "0";
const SHELL = "timeline-shell-v" + V;
const FONTS = "timeline-fonts-v1";
// (v137) 꼭 있어야 하는 파일 / 없어도 되는 파일(아이콘 등: 하나 받다 실패해도 설치가 통째로 취소되지 않게)
const CORE = ["style.css?v=" + V, "theme.css?v=" + V, "theme-airport.css?v=" + V, "fx.js?v=" + V, "app.js?v=" + V];
const OPTIONAL = ["manifest.json", "icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png", "favicon.png"];
const PAGES = ["./", "index.html"];
const ASSET_RE = /[\w-]+\.(?:css|js)\?v=[\w.]+/g;
// 저장소에 올린 세방고딕: 설치할 때 글꼴 저장소에 미리 넣어 둠 (처음부터 인터넷 없이도 글꼴이 보이게) — 이미 있으면 다시 받지 않음
const LOCAL_FONTS = ["SebangGothic2-Regular.woff2", "SebangGothic2-Bold.woff2"];
const FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net"];
const LOCAL_FONT_RE = /\.(woff2?|ttf|otf)$/i;

self.addEventListener("install", (e) => {
  e.waitUntil(Promise.all([
    caches.open(SHELL).then((c) =>
      Promise.all(CORE.map((u) => takeCore(c, u)))
        .then(() => cachePage(c, PAGES[0], PAGES[0]))                                     // "./" 와 "index.html" 은 같은 문서 → 한 번만 받아 둘 다 저장
        .then((res) => c.put(PAGES[1], res))
        .then(() => Promise.all(OPTIONAL.map((u) => c.add(new Request(u, { cache: "reload" })).catch(() => {}))))),
    caches.open(FONTS).then((c) => Promise.all(LOCAL_FONTS.map((f) => c.match(f).then((hit) => hit || c.add(f).catch(() => {})))))
  ]).then(() => self.skipWaiting()));
});

// (v175) 새 버전 파일 넣기: 예전 워커가 같은 ?v= 파일을 이미 받아 뒀으면 그대로 옮기고, 없을 때만 서버에서 새로 (업데이트 때 두 번 받지 않게)
//  · 같은 버전으로 다시 설치할 때(sw.js 만 고친 때)는 제 저장소를 보지 않고 새로 받음
function takeCore(c, u) {
  return caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith("timeline-shell-") && k !== SHELL).map((k) => caches.open(k).then((o) => o.match(u)))))
    .then((hits) => hits.find((r) => r && r.ok) || fetch(u, { cache: "reload" }))         // 브라우저 HTTP 캐시 말고 서버에서 새로
    .then((r) => { if (!r.ok) throw new Error("asset " + r.status); return c.put(u, r); });
}

// (v137) 화면(index.html) 저장: 그 화면이 쓰는 ?v= 파일(CSS · JS)을 먼저 전부 받아 둔 뒤에만 화면을 바꿔 저장
//  → 새 버전을 올린 직후 앱을 한 번 열고 바로 오프라인(비행기 · 지하철)이 돼도, 새 화면 + 옛 파일 조합으로 멈추지 않음
//  · 파일 하나라도 못 받으면 화면도 옛것 그대로 둠 (옛 화면 + 옛 파일은 그대로 짝이 맞음)
function cachePage(c, url, key) {
  return fetch(url, { cache: "no-cache" }).then((res) => {
    if (!res.ok) throw new Error("page " + res.status);
    return res.clone().text().then((html) => {
      const assets = [...new Set(html.match(ASSET_RE) || [])];
      return Promise.all(assets.map((a) => c.match(a).then((hit) => hit || fetch(a, { cache: "reload" }).then((r) => {
        if (!r.ok) throw new Error("asset " + r.status);
        return c.put(a, r);
      })))).then(() => c.put(key, res.clone())).then(() => res);
    });
  });
}

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL && k !== FONTS).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;                       // 서버 요청(POST)은 그대로 통과
  const url = new URL(req.url);

  // 글꼴: 저장본 먼저, 없으면 받아서 저장 (외부 글꼴 + 저장소에 올린 세방고딕)
  if (FONT_HOSTS.includes(url.hostname) || (url.origin === location.origin && LOCAL_FONT_RE.test(url.pathname))) {
    e.respondWith(
      caches.open(FONTS).then((c) => c.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok || res.type === "opaque") c.put(req, res.clone());
        return res;
      })))
    );
    return;
  }

  // 앱 파일: 저장본을 바로 주고, 뒤에서 새로 받아 저장 (인터넷이 없어도 열림)
  //  · 페이지 주소(./?...)는 뒤의 ?... 를 무시하고 찾음
  //  · style.css?v= · app.js?v= 는 숫자까지 맞아야 함 → 새 index.html 이 옛 app.js 와 섞이지 않음
  //  · 화면(페이지)은 cachePage 로: 새 화면이 쓰는 파일을 다 받아 둔 다음에만 저장본을 바꿈
  if (url.origin === location.origin) {
    const nav = req.mode === "navigate" || /\/(index\.html)?$/.test(url.pathname);
    e.respondWith(
      caches.open(SHELL).then((c) => c.match(req, { ignoreSearch: nav }).then((hit) => {
        const fresh = nav
          ? cachePage(c, req.url, req).catch(() => hit || fetch(req))
          : fetch(req).then((res) => { if (res.ok) c.put(req, res.clone()); return res; }).catch(() => hit);
        if (hit) { e.waitUntil(fresh.catch(() => {})); return hit; }
        return fresh;
      }))
    );
  }
});
