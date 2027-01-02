// =============================================================
// TIMELINE 화면 효과 (v170) — 라이브러리 없는 순수 WebGL
//  · app.js 보다 먼저 불러옴. 이 파일이 없거나 WebGL 이 안 되는 기기면 app.js 는 예전 CSS 연출을 그대로 씀
//  · 효과가 나올 때만 캔버스를 붙이고, 끝나면 떼고 메모리도 비움 (계속 도는 건 배경 FX.backdrop · 글자 FX.live · 일정 점 FX.gems)
//      FX.view(...)   핵심 일정 사진 크게 보기: 홀로그램 포일 (열려 있는 동안만)
//      FX.aurora(...) 특별한 날: 오로라 (2초 남짓)
//      FX.scraps(...) 티켓을 뜯을 때(삭제) 튀는 종이 조각
//      FX.intro()     앱을 켤 때: 화면이 데이터 칸으로 위에서 아래로 파파팍 불러와짐 (2초)
//      FX.gems(...)   TIMELINE 일정 점: 납작한 종이 조각
//      FX.live(...)   TIMELINE 진행 중 일정 글자: 무지갯빛이 흐름 (진행 중인 일정이 있는 동안만)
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
    // 홀로그램 포일 (사진 위에 얹는 투명한 빛 · 사진의 밝은 곳일수록 더 잘 비침)
    holo: "uniform vec2 M, G; uniform float I; uniform sampler2D P;\n" +
      "vec3 rb(float h){ return .5 + .5 * cos(6.2832 * (h + vec3(0., .33, .67))); }\n" +
      "void main(){ vec2 uv = gl_FragCoord.xy / R, p = gl_FragCoord.xy / K; vec3 ph = texture2D(P, vec2(uv.x, 1. - uv.y)).rgb; float l = dot(ph, vec3(.3, .59, .11));\n" +
      " float tl = M.x * .95 + M.y * .6, d = dot(p, vec2(.86, .51)), wv = fbm(p / 90.) * .35;\n" +
      " vec3 c1 = rb(d / 230. + tl * 1.1 + wv);\n" +
      " float s = pow(.5 + .5 * cos(6.2832 * (d / 400. - tl * .75 + wv * .4)), 6.);\n" +                // 기울이면 훑고 지나가는 무지개 띠
      // 마름모 면: 면마다 각도가 달라 기울일 때 따로따로 번쩍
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

    // 앱을 켤 때 (2초) · E = 진행 0 → 1 : 데이터 줄기가 흐르고 신호가 오감 → 화면이 크고 작은 데이터 칸으로 위에서 아래로 파파팍 불러와짐
    //  · 화면 전체가 번쩍이는 순간 없음 (칸은 하나씩, 한 번만 켜졌다 사라짐)
    intro: "uniform float E;\n" +
      "float bx(vec2 v, vec2 h){ vec2 q = abs(v) - h; return max(q.x, q.y); }\n" +
      "void main(){ vec2 S = R / K, p = gl_FragCoord.xy / K; p.y = S.y - p.y; vec2 m = p - .5 * S; vec3 pk = vec3(1., .42, .67), vi = vec3(.7, .45, 1.), wh = vec3(1., .9, .96), L = vec3(0.);\n" +
      " float on = smoothstep(0., .08, E), off = 1. - smoothstep(.5, .72, E);\n" +
      // 세로로 흐르는 데이터 글자 (점 3 × 4 로 된 작은 무늬)
      " vec2 g = vec2(12., 16.), ci = floor(p / g); float cr = h1(vec2(ci.x, 7.)), hd = fract(T * (.55 + cr * .75) + cr * 9.) * 1.5 * S.y, tr = hd - p.y, tl = smoothstep(150. + 160. * cr, 0., tr) * step(0., tr) * step(.38, cr);\n" +
      " vec2 cf = fract(p / g) * vec2(4., 5.), ce = floor(cf); float bit = step(.5, h1(ci * 3.1 + ce + floor(cr * 40.))) * step(ce.x, 2.5) * step(ce.y, 3.5) * step(.16, fract(cf.x)) * step(.16, fract(cf.y));\n" +
      " L += mix(vi, pk, cr) * bit * tl * (.3 + .6 * smoothstep(30., 0., tr)) * on * off * .8;\n" +
      // 가로로 쏘아지는 신호 (줄마다 방향 · 빠르기가 다름)
      " float ry = floor(p.y / 34.), rr = h1(vec2(ry, 3.)), dr = rr > .5 ? 1. : -1., hx = fract(T * (.9 + rr) + rr * 13.) * (S.x + 260.) - 130., x = (dr > 0. ? p.x : S.x - p.x), tx = hx - x;\n" +
      " float ln = smoothstep(1., .3, abs(fract(p.y / 34.) * 34. - 17.)), pq = smoothstep(130., 0., tx) * step(0., tx); L += (mix(pk, wh, smoothstep(14., 0., tx)) * pq * .8 + vi * .07) * ln * step(.3, rr) * on * off;\n" +
      // 데이터 칸: 크기 세 가지 · 위에서 아래로 · 칸마다 살짝 다른 때에
      " float c1 = 96., pick = h1(floor(m / c1) + 2.); float cs = pick > .72 ? 96. : pick > .34 ? 48. : 24.; vec2 id = floor(m / cs), fc = (fract(m / cs) - .5) * cs, cc = (id + .5) * cs; float rd = h1(id + cs);\n" +
      " float t0 = .2 + .66 * ((cc.y / S.y + .5) * .84 + (rd - .5) * .2), u = clamp((E - t0) / .11, 0., 1.), cv = 1. - smoothstep(.12, .5, u); float hit = step(.0001, u) * (1. - u);\n" +
      " float ed = bx(fc, vec2(cs * .5 - 1.)), bd = smoothstep(1.4, .2, abs(ed)), cn = step(cs * .28, min(abs(fc.x), abs(fc.y))); vec3 cb = mix(pk, vi, step(.5, h1(id + 11.)));\n" +
      " L += cb * hit * hit * (.2 + .22 * step(.5, fract(p.y / 4.)) * step(.4, rd)) + mix(cb, wh, .45) * bd * hit * (.45 + .55 * cn);\n" +
      " L += cb * bd * cv * (1. - step(.0001, u)) * .1 * on;\n" +                                                       // 아직 안 불러온 칸의 옅은 눈금
      " L = min(L, .9) * (1. - smoothstep(.93, 1., E)); vec3 bg = mix(vec3(.085, .028, .09), vec3(.15, .05, .15), exp(-dot(m / S, m / S) * 5.)); float a = max(cv, max(L.r, max(L.g, L.b))); gl_FragColor = vec4(min(bg * cv + L, vec3(a)), a); }",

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

  // 티켓을 뜯을 때 떨어지는 흰 종이 조각(크기 · 색이 모두 같음): a = (처음 자리 x y · 속도 x y) · c = (태어난 때 · 씨앗)
  var VS_SCRAP = "attribute vec4 a; attribute vec2 c; uniform vec2 R; uniform mediump float K; uniform float T; varying float v; varying vec2 w;\n" +
    "void main(){ float t = T - c.x, k = t / (1. + .35 * c.y); vec2 q = a.xy + a.zw * (1. - exp(-t * 3.)) / 3. + vec2(sin(t * 5. + c.y * 6.28) * 5. * min(t * 2., 1.), 190. * t * t / (.55 + t)); float on = step(0., t) * step(k, 1.); gl_PointSize = 10. * K; vec2 n = q * K / R * 2. - 1.; gl_Position = on > 0. ? vec4(n.x, -n.y, 0., 1.) : vec4(3., 3., 0., 1.);\n" +
    " v = min(1., (1. - k) * 3.) * .92; w = vec2(c.y * 6.28 + (c.y - .5) * 5. * t, cos(t * 6. + c.y * 6.28)); }";
  var FS_SCRAP = "precision mediump float; uniform float K; varying float v; varying vec2 w; void main(){ vec2 p = (gl_PointCoord - .5) * 10.; float s = sin(w.x), c = cos(w.x); p = vec2(p.x * c - p.y * s, p.x * s + p.y * c); float h = 1.8 * max(.3, abs(w.y));\n" +
    " float d = max(abs(p.x) - 2.6, abs(p.y) - h), al = v * smoothstep(.5 / K, -.5 / K, d); gl_FragColor = vec4(vec3(.90 + .10 * abs(w.y)) * al, al); }";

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
    var o = { p: gl.createProgram(), u: {}, ok: null }, pts = name === "scrap";
    o.vs = sh(gl.VERTEX_SHADER, pts ? VS_SCRAP : VS_TRI);
    o.fs = sh(gl.FRAGMENT_SHADER, pts ? FS_SCRAP : HEAD + FS[name]);
    gl.attachShader(o.p, o.vs); gl.attachShader(o.p, o.fs);
    gl.bindAttribLocation(o.p, 0, "a"); if (pts) gl.bindAttribLocation(o.p, 1, "c");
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
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 24, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 24, 16);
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
  //  · 빛이 천천히 혼자 흐르고, 손가락(마우스)을 대면 그쪽으로 따라옴 (카드 자체는 움직이지 않음)
  var vw = null;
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
  function view(el) {                                     // el = { ph, img, bg }
    viewStop();
    if (!el.img.naturalWidth || !boot()) return false;
    var box = photoBox(el.img), v = { el: el, x: 0, y: 0, tx: 0, ty: 0, at: 0, born: performance.now(), off: [] };
    if (box.w < 8 || box.h < 8) return false;
    function on(t, n, f) { t.addEventListener(n, f, { passive: true }); v.off.push(function () { t.removeEventListener(n, f); }); }
    var r = {
      name: "holo", parent: el.ph, box: box, cls: "holo", ms: 0,
      dpr: 2, maxPx: 1100000,
      fps: function () { return performance.now() - Math.max(v.at, v.born) > 4000 ? 30 : 60; },   // 만지지 않으면 절반만 그림 (배터리)
      end: function (cut) { if (cut && vw === v) viewStop(); }
    };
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
    if (cur && cur.name === "holo") stop(false);
  }

  // ---------- 특별한 날 ----------
  var AUR = [[1, .44, .66], [.77, .55, 1]];                      // 오로라 두 가지 색 (분홍 · 연보라)
  function aurora(x, y) {                                        // x, y 가 있으면 그 자리에서 퍼짐 / 없으면 위에서 은은하게
    if (cur) return false;
    var c = AUR, burst = x !== undefined, ms = burst ? 1700 : 2400;
    return !!start({
      name: "aurora", parent: document.body, cls: "fixed lit", box: screenBox(), ms: ms, dpr: 1, maxPx: 500000,   // 흐릿한 빛이라 낮은 해상도로 충분
      frame: function (u, t, r) {
        u("X", c[0][0], c[0][1], c[0][2]); u("Y", c[1][0], c[1][1], c[1][2]);
        u("O", burst ? x : r.w / 2, burst ? r.h - y : r.h); u("E", Math.min(1, t * 1000 / ms)); u("Q", burst ? 1 : 0);
      }
    });
  }

  // 티켓 조각: 뜯긴 선 (x, y0 ~ y1) 에서 흰 조각 n 개가 살랑살랑 떨어짐 · 이미 떨어지는 중이면 이어서 보탬
  function scraps(x, y0, y1, n) {
    var now = performance.now(), r = cur && cur.name === "scrap" ? cur : null, rd = Math.random, t = r ? (now - r.w0) / 1000 : 0, a = r ? r.arr : [];
    if (!r && cur) return false;
    for (var i = 0; i < n; i++) a.push(x + (rd() * 2 - 1) * 2, y0 + (i + rd()) / n * (y1 - y0), (rd() * 2 - 1) * 110, -10 - rd() * 50, t + .01, rd());
    function up(q) { gl.bindBuffer(gl.ARRAY_BUFFER, q.buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(q.arr), gl.DYNAMIC_DRAW); q.count = q.arr.length / 6; q.till = (performance.now() - q.w0) / 1000 + 1.4; }
    if (r) { up(r); return true; }
    return !!start({
      name: "scrap", parent: document.body, cls: "fixed scr", box: screenBox(), dpr: 2, arr: a, w0: now,
      init: function (q) { q.buf = gl.createBuffer(); up(q); },
      frame: function (u, tt, q) {
        var s = (performance.now() - q.w0) / 1000; u("T", s);
        if (s > q.till) setTimeout(function () { if (cur === q) stop(false); }, 0);
      }
    });
  }

  // 앱을 켤 때 한 번 (2초)
  function intro() {
    var ms = 2000;
    return !!start({
      name: "intro", parent: document.body, cls: "fixed intro", box: screenBox(), ms: ms, dpr: 1.5, maxPx: 700000,
      frame: function (u, t) { u("E", Math.min(1, t * 1000 / ms)); }
    });
  }

  // ---------- TIMELINE 진행 중 일정 글자 ----------
  //  · 글자를 그림(가운데 = 빨강 · 번진 빛 = 초록)으로 떠서, 그 모양대로 무지갯빛이 흐르고 반짝이게 칠함
  //  · 그림 하나로 모든 글자를 차례로 그려 각 글자 위 캔버스에 옮김 · 1초에 30장 · 화면 밖 · 창이 열려 있으면 쉼
  var LTXT = "uniform sampler2D P;\n" +
    "vec3 rb(float h){ return .5 + .5 * cos(6.2832 * (h + vec3(0., .33, .67))); }\n" +
    "void main(){ vec2 uv = gl_FragCoord.xy / R, p = gl_FragCoord.xy / K, tv = vec2(uv.x, 1. - uv.y); vec4 m = texture2D(P, tv); float s = m.r, g = m.g, sh = texture2D(P, tv - vec2(0., 1.5 * K / R.y)).r;\n" +
    " float w = fbm(p / 26. + vec2(-T * .5, T * .3)), h = p.x / 120. - T * .42 + w * .5; vec3 c = mix(vec3(1.), rb(h), .56); c = mix(c, vec3(1., .9, .42), .5 * smoothstep(.5, .75, w));\n" +
    " float b = pow(.5 + .5 * cos(6.2832 * ((p.x + p.y * .7) / 170. - T * .55)), 18.); c = mix(c, vec3(1.), b); c = mix(c, vec3(1.), clamp((.8 - dot(c, vec3(.3, .59, .11))) * 2.2, 0., .6));\n" +
    " float k = spark(p, 13., T * .7) + spark(p + 7., 19., T * .55 + .4); c += k * .8;\n" +
    " float ga = g * (.42 + .4 * b) * (1. - s), da = sh * .6 * (1. - s); vec3 gc = mix(vec3(1., .45, .75), rb(h + .1), .45);\n" +
    " vec3 o = min(c, 1.) * s + vec3(.17, .04, .15) * da + gc * ga * (1. - da); float al = max(s, max(da + ga * (1. - da), 0.)); float kk = k * g * .5 * (1. - s); gl_FragColor = vec4(min(o + kk, 1.), min(1., al + kk)); }";
  var lt = null, ltDead = STILL;
  function ltStop() {
    if (!lt) return;
    var l = lt; lt = null; cancelAnimationFrame(l.raf);
    l.items.forEach(function (i) { i.el.classList.remove("glt"); if (i.cv.parentNode) i.cv.parentNode.removeChild(i.cv); });
    var x = l.g.getExtension("WEBGL_lose_context"); if (x) x.loseContext();
  }
  function ltMake() {
    var c = document.createElement("canvas"), g = null, o;
    try { g = c.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true }); } catch (e) {}
    if (!g) { ltDead = true; return false; }
    function sh(type, src) { var s = g.createShader(type); g.shaderSource(s, src); g.compileShader(s); g.attachShader(o, s); return s; }
    o = g.createProgram(); sh(g.VERTEX_SHADER, VS_TRI); var fs = sh(g.FRAGMENT_SHADER, HEAD + LTXT);
    g.bindAttribLocation(o, 0, "a"); g.linkProgram(o);
    if (!g.getProgramParameter(o, g.LINK_STATUS)) { if (!g.isContextLost()) console.warn("[TIMELINE fx] live", g.getShaderInfoLog(fs)); ltDead = true; return false; }
    g.useProgram(o);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    var l = lt = { c: c, g: g, items: [], u: {}, last: 0 };
    ["R", "K", "T"].forEach(function (n) { l.u[n] = g.getUniformLocation(o, n); });
    c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); if (lt === l) ltStop(); });
    l.raf = requestAnimationFrame(function f(now) {
      if (lt !== l) return;
      l.raf = requestAnimationFrame(f);
      if (now - l.last < 31 || vw || cur || document.body.hasAttribute("data-lock")) return;
      l.last = now; ltDraw(now);
    });
    return true;
  }
  function ltItem(el) {                                          // 글자 한 덩이 → 모양 그림
    var host = el.parentNode, PAD = 7, hr = host.getBoundingClientRect(), er = el.getBoundingClientRect(), k = Math.min(window.devicePixelRatio || 1, 3);
    [].forEach.call(host.querySelectorAll(".ltcv"), function (n) { host.removeChild(n); });
    if (!er.width) return null;
    var x0 = er.left - PAD, y0 = er.top - PAD, w = er.width + PAD * 2, h = er.height + PAD * 2;
    var m = document.createElement("canvas"); m.width = Math.ceil(w * k); m.height = Math.ceil(h * k);
    var c = m.getContext("2d"); c.fillStyle = "#000"; c.fillRect(0, 0, m.width, m.height); c.globalCompositeOperation = "lighter"; c.textBaseline = "alphabetic";
    var tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), n, rg = document.createRange();
    while ((n = tw.nextNode())) {
      var cs = getComputedStyle(n.parentNode), font = cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily, run = null, runs = [], i = 0;
      Array.from(n.data).forEach(function (ch) {                 // 줄이 바뀌면 나눠서 그림
        rg.setStart(n, i); i += ch.length; rg.setEnd(n, i);
        var r = rg.getClientRects()[0]; if (!r || !r.width) return;
        if (!run || Math.abs(run.t - r.top) > 2) runs.push(run = { s: "", l: r.left, t: r.top, h: r.height });
        run.s += ch;
      });
      runs.forEach(function (r) {
        c.setTransform(k, 0, 0, k, 0, 0); c.font = font; if ("letterSpacing" in c && cs.letterSpacing !== "normal") c.letterSpacing = cs.letterSpacing;
        var q = c.measureText(r.s), a = q.fontBoundingBoxAscent, d = q.fontBoundingBoxDescent, sw = parseFloat(cs.webkitTextStrokeWidth) || 0;
        var bx = r.l - x0, by = r.t - y0 + (a ? a + (r.h - a - d) / 2 : r.h * .8);
        c.fillStyle = c.strokeStyle = "#f00"; c.shadowColor = "transparent"; c.fillText(r.s, bx, by);
        if (sw) { c.lineWidth = sw; c.strokeText(r.s, bx, by); }
        c.shadowColor = "#0f0"; c.shadowBlur = 5 * k; c.shadowOffsetX = 5000; c.fillStyle = "#0f0"; c.fillText(r.s, bx - 5000 / k, by); c.shadowOffsetX = 0;
      });
    }
    var o = document.createElement("canvas"); o.className = "ltcv"; o.setAttribute("aria-hidden", "true"); o.width = m.width; o.height = m.height;
    o.style.cssText = "left:" + (x0 - hr.left - host.clientLeft) + "px;top:" + (y0 - hr.top - host.clientTop) + "px;width:" + m.width / k + "px;height:" + m.height / k + "px";
    host.classList.add("glh"); host.appendChild(o);
    var g = lt.g, t = g.createTexture(); g.bindTexture(g.TEXTURE_2D, t); g.texImage2D(g.TEXTURE_2D, 0, g.RGBA, g.RGBA, g.UNSIGNED_BYTE, m);
    [[g.TEXTURE_WRAP_S, g.CLAMP_TO_EDGE], [g.TEXTURE_WRAP_T, g.CLAMP_TO_EDGE], [g.TEXTURE_MIN_FILTER, g.LINEAR], [g.TEXTURE_MAG_FILTER, g.LINEAR]].forEach(function (x) { g.texParameteri(g.TEXTURE_2D, x[0], x[1]); });
    return { el: el, cv: o, c2: o.getContext("2d"), t: t, k: k };
  }
  function ltDraw(now) {
    var l = lt, g = l.g; if (g.isContextLost()) return;
    l.items.forEach(function (i) {
      if (!i.cv.isConnected) return;
      var r = i.cv.getBoundingClientRect(); if (i.on && (r.bottom < 0 || r.top > window.innerHeight)) return;
      var w = i.cv.width, h = i.cv.height;
      if (l.c.width < w || l.c.height < h) { l.c.width = Math.max(l.c.width, w); l.c.height = Math.max(l.c.height, h); }
      g.viewport(0, 0, w, h); g.bindTexture(g.TEXTURE_2D, i.t);
      g.uniform2f(l.u.R, w, h); g.uniform1f(l.u.K, i.k); g.uniform1f(l.u.T, now / 1000 % 600);
      g.drawArrays(g.TRIANGLES, 0, 3);
      i.c2.clearRect(0, 0, w, h); i.c2.drawImage(l.c, 0, l.c.height - h, w, h, 0, 0, w, h); i.on = true;
      i.el.classList.add("glt");                                 // 그려진 뒤에만 원래 글자를 숨김
    });
  }
  function live(els) {
    if (ltDead) return;
    if (!els.length) { ltStop(); return; }
    if (!lt && !ltMake()) return;
    lt.items.forEach(function (i) { lt.g.deleteTexture(i.t); if (i.cv.parentNode) i.cv.parentNode.removeChild(i.cv); });
    lt.items = els.map(ltItem).filter(Boolean);
    ltDraw(performance.now());
  }

  // ---------- TIMELINE 일정 점: 메모 아이콘 같은 납작한 종이 조각 ----------
  //  · 정팔각형(일정) · 별(중요) · 네모(종료): 분홍 안에 흰빛 한 겹 · 별은 면이 나뉜 차분한 분홍에 흰 획과 옅은 빛 · 미정은 점선만 있고 안은 비어 있음
  //  · 같은 모양은 한 번만 그려서 각 점의 작은 캔버스에 옮김 · 움직이는 건 진행 중 · 곧 시작하는 일정의 퍼지는 테두리뿐
  var GEM_BOX = 36;                                              // 점 하나의 캔버스 크기(px · 물결 · 빛이 번질 자리까지)
  var GEM = "uniform vec2 O; uniform float Q, Z, L, V;\n" +       // Q 모양 · Z 반지름 · L 0 보통 1 미정 2 지남 3 지난 미정 · V 2 진행 중 1 곧
    "float oc(vec2 p){ p = abs(p); return max(max(p.x, p.y), (p.x + p.y) * .70711); }\n" +
    "float st(vec2 p, float r){ float a = abs(mod(atan(p.x, p.y) + .628319, 1.256637) - .628319); vec2 q = length(p) * vec2(sin(a), cos(a)) - vec2(0., r), e = r * vec2(.587785 * .44, .809017 * .44 - 1.); return length(q - e * clamp(dot(q, e) / dot(e, e), 0., 1.)) * sign(q.y * e.x - q.x * e.y); }\n" +   // 별 (.44 = 안쪽 꼭짓점의 깊이, 클수록 통통)
    "float fc(vec2 p){ float a = atan(p.x, p.y), k = floor((a + .628319) / 1.256637) * 1.256637; return .5 + .5 * cos(k + (a > k ? 1.189 : -1.189) - .5); }\n" +   // 별의 면마다 받는 빛 (오른쪽 위에서)
    "float sd(vec2 p, float r){ return Q > 1.5 ? max(abs(p.x), abs(p.y)) - r * .9 : Q > .5 ? st(p + vec2(0., r * .08), r * 1.36) : oc(p) - r; }\n" +
    "void main(){ vec2 p = (gl_FragCoord.xy - O) / K - R / K * .5; float aa = .6 / K, z = Z, d = sd(p, z);\n" +
    " vec3 r = vec3(1., .47, .70), c = vec3(1., .945, .97), gc = vec3(1., .55, .78), o = vec3(.20, .04, .17);\n" +
    " if (Q > 1.5) { r = vec3(1., .46, .52); gc = vec3(1., .45, .52); }\n" +
    " if (L > 1.5) { r = vec3(.80, .47, .71); c = vec3(.94, .78, .90); }\n" +
    " if (Q < .5 || Q > 1.5) { float e = sd(p, z * .62), w = V > 1.5 ? .5 + .5 * sin(T * 2.2) : .5; vec2 u = p / z;\n" +   // 흰 알: 왼쪽 위는 희고 오른쪽 아래로 분홍 · 연보라가 도는 진주빛 (진행 중이면 천천히 숨쉼)
    "  vec3 t = L > 1.5 ? vec3(.86, .62, .82) : Q > 1.5 ? vec3(1., .66, .70) : mix(vec3(1., .62, .80), vec3(.82, .68, 1.), clamp(.5 - u.x * .9, 0., 1.));\n" +
    "  vec3 n = mix(c, t, smoothstep(-.15, .95, dot(u, vec2(.62, -.78)) + .32) * (.95 - .35 * w)); n = mix(n, vec3(1.), exp(-dot(u - vec2(-.16, .20), u - vec2(-.16, .20)) * 16.) * (L > 1.5 ? .45 : 1.));\n" +
    "  c = mix(r, n, smoothstep(aa, -aa, e)); }\n" +
    " else { vec2 s = p + vec2(0., z * .08), h = vec2(.25, -.25) / K; float f = (fc(s + h.xx) + fc(s + h.xy) + fc(s + h.yx) + fc(s + h.yy)) * .25;\n" +   // 별: 가운데에서 갈라지는 열 면 · 점과 같은 분홍 안에서만 밝고 어둡게
    "  c = L > 1.5 ? mix(vec3(.72, .45, .66), vec3(.88, .70, .83), f) : f < .5 ? mix(vec3(.84, .42, .61), vec3(.93, .60, .75), f * 2.) : mix(vec3(.93, .60, .75), vec3(.98, .83, .90), f * 2. - 1.);\n" +
    "  c = mix(c, L > 1.5 ? vec3(.93, .80, .90) : vec3(1., .975, .985), smoothstep(-aa, aa, d)); d -= 1.; }\n" +   // 흰 획
    " float m = smoothstep(aa, -aa, d), al = smoothstep(1.2, -1.2, sd(p + vec2(0., 1.), z)) * .38; o *= al;\n" +
    " if (Q > .5 && Q < 1.5 && L < 1.5) { float w = exp(-max(d, 0.) * .62) * .42; o = mix(o, vec3(1., .90, .95), w); al = max(al, w); }\n" +
    " if (L > .5 && L < 1.5 || L > 2.5) { vec2 q = abs(p); float n = max(q.x, q.y) > (q.x + q.y) * .70711 ? min(q.x, q.y) : abs(q.x - q.y) * .70711; m = smoothstep(aa, -aa, n - z * .3) * smoothstep(aa, -aa, abs(d + .8) - .8);\n" +   // 미정: 변마다 점선 한 칸 · 안은 비움
    "  c = L > 2.5 ? vec3(.84, .54, .76) : vec3(1., .68, .84); o = vec3(0.); al = 0.; }\n" +
    " if (V > .5) { float b = sd(p, z), k = V > 1.5 ? 1. : .6, w = exp(-max(b, 0.) * .5) * (.34 + .08 * sin(T * 2.2)) * k; o = mix(o, gc, w); al = max(al, w);\n" +   // 은은한 빛 + 부드러운 물결 한 줄 (번지며 옅어짐)
    "  float f = fract(T * .42), g = 1. - (1. - f) * (1. - f), x = b - g * 7.5, e = exp(-x * x / (.5 + g * 1.6)) * smoothstep(0., .18, f) * (1. - f) * .85 * k; o = mix(o, gc, e); al = max(al, e); }\n" +
    " float ed = smoothstep(R.x / K * .5, R.x / K * .5 - 3., max(abs(p.x), abs(p.y))); o = mix(o * ed, c, m); al = mix(al * ed, 1., m); gl_FragColor = vec4(min(o, vec3(al)), al); }";
  var gm = null, gmDead = STILL;
  function gmStop() {
    if (!gm) return;
    var l = gm; gm = null; cancelAnimationFrame(l.raf);
    l.items.forEach(function (i) { i.el.classList.remove("gem"); if (i.cv.parentNode) i.cv.parentNode.removeChild(i.cv); });
    var x = l.g.getExtension("WEBGL_lose_context"); if (x) x.loseContext();
  }
  function gmMake() {
    var c = document.createElement("canvas"), g = null, o;
    try { g = c.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, preserveDrawingBuffer: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true }); } catch (e) {}
    if (!g) { gmDead = true; return false; }
    function sh(type, src) { var s = g.createShader(type); g.shaderSource(s, src); g.compileShader(s); g.attachShader(o, s); return s; }
    o = g.createProgram(); sh(g.VERTEX_SHADER, VS_TRI); var fs = sh(g.FRAGMENT_SHADER, HEAD + GEM);
    g.bindAttribLocation(o, 0, "a"); g.linkProgram(o);
    if (!g.getProgramParameter(o, g.LINK_STATUS)) { if (!g.isContextLost()) console.warn("[TIMELINE fx] gems", g.getShaderInfoLog(fs)); gmDead = true; return false; }
    g.useProgram(o);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    var l = gm = { c: c, g: g, items: [], u: {}, last: 0 };
    ["R", "K", "T", "O", "Q", "Z", "L", "V"].forEach(function (n) { l.u[n] = g.getUniformLocation(o, n); });
    c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); if (gm === l) gmStop(); });
    l.raf = requestAnimationFrame(function f(now) {
      if (gm !== l) return;
      l.raf = requestAnimationFrame(f);
      if (now - l.last < 48 || vw || cur || document.body.hasAttribute("data-lock")) return;
      l.last = now; gmDraw(now, false);
    });
    return true;
  }
  function gmDraw(now, all) {                                    // all: 새로 그려진 화면 → 화면 밖 점도 한 번은 그려 둠
    var l = gm, g = l.g, k = l.k, S = Math.round(GEM_BOX * k), y0 = window.scrollY, y1 = y0 + window.innerHeight, kinds = {}, list = [], show;
    if (g.isContextLost()) return;
    show = l.items.filter(function (i) { return all || (i.live && i.y > y0 - 60 && i.y < y1 + 60); });
    show.forEach(function (i) { if (!kinds[i.key]) { kinds[i.key] = { i: i, n: list.length }; list.push(i); } });
    if (!list.length) return;
    if (l.c.width !== S * list.length || l.c.height !== S) { l.c.width = S * list.length; l.c.height = S; }
    g.uniform2f(l.u.R, S, S); g.uniform1f(l.u.K, k); g.uniform1f(l.u.T, now / 1000 % 900);
    list.forEach(function (i, n) {
      g.viewport(n * S, 0, S, S); g.uniform2f(l.u.O, n * S, 0);
      g.uniform1f(l.u.Q, i.shape); g.uniform1f(l.u.Z, i.shape === 1 ? (i.live === 2 ? 6.4 : 6) : i.live === 2 ? 7.6 : i.look & 1 ? 6.8 : 6.4); g.uniform1f(l.u.L, i.look); g.uniform1f(l.u.V, i.live);
      g.drawArrays(g.TRIANGLES, 0, 3);
    });
    show.forEach(function (i) { i.c2.clearRect(0, 0, S, S); i.c2.drawImage(l.c, kinds[i.key].n * S, 0, S, S, 0, 0, S, S); });
  }
  function gems(list) {
    if (gmDead) return;
    if (!list.length) { gmStop(); return; }
    if (!gm && !gmMake()) return;
    gm.k = Math.min(window.devicePixelRatio || 1, 3);
    var S = Math.round(GEM_BOX * gm.k);
    gm.items = list.map(function (i) {
      var c = document.createElement("canvas"); c.className = "gemcv"; c.width = c.height = S; c.setAttribute("aria-hidden", "true");
      i.el.appendChild(c); i.cv = c; i.c2 = c.getContext("2d"); i.key = [i.shape, i.look, i.live].join(); i.y = c.getBoundingClientRect().top + window.scrollY;
      return i;
    });
    gmDraw(performance.now(), true);
    gm.items.forEach(function (i) { i.el.classList.add("gem"); });   // 그려진 뒤에만 CSS 점을 숨김
  }

  // ---------- 움직이는 배경 (v172) ----------
  //  · 딕스 사이트의 공연장 조명 (DixStage) 을 그대로 옮김: 위에서 내려오는 조명 네 줄기 + 안개 + 바닥 빛 + 떠다니는 빛 입자
  //  · 이 캔버스는 페이지 바탕 위 · 내용 아래에 얹힘
  //  · 날짜 화면 위에 붙는 날짜 칸(.hero-day)은 자기 바탕이 불투명해서 그 자리만 네모나게 끊김 → 같은 장면을 칸 안에도 옮겨 그려 이어지게
  //  · 배터리: 1초에 30장(30초 동안 안 만지면 15장) · 낮은 해상도 · 창이 열려 있거나 앱이 뒤에 있으면 멈춤 · 느린 기기면 해상도를 낮추다 끔
  //  · 효과용 캔버스와 따로 씀 (효과가 나오는 동안에도 배경이 남아 있어야 해서)
  // ===== 여기만 바꾸면 됨 =====
  var ST_BASE = "#2a112a";                                       // 바탕색 (theme.css --rbg 와 같게)
  var ST_COLORS = ["#ff70a8", "#bd75ff", "#ffb39e", "#ff66bd"];  // 조명 네 줄기 색 (왼쪽부터)
  var ST_FLOOR = "#c74785";                                      // 바닥에 고인 빛 색
  var ST_LIGHT = 1.0;                                            // 조명 세기 (0.5 은은하게 ~ 1.5 강하게)
  // ============================
  function v3(h) { var n = parseInt(h.slice(1), 16); return "vec3(" + [n >> 16 & 255, n >> 8 & 255, n & 255].map(function (c) { return (c / 255).toFixed(4); }).join(",") + ")"; }
  // 조명 한 줄기: 시작점 s · 기울기 a · 폭 w — 좌표는 위 0 → 아래 1, 가로는 화면 비율만큼
  var STAGE = "float beam(vec2 p, vec2 s, float a, float w){ vec2 d = p - s, r = vec2(sin(a), cos(a)); float l = dot(d, r), x = abs(d.x * r.y - d.y * r.x) / (.02 + max(l, 0.) * w); return smoothstep(0., .06, l) * exp(-x * x * 2.2) * exp(-l * 1.15); }\n" +
    "vec4 rig(vec2 p, float A){ float k = min(A, 1.8), c = A * .5; return vec4(beam(p, vec2(c - k * .46, -.06), .42 + .10 * sin(T * .21), .17), beam(p, vec2(c - k * .17, -.06), .10 + .16 * sin(T * .17 + 1.7), .15)," +
    " beam(p, vec2(c + k * .17, -.06), -.12 + .16 * sin(T * .19 + 4.1), .15), beam(p, vec2(c + k * .46, -.06), -.42 + .10 * sin(T * .23 + 2.6), .17)); }\n" +
    "vec3 tint(vec4 b){ return b.x * " + v3(ST_COLORS[0]) + " + b.y * " + v3(ST_COLORS[1]) + " + b.z * " + v3(ST_COLORS[2]) + " + b.w * " + v3(ST_COLORS[3]) + "; }\n" +
    "void main(){ float A = R.x / R.y, L = " + ST_LIGHT.toFixed(2) + " * min(1., .55 + A * .3); vec2 p = vec2(gl_FragCoord.x / R.y, 1. - gl_FragCoord.y / R.y), q = gl_FragCoord.xy / K; vec3 c = " + v3(ST_BASE) + ";\n" +
    " float fog = .55 + .6 * vn(p * 3.2 + vec2(T * .05, -T * .03)) * vn(p * 6.5 - vec2(T * .04, 0.)) + .25 * vn(p * 1.6 - vec2(T * .02, 0.));\n" +
    " c = mix(c * .80, c * 1.04, exp(-4.4 * pow(abs(p.y - .5), 2.))); vec4 b = rig(p, A); vec3 tb = tint(b); c += tb * fog * .40 * L;\n" +
    " float fl = exp(-pow(abs(p.y - 1.02) * 5., 2.)) * exp(-pow(abs(p.x - A * .5) / (A * .42), 2.)); c += " + v3(ST_FLOOR) + " * fl * .16 * L;\n" +
    // 떠다니는 빛 입자 두 겹 (가까울수록 크고 빠름 · 조명 속에서 더 밝음)
    " float lit = b.x + b.y + b.z + b.w, ed = smoothstep(0., .12, p.y) * smoothstep(1., .88, p.y); vec3 dc = mix(vec3(1., .86, .93), tb / max(lit, .001), .35);\n" +
    " for (int i = 0; i < 2; i++) { float f = float(i), cell = 74. + f * 46.; vec2 m = q + vec2(sin(T * .13 + f * 2.1 + q.y / 190.) * 9. + f * 37., -T * (5. + f * 6.)), id = floor(m / cell), o = fract(m / cell) - .5;\n" +
    "  float r = h1(id + f * 17.), r2 = h1(id + f * 31. + 4.), z = 1.2 + 3.2 * r2 * r2 * r2, d = length((o - (vec2(r, r2) - .5) * .7) * cell), k = smoothstep(z, 0., d);\n" +
    "  c += dc * k * k * (.10 + min(lit * 2.6, .9)) * (.7 + .3 * sin(T * (.5 + r) + r2 * 60.)) * ed * L * step(.3, r); }\n" +
    " c += (h1(gl_FragCoord.xy + fract(T)) - .5) / 200.; gl_FragColor = vec4(min(c, 1.), 1.); }";                    // 옅은 알갱이: 색 띠가 안 보이게
  var bg = null, bgDead = STILL, bgTouch = 0, bgRest = 0;
  function bgStop() {
    if (!bg) return;
    cancelAnimationFrame(bg.raf);
    [bg.cv, bg.hc].forEach(function (c) { if (c.parentNode) c.parentNode.removeChild(c); });
    var x = bg.g.getExtension("WEBGL_lose_context"); bg = null; if (x) x.loseContext();
  }
  function bgMake() {
    var c = document.createElement("canvas"), g = null, o;
    try { g = c.getContext("webgl", { alpha: true, antialias: false, depth: false, stencil: false, premultipliedAlpha: true, powerPreference: "low-power", failIfMajorPerformanceCaveat: true }); } catch (e) {}
    if (!g) { bgDead = true; return; }
    function sh(type, src) { var s = g.createShader(type); g.shaderSource(s, src); g.compileShader(s); g.attachShader(o, s); return s; }
    o = g.createProgram(); sh(g.VERTEX_SHADER, VS_TRI); var fs = sh(g.FRAGMENT_SHADER, HEAD + STAGE);
    g.bindAttribLocation(o, 0, "a"); g.linkProgram(o);
    if (!g.getProgramParameter(o, g.LINK_STATUS)) { if (!g.isContextLost()) console.warn("[TIMELINE fx] bg", g.getShaderInfoLog(fs)); bgDead = true; return; }
    g.useProgram(o);
    g.bindBuffer(g.ARRAY_BUFFER, g.createBuffer()); g.bufferData(g.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), g.STATIC_DRAW);
    g.enableVertexAttribArray(0); g.vertexAttribPointer(0, 2, g.FLOAT, false, 0, 0);
    c.className = "fxbg"; c.setAttribute("aria-hidden", "true");
    var h = document.createElement("canvas"); h.className = "fxbg-hero"; h.setAttribute("aria-hidden", "true");
    var b = bg = { cv: c, g: g, hc: h, h2: h.getContext("2d"), u: {}, t: 20, last: 0, scale: 1, slow: 0, n: 0, w: 0, h: 0 };
    ["R", "K", "T"].forEach(function (n) { b.u[n] = g.getUniformLocation(o, n); });
    c.addEventListener("webglcontextlost", function (e) { e.preventDefault(); if (bg === b) bgStop(); });   // 끊기면 치워 두고, 다음에 화면을 그릴 때 새로 만듦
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
  // 쉬는 때: 사진 크게 보기 · 일정/메모 창(화면 잠금) · 삭제 먼지가 나오는 동안 (마지막 장면은 그대로 보임)
  function bgHeld() { return !!vw || !!cur || performance.now() < bgRest || document.body.hasAttribute("data-lock"); }
  function bgDraw() {
    var b = bg, g = b.g, w = window.innerWidth, h = window.innerHeight;
    if (g.isContextLost()) return;
    if (b.w !== w || b.h !== h) {
      b.w = w; b.h = h;
      b.k = Math.min(Math.min(window.devicePixelRatio || 1, 1) * b.scale, Math.sqrt(900000 / (w * h)));
      b.cv.width = Math.round(w * b.k); b.cv.height = Math.round(h * b.k);
      g.viewport(0, 0, b.cv.width, b.cv.height);
    }
    g.uniform2f(b.u.R, b.cv.width, b.cv.height); g.uniform1f(b.u.K, b.k); g.uniform1f(b.u.T, b.t);
    g.drawArrays(g.TRIANGLES, 0, 3);
    var hero = document.querySelector("#main .hero-day");
    if (!hero) return;
    if (b.hc.parentNode !== hero) hero.appendChild(b.hc);
    var r = b.hc.getBoundingClientRect(), cw = Math.max(1, Math.round(r.width * b.k)), ch = Math.max(1, Math.round(r.height * b.k));
    if (b.hc.width !== cw || b.hc.height !== ch) { b.hc.width = cw; b.hc.height = ch; } else b.h2.clearRect(0, 0, cw, ch);
    b.h2.drawImage(b.cv, r.left * b.k, r.top * b.k, r.width * b.k, r.height * b.k, 0, 0, cw, ch);
  }
  // 화면을 그릴 때마다 app.js 가 부름: 새로 그려진 날짜 칸에 바로 한 장 그림 (깜빡이지 않게)
  function backdrop() {
    if (bgDead) return;
    if (!bg) bgMake();
    if (bg) bgDraw();
  }
  ["pointerdown", "scroll", "keydown"].forEach(function (n) { window.addEventListener(n, function () { bgTouch = performance.now(); }, { passive: true, capture: true }); });

  // 처음 쓸 때 멈칫하지 않게: 한가할 때 셰이더를 하나씩 미리 만들어 둠
  function warm() {
    if (dead) return;
    var list = ["holo", "scrap", "aurora"];
    var idle = window.requestIdleCallback || function (f) { return setTimeout(f, 120); };
    (function next() { idle(function () { if (!list.length || !boot()) return; prog(list.shift()); next(); }); })();
  }

  return { view: view, viewStop: viewStop, aurora: aurora, intro: intro, scraps: scraps, gems: gems, live: live, backdrop: backdrop, warm: warm, noGuard: false };
})();
