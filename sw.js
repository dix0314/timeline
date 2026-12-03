// 딕스Dix — 서비스 워커 (예약 앱 sw.js 와 같은 방식)
//  · 앱 파일(index.html · 아이콘 · manifest · 세방고딕 2.0): 저장본을 바로 보여 주고, 뒤에서 새 버전을 받아 둠 (다음 실행부터 반영)
//  · 글꼴(구글 글꼴 · jsdelivr): 한 번 받으면 저장해 두고 씀
//  · 서버(script.google.com) 요청은 저장하지 않음
//  · ★ 앱을 고칠 때마다 아래 CACHE 숫자를 하나 올려 주세요 (v1 → v2 …)
//      → 쓰는 사람 폰이 새 버전을 통째로 다시 받고, 업데이트 창이 뜸 (공지를 적는 중이면 다 끝난 뒤에)
//  · 첫 화면 주소("./")는 따로 받지 않음: 페이지를 열 때는 늘 index.html 저장본을 씀 (같은 파일을 두 번 받지 않게)
var CACHE = "notice-app-v11", FONTS = "notice-fonts-v1";
var FILES = ["./index.html", "./manifest.json", "./icon-192.png", "./icon-512.png",
  "./icon-maskable-512.png", "./apple-touch-icon.png", "./favicon.png",
  "./SebangGothic2-Regular.woff2", "./SebangGothic2-Bold.woff2",
  "./img/hello.webp", "./img/wink.webp", "./img/meh.webp", "./img/face.webp"];
var FONT_HOSTS = ["fonts.googleapis.com", "fonts.gstatic.com", "cdn.jsdelivr.net"];

self.addEventListener("install", function (e) {
  // cache: "reload" → 브라우저에 남아 있는 옛날 파일이 아니라 GitHub 에서 새로 받음
  //  · ?sw=버전 을 붙여 받음 → GitHub 중간 저장소(CDN)에 남은 옛 파일이 아니라 꼭 새 파일 (저장은 원래 이름으로)
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return Promise.all(FILES.map(function (f) {
      return fetch(new Request(f + "?sw=" + CACHE, { cache: "reload" })).then(function (res) {
        if (!res.ok) throw new Error(f + " " + res.status);
        return c.put(f, res);
      });
    }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener("activate", function (e) {
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE && k !== FONTS; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener("fetch", function (e) {
  var req = e.request, url = new URL(req.url);
  if (req.method !== "GET") return;                                     // 서버 부르기(POST)는 그대로
  if (FONT_HOSTS.indexOf(url.hostname) >= 0) {                          // 글꼴: 저장본 먼저
    e.respondWith(caches.open(FONTS).then(function (c) {
      return c.match(req).then(function (hit) {
        return hit || fetch(req).then(function (res) { if (res.ok || res.type === "opaque") c.put(req, res.clone()); return res; })
          .catch(function () { return Response.error(); });               // 오프라인 + 저장본 없음: 조용히 실패 (에러가 쌓이지 않게)
      });
    }));
    return;
  }
  if (url.origin !== self.location.origin) return;                      // 구글 서버 등은 건드리지 않음
  if (url.searchParams.has("vc")) return;                               // 앱의 새 버전 확인: 저장본 말고 서버로 바로
  var key = req.mode === "navigate" ? "./index.html" : req;
  e.respondWith(caches.open(CACHE).then(function (c) {
    return c.match(key, { ignoreSearch: true }).then(function (hit) {
      // cache: "no-cache" → 브라우저에 남은 예전 파일(최대 10분)이 아니라 GitHub 에 새로 물어봄 (예전 파일로 덮어쓰지 않게)
      var net = fetch(new Request(req, { cache: "no-cache" })).then(function (res) { if (res.ok) c.put(key, res.clone()); return res; });
      if (hit) { e.waitUntil(net.catch(function () {})); return hit; }   // 저장본 바로 + 뒤에서 새로 받기
      return net.catch(function () { return Response.error(); });        // 오프라인 + 저장본 없음
    });
  }));
});
