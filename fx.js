// =============================================================
// TIMELINE 화면 효과 (v170) — 라이브러리 없는 순수 WebGL
//  · app.js 보다 먼저 불러옴. 이 파일이 없거나 WebGL 이 안 되는 기기면 app.js 는 예전 CSS 연출을 그대로 씀
//  · 효과가 나올 때만 캔버스를 붙이고, 끝나면 떼고 메모리도 비움 (계속 도는 건 로열 · 공항의 배경 FX.backdrop 하나뿐)
//      FX.view(...)   핵심 일정 사진 크게 보기: 로열 = 홀로그램 포일 / 공항 = LED 전광판 (열려 있는 동안만)
//      FX.dust(...)   삭제: 카드가 왼쪽부터 먼지로 바스러짐 (1초 남짓)
//      FX.wipe(...)   테마 전환: 로열 = 금가루 / 공항 = 플립 타일 / 오리지널 = 분홍 물결 (덮기 0.65초 + 걷히기 0.65초)
//      FX.aurora(...) 특별한 날: 오로라 (2초 남짓)
//  · 효과용 캔버스(WebGL 연결)는 하나만 만들어 돌려 씀 (휴대폰은 여러 개 만들면 오래된 것부터 끊김)
//  · "동작 줄이기" 설정이면 아무것도 하지 않음 (모든 함수가 false 를 돌려줌)
//  · 이 파일을 고치면 index.html 의 ?v= 숫자를 올려 주세요
// =============================================================
var FX = (function () {
  var STILL = !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches);
  var cv = null, gl = null, dead = STILL, progs = {}, cur = null, triBuf = null;

  // ---------- 셰이더 ----------
  var HEAD = "#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n" +
    "uniform vec2 R; uniform float K, T;\n" +                              // R = 캔버스 크기(픽셀) · K = CSS 1px 이 몇 픽셀인지 · T = 시간(초)
    "float h1(vec2 p){ p = fract(p * vec2(.1031, .1130)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }\n" +
    "float vn(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f); return mix(mix(h1(i), h1(i + vec2(1., 0.)), f.x), mix(h1(i + vec2(0., 1.)), h1(i + vec2(1.)), f.x), f.y); }\n" +
    "float fbm(vec2 p){ return vn(p) * .55 + vn(p * 2.03 + 7.1) * .29 + vn(p * 4.1 + 3.7) * .16; }\n" +
    // 반짝이: 칸마다 별 하나 (크기 · 밝기 · 깜빡임이 제각각)
    "float spark(vec2 p, float cell, float ph){ vec2 i = floor(p / cell), f = fract(p / cell) - .5; float r = h1(i); vec2 o = (vec2(h1(i + 3.1), h1(i + 8.7)) - .5) * .6; f = (f - o) * cell;" +
    " float tw = pow(max(0., sin(6.2832 * (r + ph * (.6 + r)))), 10.); float d = length(f), c = max(0., 1. - abs(f.x * f.y) * 1.6) * max(0., 1. - d / (cell * .34)); return tw * step(.45, r) * (exp(-d * d * 1.1) + c * c * .55); }\n";
  var VS_TRI = "attribute vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }";

  var FS = {
    // 로열: 홀로그램 포일 (사진 위에 얹는 투명한 빛 · 사진의 밝은 곳일수록 더 잘 비침)
    holo: "uniform vec2 M, G; uniform float I; uniform sampler2D P;\n" +
      "vec3 rb(float h){ return .5 + .5 * cos(6.2832 * (h + vec3(0., .33, .67))); }\n" +
      "void main(){ vec2 uv = gl_FragCoord.xy / R, p = gl_FragCoord.xy / K; vec3 ph = texture2D(P, vec2(uv.x, 1. - uv.y)).rgb; float l = dot(ph, vec3(.3, .59, .11));\n" +
      " float tl = M.x * .95 + M.y * .6, d = dot(p, vec2(.86, .51)), wv = fbm(p / 90.) * .35;\n" +
      " vec3 c1 = rb(d / 230. + tl * 1.1 + wv);\n" +
      " float s = pow(.5 + .5 * cos(6.2832 * (d / 400. - tl * .75 + wv * .4)), 6.);\n" +                // 기울이면 훑고 지나가는 무지개 띠
      // 마름모 면: 로열 바탕과 같은 무늬 · 면마다 각도가 달라 기울일 때 따로따로 번쩍
      " vec2 q = vec2(p.x + p.y, p.x - p.y) / 34., id = floor(q), f = fract(q) - .5; float n = h1(id);\n" +
      " float fc = pow(max(0., cos(6.2832 * (n + tl * 1.3))), 14.) * (.55 + .45 * f.x + .45 * f.y), ln = smoothstep(.46, .5, max(abs(f.x), abs(f.y)));\n" +
      " float gr = .82 + .18 * sin(dot(p, vec2(-.51, .86)) * 2.4);\n" +                                  // 포일의 가는 결
      " float g = length((p - G) / vec2(1., 1.15)), gl = exp(-g * g / 15000.);\n" +                        // 손가락 쪽 반사광
      " float lit = .42 + .58 * l;\n" +
      " vec3 c = c1 * (.07 + .5 * s + .16 * gl) * gr * lit;\n" +
      " c += mix(vec3(1., .86, .42), c1, .45) * (fc * .34 + ln * (.05 + .2 * s + .16 * gl)) * lit;\n" +
      " c += vec3(1., .96, .84) * gl * .2;\n" +
      " c += vec3(1., .94, .74) * (spark(p, 23., tl * 1.4 + T * .06) + .8 * spark(p + 41., 37., tl + T * .09 + .3)) * (.45 + .55 * l);\n" +
      " c = min(c * I, 1.); gl_FragColor = vec4(c, min(1., max(c.r, max(c.g, c.b)))); }",

    // 공항: LED 전광판 (열릴 때 굵은 LED → 단계별로 촘촘해져 선명한 사진으로) + 번짐 + 아주 약한 색 어긋남 + 화면 갱신 빛
    led: "uniform float C, S; uniform sampler2D P, B;\n" +                                                  // C = LED 한 칸(픽셀) · S = 선명도 0 → 1
      "vec3 px(vec2 u){ return texture2D(P, vec2(u.x, 1. - u.y)).rgb; }\n" +
      "void main(){ vec2 uv = gl_FragCoord.xy / R, q = floor(gl_FragCoord.xy / C), f = fract(gl_FragCoord.xy / C) - .5, e = uv - .5; vec2 ce = (q + .5) * C / R;\n" +
      " vec2 ca = e * dot(e, e) * .011; vec3 full = vec3(px(uv + ca).r, px(uv).g, px(uv - ca).b);\n" +
      " vec2 h = C / R * .25; vec3 cell = (px(ce + h) + px(ce - h) + px(ce + vec2(h.x, -h.y)) + px(ce + vec2(-h.x, h.y))) * .25;\n" +
      " float d = length(f), dt = 1. - smoothstep(.34, .52, d), glw = exp(-d * d * 5.);\n" +
      " vec3 led = cell * (.1 + 1.02 * dt + .16 * glw) * (.97 + .06 * h1(q));\n" +
      " vec3 fin = full * (.885 + .15 * dt);\n" +
      " vec3 c = mix(led, fin, S);\n" +
      " vec3 b = texture2D(B, vec2(uv.x, 1. - uv.y)).rgb; c += max(b - .42, 0.) * mix(.6, .26, S);\n" +      // 밝은 곳이 번짐
      " float sy = 1.25 - fract(T / 4.5) * 2.6, sc = uv.y - sy; c += (vec3(1., .9, .6) * .1 + c * .14) * exp(-sc * sc * 900.) + c * .07 * smoothstep(.22, 0., sc) * step(0., sc);\n" +
      " c *= .99 + .01 * sin(T * 47.); c *= 1. - .22 * dot(e, e) * 1.6; gl_FragColor = vec4(c, 1.); }",

    // 테마 전환 공통: A = 덮는 정도 0 → 1 · Z = 걷히는 정도 0 → 1
    wroyale: "uniform float A, Z; uniform vec2 O;\n" +
      "void main(){ vec2 uv = gl_FragCoord.xy / R, p = gl_FragCoord.xy / K; float n = (vn(p / 150.) - .5) * .12 + (vn(p / 48. + T) - .5) * .022;\n" +
      " float s = (uv.x * .42 + uv.y * .58) + n, ea = A * 1.28 - .12, ez = Z * 1.28 - .12, da = ea - s, dz = s - ez;\n" +
      " float in1 = smoothstep(0., .012, da) * smoothstep(0., .012, dz);\n" +
      " vec2 q = vec2(p.x + p.y, p.x - p.y) / 33.94, f = abs(fract(q) - .5); float ln = smoothstep(.465, .5, max(f.x, f.y));\n" +
      " vec3 base = mix(vec3(.122, .145, .388), vec3(.235, .275, .73), exp(-dot(uv - vec2(.5, .62), (uv - vec2(.5, .62)) * vec2(2.2, 4.))) * .8) + ln * .05;\n" +
      " float g = (exp(-abs(da) * 20.) * step(A, .999) + exp(-abs(dz) * 20.) * step(.001, Z));\n" +
      " float nr = exp(-abs(da) * 5.) * step(A, .999) + exp(-abs(dz) * 5.) * step(.001, Z);\n" +
      " float sp = spark(p + vec2(0., -T * 60.), 17., T * 1.1) + spark(p * 1.0 + vec2(T * 22., -T * 95.) + 31., 27., T * 1.5 + .4) * 1.5;\n" +
      " vec3 gold = vec3(1., .82, .25); vec3 add = gold * g * .85 + vec3(1., .95, .75) * g * g * g * .28 + mix(gold, vec3(1., .5, .95), step(.8, h1(floor(p / 27.)))) * sp * (nr * 1.5 + in1 * .5);\n" +
      " float a = in1; vec3 c = base * a + add; gl_FragColor = vec4(min(c, 1.), clamp(max(a, max(add.r, add.g)), 0., 1.)); gl_FragColor.rgb = min(gl_FragColor.rgb, gl_FragColor.a); }",
    wairport: "uniform float A, Z; uniform vec2 O;\n" +
      "void main(){ vec2 p = vec2(gl_FragCoord.x, R.y - gl_FragCoord.y) / K, sz = vec2(floor(R.x / K / 9. + .5), 0.); sz.x = R.x / K / 9.; sz.y = sz.x * 1.36; vec2 id = floor(p / sz), f = fract(p / sz), n = R / K / sz;\n" +
      " float o = (id.x / n.x * .4 + id.y / n.y * .6) * .62 + h1(id + 5.) * .1, a = clamp((A - o) / .28, 0., 1.), z = clamp((Z - o) / .28, 0., 1.); a = a * a * (3. - 2. * a); z = z * z * (3. - 2. * z);\n" +
      " float in1 = step(f.y, a) * step(z, f.y) * step(.001, a); if (z > .999) in1 = 0.;\n" +
      " vec3 c = mix(vec3(.112, .12, .14), vec3(.082, .09, .105), step(.5, f.y)); c *= 1. - .75 * (1. - smoothstep(.0, .016, abs(f.y - .5)));\n" +
      " vec2 b = min(f, 1. - f) * sz; c = mix(vec3(.03), c, smoothstep(.6, 1.4, min(b.x, b.y)));\n" +
      // 넘어가는 순간마다 글자 조각이 바뀌는 노란 LED
      " float fl = floor(T * 14. + h1(id) * 9.), busy = step(.02, a) * step(a, .98) + step(.02, z) * step(z, .98); vec2 g = floor(f * vec2(5., 7.)), gf = fract(f * vec2(5., 7.)) - .5;\n" +
      " float on = step(.55, h1(g + id * 13. + fl * .73)) * step(1., g.x) * step(g.x, 3.) * step(1., g.y) * step(g.y, 5.) * step(.5, h1(id + 2.));\n" +
      " c += vec3(1., .776, .102) * on * (1. - smoothstep(.25, .45, length(gf))) * (.16 + .74 * min(busy, 1.));\n" +
      " float e = (1. - smoothstep(0., .05, abs(f.y - a))) * step(.001, a) * step(a, .999) + (1. - smoothstep(0., .05, abs(f.y - z))) * step(.001, z) * step(z, .999); c += vec3(1., .85, .45) * e * .5;\n" +
      " gl_FragColor = vec4(min(c, 1.) * in1, in1); }",
    wclassic: "uniform float A, Z; uniform vec2 O;\n" +
      "void main(){ vec2 p = gl_FragCoord.xy / K, s = R / K; float m = length(max(O, s - O)) * 1.12, n = (fbm(p / 110. + T * .4) - .5) * 70., d = length(p - O) + n * smoothstep(0., 160., length(p - O));\n" +
      " float ra = A * (m + 90.) - 20., rz = Z * (m + 90.) - 40., in1 = smoothstep(0., 2.5, ra - d) * smoothstep(0., 2.5, d - rz);\n" +
      " float w = exp(-max(0., ra - d) / 70.) * step(A, .999) + exp(-max(0., d - rz) / 70.) * step(.001, Z);\n" +
      " vec3 c = mix(vec3(1., .965, .975), mix(vec3(1., .74, .8), vec3(1., .42, .55), w), min(1., w * .95 + .06)); c += .08 * spark(p, 26., T * 1.2);\n" +
      " gl_FragColor = vec4(min(c, 1.) * in1, in1); }",

    // 특별한 날: 오로라 · E = 진행 0 → 1 · Q = 1 이면 누른 칸에서 퍼짐 / 0 이면 위에서 커튼처럼 흐름
    aurora: "uniform vec3 X, Y; uniform vec2 O; uniform float E, Q;\n" +
      "void main(){ vec2 p = gl_FragCoord.xy / K, s = R / K, uv = gl_FragCoord.xy / R; vec2 v = p - O; float d = length(v), m = length(max(O, s - O));\n" +
      " float w = fbm(vec2(p.x / 120. + T * .35, p.y / 330. - T * .25)), cu = fbm(vec2(p.x / 46. + w * 3.2 - T * .3, p.y / 520. + T * .12));\n" +
      " float rib = smoothstep(.3, .78, cu) * (.55 + .45 * sin(p.x / 9. + w * 16.));\n" +
      " float env = smoothstep(0., .18, E) * (1. - smoothstep(.45, 1., E));\n" +
      " float r = (1. - pow(1. - min(E * 1.25, 1.), 3.)) * m * 1.1, ring = exp(-pow((d - r) / 46., 2.)) * (1. - smoothstep(.3, .85, E)), fill = smoothstep(r, r * .35, d) ;\n" +
      " float top = smoothstep(.18, 1., uv.y + (w - .5) * .35);\n" +
      " float a = mix(top * (.16 + .5 * rib) * env * .62, (fill * (.14 + .5 * rib) * env + ring * .62) * .85, Q);\n" +
      " vec3 c = mix(X, Y, clamp(w * 1.5 - .25 + (uv.x - .5) * .35, 0., 1.)); float sp = spark(p - vec2(0., T * 26.), 24., T * .9) * env * mix(top, fill + ring, Q);\n" +
      " a = clamp(a + sp * .8, 0., .9); c = mix(c, vec3(1.), clamp(sp * .7, 0., 1.)); gl_FragColor = vec4(c * a, a); }"
  };

  // 삭제 먼지: 점 하나하나의 움직임을 전부 GPU 에서 계산 (JS 는 시간만 넘김)
  var VS_DUST = "attribute vec4 a; attribute vec4 c; uniform vec2 R, O, D; uniform float K, T, Z, W; varying vec4 v;\n" +      // a = 카드 안 자리(px) · 씨앗 2개 / D = (쓸고 가는 시간, 부서지는 폭)
    "void main(){ float b = (a.x + a.z * D.y) / (W + D.y) * D.x, L = .42 + .5 * a.w, l = (T - b) / L; float k = clamp(l, 0., 1.), e = 1. - (1. - k) * (1. - k);\n" +
    " vec2 q = O + a.xy; q.x += e * (34. + 96. * a.w) + sin(a.z * 40. + k * 6.) * 9. * k; q.y += -e * (22. + 92. * a.z) + 46. * k * k * a.w + cos(a.w * 50. + k * 5.) * 8. * k;\n" +
    " float al = step(0., l) * (1. - k) * smoothstep(0., .04, l + .001); gl_PointSize = max(1., Z * K * (1. - .62 * k)); vec2 n = q * K / R * 2. - 1.; gl_Position = al > 0. ? vec4(n.x, -n.y, 0., 1.) : vec4(3., 3., 0., 1.);\n" +
    " v = vec4(c.rgb, al * c.a); }";
  var FS_DUST = "precision mediump float; varying vec4 v; void main(){ gl_FragColor = vec4(v.rgb * v.a, v.a); }";

  // ---------- 공통 ----------
  function boot() {
    if (dead) return false;
    if (gl) return !gl.isContextLost();
    try {
      cv = document.createElement("canvas");
      cv.className = "fxcv"; cv.width = cv.height = 1;
      cv.setAttribute("aria-hidden", "true");
      // failIfMajorPerformanceCaveat: 그래픽 칩 없이 흉내만 내는 기기(버벅임)면 켜지 않고 CSS 연출을 씀
      gl = cv.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true });
    } catch (e) { gl = null; }
    if (!gl) { dead = true; return false; }
    cv.addEventListener("webglcontextlost", function (e) { e.preventDefault(); progs = {}; triBuf = null; stop(true); });
    return true;
  }
  function prog(name) {
    if (progs[name]) return progs[name];
    function sh(type, src) { var s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; }
    var o = { p: gl.createProgram(), u: {}, ok: null }, dust = name === "dust";
    o.vs = sh(gl.VERTEX_SHADER, dust ? VS_DUST : VS_TRI);
    o.fs = sh(gl.FRAGMENT_SHADER, dust ? FS_DUST : HEAD + FS[name]);
    gl.attachShader(o.p, o.vs); gl.attachShader(o.p, o.fs);
    gl.bindAttribLocation(o.p, 0, "a"); if (dust) gl.bindAttribLocation(o.p, 1, "c");
    gl.linkProgram(o.p);
    return (progs[name] = o);
  }
  // 결과 확인은 처음 쓸 때만 (미리 만들어 둘 때 물어보면 그 순간 화면이 멈춤)
  function ready(name) {
    var o = prog(name);
    if (o.ok === null) {
      o.ok = !!gl.getProgramParameter(o.p, gl.LINK_STATUS);
      if (!o.ok && !gl.isContextLost()) console.warn("[TIMELINE fx]", name, gl.getShaderInfoLog(o.fs) || gl.getShaderInfoLog(o.vs) || gl.getProgramInfoLog(o.p));
    }
    return o.ok ? o : null;
  }
  function texture(src) {
    var t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
    [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]].forEach(function (x) { gl.texParameteri(gl.TEXTURE_2D, x[0], x[1]); });
    return t;
  }
  // 캔버스 크기: CSS 크기 × 화면 배율 (최대 배율 · 최대 픽셀 수를 넘지 않게)
  function size(r, w, h) {
    var k = Math.min(window.devicePixelRatio || 1, r.dpr || 2) * r.scale;
    k = Math.min(k, Math.sqrt((r.maxPx || 1300000) / Math.max(1, w * h)));
    r.k = k; r.w = w; r.h = h;
    cv.width = Math.max(1, Math.round(w * k)); cv.height = Math.max(1, Math.round(h * k));
    cv.style.width = w + "px"; cv.style.height = h + "px";
  }
  // 효과 시작: { name, parent, box:{l,t,w,h}, tex:[그림…], ms(0 = 계속), frame(u, t초, r), end(끊겼는지) }
  function start(r) {
    if (!boot()) return null;
    stop(true);
    var o = ready(r.name);
    if (!o) return null;
    r.o = o; r.scale = 1; r.t0 = 0; r.n = 0; r.slow = 0; r.tx = [];
    try {
      (r.tex || []).forEach(function (s) { r.tx.push(texture(s)); });
      if (gl.getError()) throw 0;
    } catch (e) { r.tx.forEach(function (t) { gl.deleteTexture(t); }); return null; }
    cv.style.cssText = "left:" + r.box.l + "px;top:" + r.box.t + "px;";
    cv.className = "fxcv " + (r.cls || "");
    size(r, r.box.w, r.box.h);
    if (r.init) r.init(r);
    r.parent.appendChild(cv);
    cur = r;
    draw(r, 0);                                                  // 첫 장면은 바로 그림 (빈 캔버스가 한 번 비치지 않게)
    r.raf = requestAnimationFrame(function f(now) {
      if (cur !== r) return;
      r.raf = requestAnimationFrame(f);
      if (!r.t0) { r.t0 = r.last = now; }
      var dt = now - r.last; r.last = now;
      if (dt > 250) r.t0 += dt - 16;                              // 앱이 뒤로 갔다 온 사이는 건너뜀
      var t = now - r.t0;
      if (r.ms && t >= r.ms) { stop(false); return; }
      if (!r.ms && !guard(r, dt)) return;
      if (r.fps && r.fps() === 30 && (r.odd = !r.odd) && dt < 24) return;
      draw(r, t / 1000);
    });
    return r;
  }
  // 계속 도는 효과만: 느린 기기면 해상도를 낮추고, 그래도 느리면 끔 (예전 화면으로)
  function guard(r, dt) {
    if (FX.noGuard || dt <= 0 || dt > 250) return true;
    if (++r.n < 12) return true;                                 // 열리는 순간의 버벅임은 셈에서 뺌
    r.slow = r.slow * .92 + dt * .08;
    if (r.n < 40 || r.slow < 42) return true;
    if (r.scale < .5) { stop(true); return false; }
    r.scale *= .7; r.n = 12; r.slow = 0;
    size(r, r.w, r.h);
    return true;
  }
  function draw(r, t) {
    if (gl.isContextLost()) return;
    var o = r.o;
    gl.viewport(0, 0, cv.width, cv.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(o.p);
    function u(n, a, b, c) {
      var l = n in o.u ? o.u[n] : (o.u[n] = gl.getUniformLocation(o.p, n));
      if (!l) return;
      if (c !== undefined) gl.uniform3f(l, a, b, c); else if (b !== undefined) gl.uniform2f(l, a, b); else gl.uniform1f(l, a);
    }
    u("R", cv.width, cv.height); u("K", r.k); u("T", t);
    r.tx.forEach(function (x, i) {
      gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, x);
      var n = i ? "B" : "P", l = n in o.u ? o.u[n] : (o.u[n] = gl.getUniformLocation(o.p, n));
      if (l) gl.uniform1i(l, i);
    });
    r.frame(u, t, r);
    if (r.buf) {
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindBuffer(gl.ARRAY_BUFFER, r.buf);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
      gl.drawArrays(gl.POINTS, 0, r.count);
    } else {
      gl.disable(gl.BLEND);
      if (!triBuf) { triBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, triBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW); }
      gl.bindBuffer(gl.ARRAY_BUFFER, triBuf);
      gl.disableVertexAttribArray(1); gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
  }
  function stop(cut) {
    var r = cur;
    if (!r) return;
    cur = null;
    cancelAnimationFrame(r.raf);
    if (cv.parentNode) cv.parentNode.removeChild(cv);
    r.tx.forEach(function (t) { gl.deleteTexture(t); });
    if (r.buf) gl.deleteBuffer(r.buf);
    cv.width = cv.height = 1;                                    // 그림 메모리 비움
    if (r.end) r.end(!!cut);
  }
  function screenBox() { return { l: 0, t: 0, w: window.innerWidth, h: window.innerHeight }; }
  function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }

  // ---------- 사진 크게 보기 ----------
  //  · 로열: 빛이 천천히 혼자 흐르고, 손가락(마우스)을 대면 그쪽으로 따라옴 (카드 자체는 움직이지 않음)
  //  · 공항: 사진을 LED 로 직접 그림. 움직이는 그림(GIF 등)은 멈춰 버리므로 예전 CSS 전광판 그대로
  var vw = null;
  function isMoving(src) {                                       // 움직이는 그림인지 (GIF · 움직이는 WebP · PNG)
    if (/^data:image\/gif/i.test(src)) return true;
    var i = src.indexOf("base64,");
    if (i < 0) return false;
    try { return /ANIM|acTL/.test(atob(src.substr(i + 7, 1200))); } catch (e) { return false; }
  }
  function photoBox(img) {                                       // 사진이 실제로 그려진 자리 (위아래 · 좌우 빈 곳 빼고)
    var w = img.clientWidth, h = img.clientHeight, s = Math.min(w / img.naturalWidth, h / img.naturalHeight), pw = img.naturalWidth * s, ph = img.naturalHeight * s;
    return { l: img.offsetLeft + (w - pw) / 2, t: img.offsetTop + (h - ph) / 2, w: pw, h: ph };
  }
  function small(img, max) {
    var k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    var g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  function view(theme, el) {                                     // el = { ph, img, bg }
    viewStop();
    if ((theme !== "royale" && theme !== "airport") || !el.img.naturalWidth || !boot()) return false;
    var led = theme === "airport";
    if (led && isMoving(el.img.src)) return false;
    var box = photoBox(el.img), v = { el: el, led: led, x: 0, y: 0, tx: 0, ty: 0, gx: box.w / 2, gy: box.h / 2, g: 0, at: 0, born: performance.now(), off: [] };
    if (box.w < 8 || box.h < 8) return false;
    function on(t, n, f) { t.addEventListener(n, f, { passive: true }); v.off.push(function () { t.removeEventListener(n, f); }); }
    var r = {
      name: led ? "led" : "holo", parent: el.ph, box: box, cls: led ? "led" : "holo", ms: 0,
      dpr: led ? 3 : 2, maxPx: led ? 1900000 : 1100000,
      fps: function () { return performance.now() - Math.max(v.at, v.born) > (led ? 1600 : 4000) ? 30 : 60; },   // 만지지 않으면 절반만 그림 (배터리)
      end: function (cut) { if (cut && vw === v) viewStop(); }
    };
    if (led) {
      // 텍스처 한계(대개 4096)보다 큰 사진은 줄여서 · 번짐용은 아주 작게 줄인 것 하나 더
      var big = small(el.img, Math.min(2048, gl.getParameter(gl.MAX_TEXTURE_SIZE)));
      var b1 = small(el.img, 40);
      r.tex = [big, b1];
      r.frame = function (u, t, rr) {
        var st = [13, 9, 6, 4, 3], i = Math.min(4, Math.floor(Math.max(0, t - .22) / .13));   // LED 한 칸 크기(CSS px): 굵게 → 촘촘하게
        u("C", Math.max(2, Math.round(st[i] * rr.k)));
        u("S", clamp((t - .62) / .3, 0, 1));
      };
    } else {
      r.tex = [small(el.img, 256)];
      r.frame = function (u, t, rr) {
        var now = performance.now(), idle = clamp((now - v.at - 900) / 1400, 0, 1);
        if (!v.at) idle = 1;
        var ax = Math.sin(t * .62) * .75, ay = Math.cos(t * .47) * .5;              // 가만히 둘 때 저절로 흐르는 기울기
        var wx = v.tx + (ax - v.tx) * idle, wy = v.ty + (ay - v.ty) * idle;
        v.x += (wx - v.x) * .12; v.y += (wy - v.y) * .12;
        u("M", v.x, v.y);
        u("G", (v.x * .5 + .5) * rr.w, (v.y * .5 + .5) * rr.h);
        u("I", clamp((t - .18) / .5, 0, 1));
      };
      var touch = function (e) {
        if (e.target.closest && e.target.closest(".kv-x, a")) return;
        var b = el.ph.getBoundingClientRect();
        v.tx = clamp((e.clientX - b.left) / b.width * 2 - 1, -1, 1); v.ty = clamp(1 - (e.clientY - b.top) / b.height * 2, -1, 1); v.at = performance.now();
      };
      on(el.bg, "pointerdown", touch); on(el.bg, "pointermove", touch);
    }
    on(window, "resize", function () { if (cur !== r) return; var b = photoBox(el.img); cv.style.left = b.l + "px"; cv.style.top = b.t + "px"; size(r, b.w, b.h); });
    vw = v;
    if (!start(r)) { viewStop(); return false; }
    return true;
  }
  function viewStop() {
    var v = vw;
    if (!v) return;
    vw = null;
    v.off.forEach(function (f) { f(); });
    if (cur && (cur.name === "holo" || cur.name === "led")) stop(false);
  }

  // ---------- 삭제 먼지 ----------
  //  · 진짜 카드는 잡티 무늬 마스크로 왼쪽부터 갉아 없애고, 같은 자리 · 같은 색의 알갱이를 WebGL 로 날림
  //    (화면을 사진으로 찍는 방식이 아니라서 글꼴이 깨지거나 사파리에서 막히지 않음)
  //  · 카드 색: 바탕 · 글자를 작은 캔버스에 대충 따라 그려서 알갱이 색으로 씀
  var DUST_SWEEP = .62, DUST_BAND = 70, DUST_PAD = 26;
  function sketch(card, b) {
    var c = document.createElement("canvas"), g;
    c.width = Math.max(1, Math.ceil(b.width)); c.height = Math.max(1, Math.ceil(b.height));
    g = c.getContext("2d", { willReadFrequently: true });
    function fill(el) {
      var s = getComputedStyle(el), r = el.getBoundingClientRect(), col = s.backgroundColor;
      if (s.visibility === "hidden" || +s.opacity === 0 || !r.width || s.webkitBackgroundClip === "text" || s.backgroundClip === "text") return;
      if (/^(transparent|rgba\(0, 0, 0, 0\))$/.test(col)) { var m = /gradient/.test(s.backgroundImage) && s.backgroundImage.match(/rgba?\([^)]*\)/g); col = m && m.filter(function (x) { return !/, 0(\.\d+)?\)$/.test(x) || /^rgb\(/.test(x); }).pop(); }
      if (!col) return;
      g.fillStyle = col; g.fillRect(r.left - b.left, r.top - b.top, r.width, r.height);
    }
    fill(card);
    [].slice.call(card.querySelectorAll("*"), 0, 90).forEach(function (el) { if (!(el instanceof SVGElement)) fill(el); });
    var w = document.createTreeWalker(card, NodeFilter.SHOW_TEXT), n, k = 0;
    while ((n = w.nextNode()) && k++ < 80) {
      if (!n.nodeValue.trim()) continue;
      var rg = document.createRange(); rg.selectNodeContents(n);
      var r = rg.getBoundingClientRect(), s = getComputedStyle(n.parentNode);
      if (!r.width) continue;
      g.font = s.fontWeight + " " + s.fontSize + " " + s.fontFamily; g.fillStyle = s.color; g.textBaseline = "middle";
      g.fillText(n.nodeValue, r.left - b.left, r.top - b.top + r.height / 2, r.width + 2);
    }
    return g.getImageData(0, 0, c.width, c.height);
  }
  function rgbOf(col) {                                          // 어떤 모양의 색 글자든 → [r, g, b] (0 ~ 1)
    var c = document.createElement("canvas"), g = c.getContext("2d"), d;
    c.width = c.height = 1; g.fillStyle = col; g.fillRect(0, 0, 1, 1); d = g.getImageData(0, 0, 1, 1).data;
    return d[3] < 20 ? [1, 1, 1] : [d[0] / 255, d[1] / 255, d[2] / 255];
  }
  function lum(c) { return c[0] * .3 + c[1] * .59 + c[2] * .11; }
  function dustMask(W, H) {                                      // [투명 W][잡티 띠][불투명 W] — 왼쪽에서 오른쪽으로 밀면 갉아 먹힘 (절반 크기로 만들어 늘려 씀)
    var c = document.createElement("canvas"), s = .5, w = Math.ceil((2 * W + DUST_BAND) * s), h = Math.ceil(H * s), g, d, i, x, y;
    c.width = w; c.height = h; g = c.getContext("2d"); d = g.createImageData(w, h);
    for (y = 0, i = 3; y < h; y++) for (x = 0; x < w; x++, i += 4) { var p = (x / s - W) / DUST_BAND; d.data[i] = p <= 0 ? 0 : p >= 1 || Math.random() < p ? 255 : 0; }
    g.putImageData(d, 0, 0);
    return c;
  }
  function dust(card, delay) {                                   // delay(ms) 뒤에 바스러지기 시작. 할 수 없으면 false → app.js 가 예전 CSS 로
    if (!card.animate || !boot() || !ready("dust")) return false;
    var b = card.getBoundingClientRect();
    if (b.width < 8 || b.height < 8 || b.bottom < 0 || b.top > window.innerHeight) return false;
    var img, step, data = [], x, y, ac, pl;
    try { img = sketch(card, b); ac = rgbOf(getComputedStyle(card).getPropertyValue(document.documentElement.classList.contains("airport") ? "--acc" : "--hot").trim() || "#ff5a7a"); pl = lum(rgbOf(getComputedStyle(document.documentElement).backgroundColor)); } catch (e) { return false; }
    step = clamp(Math.sqrt(b.width * b.height / 3600), 3, 9);
    for (y = step / 2; y < b.height; y += step) for (x = step / 2; x < b.width; x += step) {
      var px = clamp(x + (Math.random() - .5) * step, 0, b.width - 1), py = clamp(y + (Math.random() - .5) * step, 0, b.height - 1), i = ((py | 0) * img.width + (px | 0)) * 4;
      if (img.data[i + 3] < 40) continue;
      // 흑백(떨릴 때 이미 색이 빠진 카드와 같은 색) + 열 알 중 네 알은 테마 색 → 카드에서 빠진 색이 흩날리는 느낌
      //  · 화면 바탕과 밝기가 비슷하면(흰 바탕의 흰 카드) 안 보이므로 반대쪽으로 조금 밀어 줌
      var l = lum([img.data[i] / 255, img.data[i + 1] / 255, img.data[i + 2] / 255]), m = Math.random();
      if (Math.abs(l - pl) < .24) l = pl > .5 ? pl - .24 - m * .2 : pl + .24 + m * .2;
      if (Math.random() < .4) data.push(px, py, Math.random(), Math.random(), ac[0], ac[1], ac[2], 1);
      else data.push(px, py, Math.random(), Math.random(), l, l, l, 1);
    }
    if (!data.length) return false;
    var arr = new Float32Array(data), url = "", gone = false;
    dustMask(b.width + DUST_PAD * 2, b.height + DUST_PAD * 2).toBlob(function (bl) {
      if (!bl || gone) return;
      url = URL.createObjectURL(bl);
      var im = new Image(); im.src = url;
      im.onload = function () { im.ok = true; }; dust._im = im;
    });
    bgRest = performance.now() + 1500;                            // 삭제가 시작되면 움직이는 배경은 바로 쉼 (준비가 늦어지지 않게)
    var tries = 0;
    setTimeout(function go() {
      if (!(dust._im && dust._im.ok) && tries++ < 8) { setTimeout(go, 30); return; }   // 마스크 그림이 아직이면 0.24초까지 기다림
      var done = function () { gone = true; if (url) setTimeout(function () { URL.revokeObjectURL(url); }, 2500); dust._im = null; };
      var W = b.width + DUST_PAD * 2, H = b.height + DUST_PAD * 2, top = Math.max(-40, b.top - 150), bot = Math.min(window.innerHeight + 40, b.bottom + 70);
      var ok = dust._im && dust._im.ok && card.isConnected;
      if (ok) {
        var st = card.style, sz = (2 * W + DUST_BAND) + "px " + H + "px", from = (-DUST_PAD - W - DUST_BAND) + "px " + -DUST_PAD + "px", to = -DUST_PAD + "px " + -DUST_PAD + "px";
        [["maskImage", 'url("' + url + '")'], ["maskRepeat", "no-repeat"], ["maskSize", sz], ["maskOrigin", "border-box"], ["maskClip", "no-clip"], ["maskPosition", to]].forEach(function (p) {
          st["webkit" + p[0].charAt(0).toUpperCase() + p[0].slice(1)] = p[1]; st[p[0]] = p[1];
        });
        card.animate([{ maskPosition: from, webkitMaskPosition: from }, { maskPosition: to, webkitMaskPosition: to }], { duration: DUST_SWEEP * 1000, fill: "both" });
        card.animate([{ opacity: 1 }, { opacity: 1, offset: .82 }, { opacity: 0 }], { duration: DUST_SWEEP * 1000, fill: "both" });   // 끝에 카드 밖 그림자가 남지 않게
        ok = !!start({
          name: "dust", parent: document.body, cls: "fixed", box: { l: 0, t: top, w: window.innerWidth, h: bot - top }, ms: 1250, dpr: 2, count: arr.length / 8,
          init: function (r) { r.buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, r.buf); gl.bufferData(gl.ARRAY_BUFFER, arr, gl.STATIC_DRAW); },
          frame: function (u) { u("O", b.left, b.top - top); u("D", DUST_SWEEP, DUST_BAND); u("Z", step * 1.02); u("W", b.width); }
        });
      } else card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: "forwards" });   // 준비가 안 됐으면 그냥 사라짐
      done();
    }, delay);
    return true;
  }

  // ---------- 테마 전환 ----------
  //  · 새 테마 색으로 화면을 덮음 → 다 덮인 순간 swap() 으로 실제 테마를 바꿈 → 걷힘
  //  · 무슨 일이 있어도 swap 은 꼭 한 번 불림 (중간에 끊기거나 앱이 뒤로 가도)
  var WIPE_IN = 650, WIPE_OUT = 650;                            // (v172) 덮는 시간 · 걷히는 시간 (1000 = 1초)
  function wipe(theme, x, y, swap) {
    if (!FS["w" + theme]) return false;
    var did = false, t1 = 0, safe;
    function go() { if (did) return; did = true; clearTimeout(safe); swap(); }
    var r = start({
      name: "w" + theme, parent: document.body, cls: "fixed block", box: screenBox(), ms: 4000, dpr: 1.5, maxPx: 900000,
      frame: function (u, t, rr) {
        var ms = t * 1000, a = clamp(ms / WIPE_IN, 0, 1), z = 0;
        if (a >= 1) {
          if (!did) { if (rr.full) go(); rr.full = true; t1 = 0; }                  // 다 덮인 장면이 화면에 나간 다음에 바꿈 (바꾸느라 멈칫해도 안 보임)
          else { if (!t1) t1 = ms; z = clamp((ms - t1) / WIPE_OUT, 0, 1); if (z >= 1) rr.ms = 1; }
        }
        u("A", a * (1.15 - .15 * a)); u("Z", z * (1.15 - .15 * z)); u("O", x, rr.h - y);
      },
      end: function () { go(); }
    });
    if (!r) return false;
    safe = setTimeout(go, WIPE_IN + 1200);
    return true;
  }

  // ---------- 특별한 날 ----------
  var AUR = { classic: [[.66, .93, .45], [.7, .58, 1]], royale: [[1, .78, .2], [1, .95, .62]], airport: [[.25, .95, .72], [.45, .5, 1]] };
  function aurora(theme, x, y) {                                 // x, y 가 있으면 그 자리에서 퍼짐 / 없으면 위에서 은은하게
    if (cur) return false;
    var c = AUR[theme] || AUR.classic, burst = x !== undefined, ms = burst ? 1700 : 2400;
    return !!start({
      name: "aurora", parent: document.body, cls: "fixed" + (theme === "classic" ? "" : " lit"), box: screenBox(), ms: ms, dpr: 1, maxPx: 500000,   // 흐릿한 빛이라 낮은 해상도로 충분
      frame: function (u, t, r) {
        u("X", c[0][0], c[0][1], c[0][2]); u("Y", c[1][0], c[1][1], c[1][2]);
        u("O", burst ? x : r.w / 2, burst ? r.h - y : r.h); u("E", Math.min(1, t * 1000 / ms)); u("Q", burst ? 1 : 0);
      }
    });
  }

  // ---------- 움직이는 배경 (v172) ----------
  //  · 로열: 금빛 · 엘릭서 가루가 천천히 떠오르고 은은한 조명이 흔들림 / 공항: 구름 위를 나는 밤하늘 (지평선 빛은 노을색 · 특별한 날은 하늘색)
  //  · 무늬(마름모 · 점)는 예전처럼 CSS 바탕이 그리고, 이 캔버스는 그 위 · 내용 아래에 얹힘
  //  · 날짜 화면 위에 붙는 날짜 칸(.hero-day)은 자기 바탕이 불투명해서 그 자리만 네모나게 끊김 → 같은 장면을 칸 안에도 옮겨 그려 이어지게
  //  · 배터리: 1초에 30장(30초 동안 안 만지면 15장) · 낮은 해상도 · 창이 열려 있거나 앱이 뒤에 있으면 멈춤 · 느린 기기면 해상도를 낮추다 끔
  //  · 효과용 캔버스와 따로 씀 (효과가 나오는 동안에도 배경이 남아 있어야 해서)
  var BGS = {
    royale: "void main(){ vec2 uv = gl_FragCoord.xy / R, p = gl_FragCoord.xy / K, s = R / K;\n" +
      // 위에서 비추는 조명 두 줄기: 천천히 좌우로
      " vec2 d1 = p - vec2(s.x * .16, s.y + 70.), d2 = p - vec2(s.x * .84, s.y + 70.); float a1 = atan(d1.x, -d1.y) - .2 - .3 * sin(T * .23), a2 = atan(d2.x, -d2.y) + .2 + .3 * sin(T * .19 + 1.7);\n" +
      " float b = exp(-a1 * a1 * 46.) * exp(-length(d1) / (s.y * .75)) + exp(-a2 * a2 * 46.) * exp(-length(d2) / (s.y * .75));\n" +
      " vec3 c = vec3(.5, .56, 1.) * b * .38 * smoothstep(50., 190., s.y - p.y);\n" +   // 위쪽 날짜 칸 근처는 빛을 줄임 (칸 아래 그늘이 띠로 보이지 않게)
      // 아래쪽 엘릭서 빛이 숨 쉬듯
      " c += vec3(.62, .2, .85) * exp(-uv.y * 3.4) * (.13 + .05 * sin(T * .5)) * (.6 + .8 * vn(vec2(p.x / 130. + T * .08, T * .11)));\n" +
      // 떠오르는 가루 세 겹 (가까울수록 크고 빠름)
      " float al = 0.; for (int i = 0; i < 3; i++) { float f = float(i), cell = 58. + f * 34.; vec2 q = p + vec2(sin(T * .22 + f * 2.1 + p.y / 170.) * (7. + f * 5.) + f * 37., -T * (7. + f * 6.)); vec2 id = floor(q / cell), o = fract(q / cell) - .5;\n" +
      "  float r = h1(id + f * 17.), r2 = h1(id + f * 31. + 4.); vec2 k = (o - (vec2(r, r2) - .5) * .62) * cell; float z = 1. + f * .55 + r2 * .8, d = length(k), tw = max(0., .5 + .5 * sin(T * (.7 + r) + r2 * 6.28));\n" +
      "  float m = (smoothstep(z + .6, z - .6, d) * .75 + exp(-d * d / (z * z * 7.)) * .3) * tw * step(.34, r); c += mix(vec3(1., .82, .3), vec3(1., .45, .92), step(.74, r2)) * m * .8; al += m * .5; }\n" +
      " float v = smoothstep(.45, 1.05, length((uv - .5) * vec2(1.15, 1.))) * .34; c = min(c, 1.); gl_FragColor = vec4(c * (1. - v * .4), clamp(max(max(c.r, max(c.g, c.b)), v), 0., 1.)); }",
    // 공항: 밤하늘 비행 — 지평선 너머에서 구름이 다가와 발밑으로 지나감 · 별 · 기체가 아주 살짝 좌우로 기욺 (X = 지평선 빛)
    airport: "uniform vec3 X;\n" +
      "void main(){ vec2 s = R / K, p = gl_FragCoord.xy / K - vec2(s.x * .5, s.y * .56); float ro = .045 * sin(T * .13) + .02 * sin(T * .31), cr = cos(ro), sr = sin(ro); p = vec2(p.x * cr - p.y * sr, p.x * sr + p.y * cr); p.y += 7. * sin(T * .21);\n" +
      " float tx = T * .03 + sin(T * .13) * .25, lo = step(p.y, 0.), dy = abs(p.y) + 9., z = 430. / dy;\n" +                       // z = 멀리 있는 정도 (지평선에 가까울수록 멀다)
      " vec3 c = vec3(0.); float a = 0.;\n" +
      // 밤하늘 남색 + 지평선 노을빛
      " float w = .4 + .6 * exp(-p.x * p.x / (s.x * s.x * .3)), g = (exp(-dy / 24.) * .34 + exp(-dy / 85.) * .16) * w, nb = exp(-dy / (s.y * .3)) * .5 * smoothstep(30., 230., s.y - gl_FragCoord.y / K); c = vec3(.10, .17, .40) * nb + X * g; a = max(nb * .6, g);\n" +
      // 구름 바다(아래) · 옅은 새털구름(위): 원근을 준 평면 위를 앞으로 나아감. 빛(지평선) 쪽 면은 밝고 반대쪽은 어둡게
      " vec2 q = vec2(p.x * z / 430. + tx, z); float fog = exp(-max(0., z - 2.) * .075);\n" +
      " if (lo > .5) { vec2 m = vec2(q.x * 3.1, q.y * 2.3 + T * .5); float b = fbm(m) * .72 + abs(vn(m * 2.7 + 5.) * 2. - 1.) * .2 + vn(m * 6.1) * .08, e = fbm(m + vec2(0., .34)) * .72 + .14;\n" +
      "  float cl = smoothstep(.36, .62, b), li = clamp(.42 + (b - e) * 3.2, 0., 1.); vec3 cc = mix(vec3(.10, .14, .27), vec3(.50, .59, .80), li); cc = mix(cc, X * (.35 + .65 * li), exp(-dy / 62.) * .72 * w);\n" +
      "  float k = cl * fog * (.27 + .4 * exp(-dy / (s.y * .2))); c = c * (1. - k) + cc * k; a = a * (1. - k) + k; }\n" +
      " else { float hi = smoothstep(.5, .85, fbm(vec2(q.x * 1.7 + 31., q.y * .8 + T * .14))) * fog * .2 * smoothstep(0., 40., p.y); c += mix(vec3(.36, .44, .66), X, exp(-dy / 90.) * .6) * hi; a += hi; }\n" +
      " float den = 0.;\n" +
      // 별: 위쪽 하늘에서 아주 천천히 바깥으로 흘러감 (두 겹)
      " if (p.y > 0.) for (int i = 0; i < 2; i++) { float f = float(i), k = fract(T * .012 + f * .5), m = 1. + k * .7; vec2 v = p / m / (30. + f * 12.) + floor(T * .012 + f * .5) * 13.7 + f * 51., id = floor(v), o = fract(v) - .5; float r = h1(id), d = length(o - (vec2(h1(id + 7.), h1(id + 19.)) - .5) * .7) * (30. + f * 12.) * m;\n" +
      "  float st = step(.5, r) * smoothstep(1.5, .3, d) * (.35 + .65 * h1(id + 3.)) * (.75 + .25 * sin(T * (1. + r * 2.) + r * 40.)) * smoothstep(0., .18, k) * smoothstep(1., .8, k) * smoothstep(14., 110., p.y) * (1. - den); c += vec3(.86, .91, 1.) * st * .75; a += st * .75; }\n" +
      " a = clamp(a, 0., 1.); gl_FragColor = vec4(min(c, vec3(a)), a); }"
  };
  var bg = null, bgDead = STILL, bgTouch = 0, bgRest = 0;
  function bgStop() {
    if (!bg) return;
    cancelAnimationFrame(bg.raf);
    [bg.cv, bg.hc].forEach(function (c) { if (c.parentNode) c.parentNode.removeChild(c); });
    var x = bg.g.getExtension("WEBGL_lose_context"); bg = null; if (x) x.loseContext();
  }
  function bgMake(theme) {
    var c = document.createElement("canvas"), g = null, o;
    try { g = c.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true }); } catch (e) {}
    if (!g) { bgDead = true; return; }
    function sh(type, src) { var s = g.createShader(type); g.shaderSource(s, src); g.compileShader(s); g.attachShader(o, s); return s; }
    o = g.createProgram(); sh(g.VERTEX_SHADER, VS_TRI); var fs = sh(g.FRAGMENT_SHADER, HEAD + BGS[theme]);
    g.bindAttribLocation(o, 0, "a"); g.linkProgram(o);
    if (!g.getProgramParameter(o, g.LINK_STATUS)) { if (!g.isContextLost()) console.warn("[TIMELINE fx] bg", g.getShaderInfoLog(fs)); bgDead = true; return; }
    g.useProgram(o);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    c.className = "fxbg"; c.setAttribute("aria-hidden", "true");
    var h = document.createElement("canvas"); h.className = "fxbg-hero"; h.setAttribute("aria-hidden", "true");
    var b = bg = { theme: theme, cv: c, g: g, hc: h, h2: h.getContext("2d"), u: {}, t: 20, last: 0, scale: 1, slow: 0, n: 0, w: 0, h: 0 };
    ["R", "K", "T", "X"].forEach(function (n) { b.u[n] = g.getUniformLocation(o, n); });
    c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); if (bg === b) { b.lost = true; bgStop(); } });   // 끊기면 치워 두고, 다음에 화면을 그릴 때 새로 만듦
    document.body.insertBefore(c, document.body.firstChild);
    b.raf = requestAnimationFrame(function f(now) {
      if (bg !== b) return;
      b.raf = requestAnimationFrame(f);
      var raw = b.prev ? now - b.prev : 16; b.prev = now;
      if (bgHeld()) { b.last = now; b.n = 0; return; }
      if (!FX.noGuard && raw < 250 && ++b.n > 20) {               // 느린 기기: 해상도를 낮추고, 그래도 느리면 끔
        b.slow = b.slow * .95 + raw * .05;
        if (b.n > 90 && b.slow > 42) { if (b.scale < .5) { bgDead = true; bgStop(); return; } b.scale *= .7; b.w = 0; b.n = 0; b.slow = 0; }
      }
      var dt = now - b.last;
      if (dt < (now - bgTouch > 30000 ? 62 : 29)) return;
      b.last = now; b.t += Math.min(dt, 100) / 1000;
      bgDraw();
    });
  }
  // 쉬는 때: 사진 크게 보기 · 일정/메모 창(화면 잠금) · 테마 전환 · 삭제 먼지가 나오는 동안 (마지막 장면은 그대로 보임)
  function bgHeld() { return !!vw || !!cur || performance.now() < bgRest || document.body.hasAttribute("data-lock"); }
  function bgDraw() {
    var b = bg, g = b.g, w = window.innerWidth, h = window.innerHeight;
    if (g.isContextLost()) return;
    if (b.w !== w || b.h !== h) {
      b.w = w; b.h = h;
      b.k = Math.min(Math.min(window.devicePixelRatio || 1, b.theme === "airport" ? 1.2 : 1.5) * b.scale, Math.sqrt(900000 / (w * h)));
      b.cv.width = Math.round(w * b.k); b.cv.height = Math.round(h * b.k);
      g.viewport(0, 0, b.cv.width, b.cv.height);
    }
    g.uniform2f(b.u.R, b.cv.width, b.cv.height); g.uniform1f(b.u.K, b.k); g.uniform1f(b.u.T, b.t);
    if (b.u.X) { if (document.body.classList.contains("theme-lv")) g.uniform3f(b.u.X, .31, .85, 1); else g.uniform3f(b.u.X, 1, .6, .24); }
    g.drawArrays(g.TRIANGLES, 0, 3);
    var hero = document.querySelector("#main .hero-day");
    if (!hero) return;
    if (b.hc.parentNode !== hero) hero.appendChild(b.hc);
    var r = b.hc.getBoundingClientRect(), cw = Math.max(1, Math.round(r.width * b.k)), ch = Math.max(1, Math.round(r.height * b.k));
    if (b.hc.width !== cw || b.hc.height !== ch) { b.hc.width = cw; b.hc.height = ch; } else b.h2.clearRect(0, 0, cw, ch);
    b.h2.drawImage(b.cv, r.left * b.k, r.top * b.k, r.width * b.k, r.height * b.k, 0, 0, cw, ch);
  }
  // 화면을 그릴 때마다 app.js 가 부름: 테마가 바뀌었으면 배경도 바꾸고, 새로 그려진 날짜 칸에 바로 한 장 그림 (깜빡이지 않게)
  function backdrop(theme) {
    if (bg && bg.theme !== theme) bgStop();
    if (bgDead || !BGS[theme]) return;
    if (!bg) bgMake(theme);
    if (bg) bgDraw();
  }
  ["pointerdown", "scroll", "keydown"].forEach(function (n) { window.addEventListener(n, function () { bgTouch = performance.now(); }, { passive: true, capture: true }); });

  // 처음 쓸 때 멈칫하지 않게: 한가할 때 셰이더를 하나씩 미리 만들어 둠
  function warm(theme) {
    if (dead) return;
    var list = (theme === "royale" ? ["holo"] : theme === "airport" ? ["led"] : []).concat(["dust", "aurora", "wroyale", "wairport", "wclassic"]);
    var idle = window.requestIdleCallback || function (f) { return setTimeout(f, 120); };
    (function next() { idle(function () { if (!list.length || !boot()) return; prog(list.shift()); next(); }); })();
  }

  return { view: view, viewStop: viewStop, dust: dust, wipe: wipe, aurora: aurora, backdrop: backdrop, warm: warm, busy: function () { return cur ? cur.name : ""; }, noGuard: false };
})();
