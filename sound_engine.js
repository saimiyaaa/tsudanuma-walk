/* 渋谷を聴く — 音のエンジン(Web Audio。画面とは独立。リアルタイムでも書き出しでも同じ音)
 *
 * 聴いている場所(x, y)と時刻から、データを音に変える。
 *   空  … 見上げた空の稜線(72方向の建物の仰角)を1周＝1波形として鳴らす。空が狭くギザギザなほど音がざらつく。
 *          天空率が低いほど音の天井(ローパス)が下がり、広いと長い響き、建物の谷では左右の壁のあいだを往復するこだま(幅 → 間隔)
 *  高さ … 地面の海抜が街全体の音の高さ(根音)。谷底(渋谷駅 11m)で G1、20m 上がると1オクターブ上
 *   人  … 聞こえる範囲の人(予測)1人ごとに、砂鉄がこすれるような粒が鳴る。数えられる粒 → 多すぎると塊(ノイズ)に。
 *          人の壁(混む瞬間に電車1両の広さに25人超)の中では、低い圧が増え、空の音が押しつぶされ、音の幅が狭くなる。
 *          歩く速さは人の密度で遅くなる(Weidmann 1993)ので、混む所ほど長く居させられる
 *   店  … 開いている店がそれぞれ自分の周期で鳴る(業種 → 音程と音色、営業の割合 → 強さ、営業時間が推定の店はにじんだ音)
 *   息  … 道の息苦しさ(51)と坂・人の壁で、自分の息が速く浅くなる
 *  地下 … 地下・屋内では東日本の電気の唸り(50Hz)と、タイルの部屋の響き
 */
(function (G) {
"use strict";
const TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => v < a ? a : v > b ? b : v;
const lerp = (a, b, t) => a + (b - a) * t;
function dec(s, T) { const bin = atob(s), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return new T(u.buffer); }
function rng(seed) { return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const hash = (i, k) => { let h = Math.imul(i + 0x9e37 * (k + 1), 0x85ebca6b) ^ 0xc2b2ae35; h = Math.imul(h ^ h >>> 13, 0x27d4eb2d); return ((h ^ h >>> 16) >>> 0) / 4294967296; };

// ---------- ます目(近い物をすばやく探す) ----------
class Grid {
  constructor(xs, ys, cell, ext = 1100) {
    this.cell = cell; this.ext = ext; this.nc = Math.ceil(2 * ext / cell);
    const nc = this.nc, cnt = new Int32Array(nc * nc + 1), key = new Int32Array(xs.length);
    for (let i = 0; i < xs.length; i++) { key[i] = this.key(xs[i], ys[i]); cnt[key[i] + 1]++; }
    for (let k = 0; k < nc * nc; k++) cnt[k + 1] += cnt[k];
    this.start = cnt.slice(); const fill = cnt.slice(); this.items = new Int32Array(xs.length);
    for (let i = 0; i < xs.length; i++) this.items[fill[key[i]]++] = i;
  }
  key(x, y) { const c = clamp(Math.floor((x + this.ext) / this.cell), 0, this.nc - 1), r = clamp(Math.floor((y + this.ext) / this.cell), 0, this.nc - 1); return r * this.nc + c; }
  near(x, y, rad, f) {
    const c0 = Math.floor((x - rad + this.ext) / this.cell), c1 = Math.floor((x + rad + this.ext) / this.cell);
    const r0 = Math.floor((y - rad + this.ext) / this.cell), r1 = Math.floor((y + rad + this.ext) / this.cell);
    for (let r = Math.max(0, r0); r <= Math.min(this.nc - 1, r1); r++) for (let c = Math.max(0, c0); c <= Math.min(this.nc - 1, c1); c++) {
      const k = r * this.nc + c; for (let j = this.start[k]; j < this.start[k + 1]; j++) f(this.items[j]);
    }
  }
}

// ---------- 街のデータ ----------
class City {
  constructor(S, L, opt = {}) {
    this.safeOutside = opt.safeOutside === true; // 津田沼のページだけが指定。従来のCityは同じ計算を通る。
    const P = S.pts, H = S.shops;
    this.L = L; this.U = L.unit;
    this.np = P.n;
    const x16 = dec(P.x, Int16Array), y16 = dec(P.y, Int16Array);
    this.px = Float32Array.from(x16, v => v / 10); this.py = Float32Array.from(y16, v => v / 10);
    this.pz = Float32Array.from(dec(P.z, Uint16Array), v => v / 10);
    this.svf = Float32Array.from(dec(P.svf, Uint8Array), v => v / 255);
    this.D = dec(P.D, Uint8Array); this.env = dec(P.env, Uint8Array); this.steps = dec(P.steps, Uint8Array);
    this.edge = dec(P.edge, Uint16Array); this.s = dec(P.s, Uint8Array); this.hz = dec(P.hz, Uint8Array);
    this.pgrid = new Grid(this.px, this.py, 8);
    this.ns = H.n;
    this.sx = Float32Array.from(dec(H.x, Int16Array), v => v / 10); this.sy = Float32Array.from(dec(H.y, Int16Array), v => v / 10);
    this.big = dec(H.big, Uint8Array); this.type = dec(H.type, Uint8Array); this.est = dec(H.est, Uint8Array); this.sh = dec(H.h, Uint8Array);
    this.bigNames = H.bigNames;
    this.sgrid = new Grid(this.sx, this.sy, 20);
    // 人の「包み」: 道を4mおきに区切った点。1つの包みに、その道の人を長さの割合で分ける
    const NE = L.a.length, qx = [], qy = [], qe = [], qw = [];
    for (let e = 0; e < NE; e++) {
      if (L.sw[e]) continue;
      const a = L.a[e], b = L.b[e], ax = L.nodes[2 * a], ay = L.nodes[2 * a + 1], bx = L.nodes[2 * b], by = L.nodes[2 * b + 1];
      const n = Math.max(1, Math.round(L.L[e] / 4));
      for (let k = 0; k < n; k++) { const t = (k + 0.5) / n; qx.push(ax + (bx - ax) * t); qy.push(ay + (by - ay) * t); qe.push(e); qw.push(1 / n); }
    }
    this.qx = Float32Array.from(qx); this.qy = Float32Array.from(qy); this.qe = Int32Array.from(qe); this.qw = Float32Array.from(qw);
    this.qgrid = new Grid(this.qx, this.qy, 20);
    this.cityPeople = S.cityPeople; this.cityMax = Math.max(...S.cityPeople);
    this.zMin = S.zRange[0]; this.zMax = S.zRange[1];
  }
  // 時刻(小数)で、時間ごとの値をなめらかにつなぐ。stride=0 は24個の配列そのもの
  hv(arr, base, h, stride = 24) { const h0 = Math.floor(h) % 24, h1 = (h0 + 1) % 24, f = h - Math.floor(h), o = stride ? base * stride : 0; return lerp(arr[o + h0], arr[o + h1], f); }
  crowd(e, h) { return this.hv(this.L.n, e, h) / 10 * this.U.peak; }                                  // 混む瞬間に電車1両の広さに何人
  people(e, h) { return this.hv(this.L.n, e, h) / 10 * this.L.W[e] * this.L.L[e] / this.U.car_m2; } // その道にいる人(1時間の平均)
  shopOpen(i, h) { return this.hv(this.sh, i, h) / 100; }
  // いちばん近い点。edge(歩いている道)があればその道の点を、なければ地上の点を優先(真下の地下通路を拾わない)
  nearestPoint(x, y, edge = -1) {
    let best = -1, bd = 1e18, bestE = -1, bdE = 1e18, bestO = -1, bdO = 1e18;
    for (let rad = 12; rad <= 200 && best < 0; rad *= 2) this.pgrid.near(x, y, rad, i => {
      const d = (this.px[i] - x) ** 2 + (this.py[i] - y) ** 2;
      if (d < bd) { bd = d; best = i; }
      if (edge >= 0 && this.edge[i] === edge && d < bdE) { bdE = d; bestE = i; }
      if (this.env[i] < 2 && d < bdO) { bdO = d; bestO = i; }
    });
    if (edge >= 0) { if (bestE >= 0 && bdE < 30 * 30) return bestE; const closed = !!this.L.c[edge]; if (!closed && bestO >= 0 && bdO < 25 * 25) return bestO; return best; }
    return bestO >= 0 && bdO < 15 * 15 ? bestO : best;
  }
  horizon(i) { const out = new Float32Array(72), env = this.env[i]; for (let k = 0; k < 72; k++) { const v = this.hz[i * 72 + k]; out[k] = env >= 2 || v === 255 ? 90 : v; } return out; }

  // 聴いている場所の、音を決める材料ぜんぶ
  at(x, y, h, heading = 0, edgeHint = -1) {
    // データの外では有限の空の材料を返す。音を消すフェードは津田沼のページ側で行う。
    if (this.safeOutside && this.nearestPoint(x, y, edgeHint) < 0) return {
      i: -1, x, y, h, env: 3, closed: true, svf: 0, z: this.zMin, D: 6, steps: false,
      s: 0, edge: -1, c: 0, rho: 0, edgeClosed: true, N: 0, Nnear: 0,
      q: {d: [], a: [], cum: []}, nShops: 0, shops: [], hz: new Float32Array(72).fill(90),
      skyL: 0, skyR: 0, city: 0, outside: true
    };
    const i = this.nearestPoint(x, y, edgeHint), env = this.env[i], closed = env >= 2;
    const e = edgeHint >= 0 ? edgeHint : this.edge[i], c = this.crowd(e, h);
    const f = {i, x, y, h, env, closed, svf: closed ? 0 : this.svf[i], z: this.pz[i], D: this.D[i], steps: !!this.steps[i],
      s: this.hv(this.s, i, h) / 255, edge: e, c, rho: c / this.U.car_m2, edgeClosed: !!this.L.c[e]};
    // 人: 60m以内の包み。近いほど大きく聞こえる。地上から地下(逆も)の人はほとんど聞こえない
    const R = 60, qi = [], qc = [], qd = [], qa = [];
    let N = 0, Nnear = 0;
    this.qgrid.near(x, y, R, j => {
      const dx = this.qx[j] - x, dy = this.qy[j] - y, d = Math.hypot(dx, dy); if (d > R) return;
      const ee = this.qe[j], other = !!this.L.c[ee] !== closed;
      const p = this.people(ee, h) * this.qw[j]; if (p <= 0) return;
      const w = p / (1 + (d / 14) ** 2) * (other ? 0.12 : 1);
      N += w; if (d < 15) Nnear += p;
      qi.push(j); qd.push(d); qa.push(Math.atan2(dx, dy)); qc.push(N);
    });
    f.N = N; f.Nnear = Nnear; f.q = {d: qd, a: qa, cum: qc};
    // 立ち止まっているとき(歩いている道がわからない)は、12m以内でいちばん混む道の混み具合にする(交差点の中に立つ)
    if (edgeHint < 0) this.qgrid.near(x, y, 12, j => { const ee = this.qe[j]; if (!!this.L.c[ee] !== closed) return; if (Math.hypot(this.qx[j] - x, this.qy[j] - y) > 12) return; const cc = this.crowd(ee, h); if (cc > f.c) { f.c = cc; f.rho = cc / this.U.car_m2; f.edge = ee; } });
    // 店: 45m以内で開いているもの(近い順に20まで)
    const shops = [];
    this.sgrid.near(x, y, 45, j => {
      const d = Math.hypot(this.sx[j] - x, this.sy[j] - y); if (d > 45) return;
      const o = this.shopOpen(j, h); if (o < 0.05) return;
      shops.push({j, d, o, a: Math.atan2(this.sx[j] - x, this.sy[j] - y)});
    });
    shops.sort((a, b) => a.d - b.d); f.nShops = shops.length; f.shops = shops.slice(0, 24);
    // 空: 稜線と、進む向きから見た左右の空の開き(左右で音の明るさを変える)
    f.hz = this.horizon(i);
    let Ls = 0, Rs = 0;
    const k0 = Math.round(((heading * 180 / Math.PI) % 360 + 360) % 360 / 5);
    for (let k = 1; k < 36; k++) { Rs += Math.cos(f.hz[(k0 + k) % 72] * Math.PI / 180) ** 2; Ls += Math.cos(f.hz[(k0 - k + 72) % 72] * Math.PI / 180) ** 2; }
    f.skyL = Ls / 35; f.skyR = Rs / 35;
    f.city = this.hv(this.cityPeople, 0, h, 0);
    return f;
  }
}

// 人の密度(人/㎡)から歩く速さ(m/秒)。Weidmann(1993)の歩行者の基本図
function walkSpeed(rho) { if (rho < 0.2) return 1.34; return clamp(1.34 * (1 - Math.exp(-1.913 * (1 / rho - 1 / 5.4))), 0.12, 1.34); }

// ---------- 調律 ----------
// 根音: 海抜 11m(谷底) で G1(49Hz)、20m 上がるごとに1オクターブ上
const rootHz = z => 49 * Math.pow(2, (z - 11) / 20);
// 店の業種 → 根音からの音程(純正律)と音色
const VOICE = {
  food:     {r: [1, 3 / 2], oct: [3, 4], kind: "mallet"},
  shopping: {r: [6 / 5, 12 / 5], oct: [3, 4], kind: "glass"},
  service:  {r: [9 / 8, 4 / 3], oct: [3, 4], kind: "soft"},
  night:    {r: [9 / 5, 8 / 5], oct: [2, 3], kind: "neon"},
  leisure:  {r: [4 / 3, 3 / 2], oct: [3, 4], kind: "pulse"},
  learning: {r: [3 / 2, 2], oct: [3, 4], kind: "wood"},
  other:    {r: [8 / 5, 1], oct: [2, 3], kind: "soft"},
};

// ---------- 音のエンジン ----------
class Engine {
  constructor(ctx, city, opt = {}) {
    this.ctx = ctx; this.city = city; this.R = rng(opt.seed || 11);
    this.mute = Object.assign({sky: false, crowd: false, shops: false, breath: false, flat: false, far: false, hum: false}, opt.mute || {});
    this.first = true; this.pv = new Map();
    // 作り方のパターン(Engine.PATTERNS)。focus=主役だけ前に、pulse=足音を拍に店を乗せる、release=緊張と解放、body=音全体が呼吸、cross=横断歩道の誘導音
    this.V = Object.assign({focus: false, pulse: false, release: false, body: false, cross: false}, typeof opt.variant === "string" ? Engine.PATTERNS[opt.variant] : opt.variant || {});
    this.leader = null; this.leadT = -9; this.nextSub = 0; this.subK = 0; this.tFast = null; this.tSlow = null; this.lastRelease = -99; this.onRelease = null;
    this.onShop = null; this.f = null; this.t = 0; this.schedT = 0; this.root = rootHz(15);
    this.slope = 0; this.prev = null; this.lastWave = -1e9; this.waveI = -1; this.slot = 0;
    this.nextBreath = 0; this.nextStep = 0; this.stepSide = 1; this.nextArp = 0; this.arpK = 0; this.nextGust = 0;
    this.build(opt.out || ctx.destination);
  }
  // パラメータを目標の値へなめらかに。値がほとんど変わらないときは予定を入れない(予定がたまると重くなる)
  P(param, v, t, tau = 0.25) {
    const last = this.pv.get(param);
    if (!this.first && last !== undefined && Math.abs(v - last) <= 1e-4 + Math.abs(last) * 0.004) return;
    this.pv.set(param, v);
    if (this.first) param.setValueAtTime(v, Math.max(t, this.ctx.currentTime)); else param.setTargetAtTime(v, Math.max(t, this.ctx.currentTime), tau);
  }
  noiseBuf(sec, color = "white") {
    const ctx = this.ctx, n = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(1, n, ctx.sampleRate), d = b.getChannelData(0), R = this.R;
    let b0 = 0, b1 = 0, b2 = 0, last = 0;
    for (let i = 0; i < n; i++) {
      const w = R() * 2 - 1;
      if (color === "pink") { b0 = 0.99765 * b0 + w * 0.099046; b1 = 0.963 * b1 + w * 0.2965164; b2 = 0.57 * b2 + w * 1.0526913; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.2; }
      else if (color === "brown") { last = (last + 0.02 * w) / 1.02; d[i] = last * 3.5; }
      else d[i] = w * 0.5;
    }
    // つなぎ目を目立たなくする
    const fade = Math.floor(ctx.sampleRate * 0.05); for (let i = 0; i < fade; i++) { const g = i / fade; d[i] = d[i] * g + d[n - fade + i] * (1 - g); }
    return b;
  }
  loop(buf, dest, rate = 1) { const s = this.ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.connect(dest); s.start(0, this.R() * buf.duration); return s; }
  // 響き(作った残響)
  ir(sec, bright, early) {
    const ctx = this.ctx, n = Math.floor(ctx.sampleRate * sec), b = ctx.createBuffer(2, n, ctx.sampleRate), R = this.R;
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch); let lp = 0;
      for (let i = 0; i < n; i++) {
        const t = i / ctx.sampleRate, env = Math.pow(1 - i / n, 2.2) * Math.exp(-t * 3 / sec) * Math.min(1, t / 0.02);
        lp += (R() * 2 - 1 - lp) * bright; d[i] = lp * env;
      }
      // はじめの反射(タイルの部屋・ビルの谷)
      if (early) for (let k = 0; k < 14; k++) { const i = Math.floor(ctx.sampleRate * (0.004 + R() * 0.07)); d[i] += (R() < 0.5 ? -1 : 1) * (0.5 - k * 0.025); }
    }
    return b;
  }
  build(out) {
    const ctx = this.ctx, g = v => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const bq = (type, f, Q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = Q; return n; };
    this.g = g; this.bq = bq;
    // 出口: 圧縮 → 頭打ち → 出力
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.knee.value = 10; comp.ratio.value = 2; comp.attack.value = 0.008; comp.release.value = 0.22;
    const lim = ctx.createDynamicsCompressor(); lim.threshold.value = -4; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.002; lim.release.value = 0.08;
    this.master = g(0.9); comp.connect(lim); lim.connect(this.master); this.master.connect(out);
    // 幅(人の壁の中では音の幅がせまくなる): L' = L(1+w)/2 + R(1-w)/2
    const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2);
    this.wLL = g(1); this.wRR = g(1); this.wLR = g(0); this.wRL = g(0);
    split.connect(this.wLL, 0); split.connect(this.wLR, 0); split.connect(this.wRR, 1); split.connect(this.wRL, 1);
    this.wLL.connect(merge, 0, 0); this.wRL.connect(merge, 0, 0); this.wRR.connect(merge, 0, 1); this.wLR.connect(merge, 0, 1);
    merge.connect(comp);
    // 音の天井(空の広さ)
    this.ceil = bq("lowpass", 8000, 0.9); this.ceil.connect(split);
    this.breathMod = g(1); this.breathLp = bq("lowpass", 18000, 0.5); this.breathLp.connect(this.breathMod); this.breathMod.connect(this.ceil);
    this.bus = g(1); this.bus.connect(this.breathLp);
    // 響き: 空の下(長い・明るい)と、閉じた場所(短い・はじめの反射つき)
    this.revOpen = ctx.createConvolver(); this.revOpen.buffer = this.ir(4.2, 0.55, false);
    this.revRoom = ctx.createConvolver(); this.revRoom.buffer = this.ir(1.5, 0.25, true);
    this.sendOpen = g(0.2); this.sendRoom = g(0.1);
    this.bus.connect(this.sendOpen); this.sendOpen.connect(this.revOpen); this.revOpen.connect(this.ceil);
    this.bus.connect(this.sendRoom); this.sendRoom.connect(this.revRoom); this.revRoom.connect(this.ceil);
    // ビルの谷のこだま: 左右の壁を往復する時間(2×幅÷音速)で繰り返す
    this.flDelay = ctx.createDelay(1); this.flDelay.delayTime.value = 0.1; this.flFb = g(0); this.flSend = g(0); this.flTone = bq("bandpass", 1400, 0.6);
    this.bus.connect(this.flSend); this.flSend.connect(this.flDelay); this.flDelay.connect(this.flTone); this.flTone.connect(this.flFb); this.flFb.connect(this.flDelay); this.flTone.connect(this.ceil);

    // 層ごとの入口
    this.skyBus = g(1); this.crowdBus = g(1); this.shopBus = g(1); this.breathBus = g(1); this.bodyBus = g(1);
    for (const b of [this.skyBus, this.crowdBus, this.shopBus, this.breathBus, this.bodyBus]) b.connect(this.bus);
    this.duck = g(1); this.duck.connect(this.skyBus);  // 人の壁が空の音を押しつぶす

    const white = this.noiseBuf(6), pink = this.noiseBuf(7, "pink"), brown = this.noiseBuf(8, "brown");
    this.white = white;
    // --- 空: 稜線の波形(2つを入れ替えながら) + 5度上 + 地の音 ---
    this.skyLevel = g(0.0); this.skyLevel.connect(this.duck);
    this.slots = [0, 1].map(() => {
      const o1 = ctx.createOscillator(), o2 = ctx.createOscillator(), gg = g(0), g2 = g(0.3), lp = bq("lowpass", 2400, 0.5);
      o1.connect(gg); o2.connect(g2); g2.connect(gg); gg.connect(lp); lp.connect(this.skyLevel); o1.start(); o2.start(); return {o1, o2, g: gg, lp};
    });
    this.sub = ctx.createOscillator(); this.sub.type = "sine"; this.subG = g(0.05); this.sub.connect(this.subG); this.subG.connect(this.duck); this.sub.start();
    // 空気(空の広さ): 高い風の音。左右は進む向きから見た空の開き
    const airM = ctx.createChannelMerger(2);
    this.airL = g(0); this.airR = g(0);
    const aL = bq("highpass", 4200, 0.5), aR = bq("highpass", 4200, 0.5), aL2 = bq("lowpass", 13000), aR2 = bq("lowpass", 13000);
    this.loop(white, aL); this.loop(white, aR, 0.97); aL.connect(aL2); aR.connect(aR2); aL2.connect(this.airL); aR2.connect(this.airR);
    this.airL.connect(airM, 0, 0); this.airR.connect(airM, 0, 1); this.gust = g(1); airM.connect(this.gust); this.gust.connect(this.duck);
    this.airBand = [aL, aR];
    // 稜線のアルペジオ(空を前から右回りに見回す。建物が高いほど高い音、空が開いた方向は休み)
    this.arpBus = g(0.0); const arpEcho = ctx.createDelay(1); arpEcho.delayTime.value = 0.375; const arpFb = g(0.32), arpLp = bq("lowpass", 3000);
    this.arpBus.connect(this.skyBus); this.arpBus.connect(arpEcho); arpEcho.connect(arpLp); arpLp.connect(arpFb); arpFb.connect(arpEcho); arpLp.connect(this.skyBus);

    // --- 街の遠い唸り(時刻の街全体の人) ---
    this.far = g(0); const farLp = bq("lowpass", 320, 0.6); this.loop(brown, farLp); farLp.connect(this.far); this.far.connect(this.bus);

    // --- 人: 粒の素材と、塊(ノイズの層)と、圧 ---
    this.grains = this.makeGrains();
    // 粒の左右: 1粒ごとにパンを作ると重いので、9つの決まった位置に振り分ける
    this.panBus = []; for (let k = 0; k < 9; k++) { const p = ctx.createStereoPanner(); p.pan.value = (k - 4) / 4 * 0.95; p.connect(this.crowdBus); this.panBus.push(p); }
    this.massBp = bq("bandpass", 2500, 0.8); this.massG = g(0); this.loop(pink, this.massBp); this.massBp.connect(this.massG); this.massG.connect(this.crowdBus);
    this.mass2Bp = bq("bandpass", 700, 1.2); this.mass2G = g(0); this.loop(pink, this.mass2Bp, 0.93); this.mass2Bp.connect(this.mass2G); this.mass2G.connect(this.crowdBus);
    // 圧: 根音の下で、飽和させた低い音
    this.press = ctx.createOscillator(); this.press.type = "triangle"; this.press2 = ctx.createOscillator(); this.press2.type = "sine";
    const sh = ctx.createWaveShaper(), curve = new Float32Array(1024); for (let i = 0; i < 1024; i++) { const x = i / 511.5 - 1; curve[i] = Math.tanh(3.2 * x); } sh.curve = curve;
    this.pressDrive = g(0.6); this.pressLp = bq("lowpass", 260, 1.4); this.pressG = g(0);
    this.press.connect(this.pressDrive); this.press2.connect(this.pressDrive); this.pressDrive.connect(sh); sh.connect(this.pressLp); this.pressLp.connect(this.pressG); this.pressG.connect(this.crowdBus);
    const pn = g(0.5), pnBp = bq("lowpass", 160); this.loop(brown, pnBp); pnBp.connect(pn); pn.connect(this.pressDrive);
    this.press.start(); this.press2.start();

    // --- 地下・屋内: 50Hz の唸りと蛍光灯 ---
    this.humG = g(0);
    for (const [f, a, type] of [[50, 0.5, "sine"], [100, 0.35, "sine"], [150, 0.18, "triangle"], [250, 0.06, "sine"]]) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; const og = g(a); o.connect(og); og.connect(this.humG); o.start(); }
    const buzz = ctx.createOscillator(); buzz.type = "sawtooth"; buzz.frequency.value = 100; const bzBp = bq("bandpass", 3600, 9), bzG = g(0.05); buzz.connect(bzBp); bzBp.connect(bzG); bzG.connect(this.humG); buzz.start();
    this.humG.connect(this.bodyBus);

    // --- 息 ---
    this.brSrc = g(1); this.loop(pink, this.brSrc);
    this.brF1 = bq("bandpass", 900, 1.6); this.brF2 = bq("bandpass", 2100, 2.2); this.brHp = bq("highpass", 300);
    this.brEnv = g(0); this.brSrc.connect(this.brHp); this.brHp.connect(this.brF1); this.brHp.connect(this.brF2);
    const brMix = g(1); this.brF1.connect(brMix); this.brF2.connect(brMix); brMix.connect(this.brEnv); this.brEnv.connect(this.breathBus);
    this.brLevel = this.breathBus.gain;

    // --- 足音の素材(場所ごと) ---
    this.steps = {open: this.makeStep("open"), deck: this.makeStep("deck"), closed: this.makeStep("closed"), stairs: this.makeStep("stairs")};
    // 解放: 響きが一気に広がる送りと、落ち着いた和音の入口
    this.bloomSend = g(0); this.bus.connect(this.bloomSend); this.bloomSend.connect(this.revOpen);
    this.padBus = g(1); this.padBus.connect(this.bus);
    // 緊張: 人の壁の中で、根音に半音と増4度でぶつかる濁り
    this.tens1 = ctx.createOscillator(); this.tens2 = ctx.createOscillator(); this.tens1.type = this.tens2.type = "sawtooth";
    const tLp = bq("lowpass", 900, 0.8); this.tensG = g(0); this.tens1.connect(tLp); this.tens2.connect(tLp); tLp.connect(this.tensG); this.tensG.connect(this.bus); this.tens1.start(); this.tens2.start();
  }
  // 砂鉄の粒: 金属的な短いこすれ(高い)と、布や体の擦れ(低い)
  makeGrains() {
    const ctx = this.ctx, sr = ctx.sampleRate, R = this.R, out = [];
    for (let k = 0; k < 40; k++) {
      const metal = k < 28, len = Math.floor(sr * (metal ? 0.004 + R() * 0.022 : 0.03 + R() * 0.05));
      const b = ctx.createBuffer(1, len, sr), d = b.getChannelData(0);
      const fs = metal ? [1800 + R() * 7000, 2500 + R() * 6000, 4000 + R() * 5000] : [250 + R() * 900, 600 + R() * 1200];
      const res = fs.map(f => { const r = metal ? 0.995 - R() * 0.01 : 0.97, w = TAU * f / sr; return {a1: 2 * r * Math.cos(w), a2: -r * r, y1: 0, y2: 0}; });
      let peak = 1e-9; const dec_ = metal ? 6 / len : 3 / len;
      for (let i = 0; i < len; i++) {
        const env = Math.min(1, i / (sr * 0.0004)) * Math.exp(-i * dec_), x = (R() * 2 - 1) * env; let y = 0;
        for (const z of res) { const v = x + z.a1 * z.y1 + z.a2 * z.y2; z.y2 = z.y1; z.y1 = v; y += v; }
        d[i] = y + x * (metal ? 0.3 : 1.5); peak = Math.max(peak, Math.abs(d[i]));
      }
      for (let i = 0; i < len; i++) d[i] /= peak;
      out.push({b, metal});
    }
    return out;
  }
  makeStep(kind) {
    const ctx = this.ctx, sr = ctx.sampleRate, R = this.R, out = [];
    for (let v = 0; v < 4; v++) {
      const len = Math.floor(sr * (kind === "deck" ? 0.35 : kind === "closed" ? 0.12 : 0.09)), b = ctx.createBuffer(1, len, sr), d = b.getChannelData(0);
      let ph = 0, lp = 0; const f0 = (kind === "stairs" ? 110 : 85) * (0.9 + R() * 0.2);
      const res = kind === "deck" ? [620, 1170, 2330].map(f => ({a1: 2 * 0.9994 * Math.cos(TAU * f * (0.97 + R() * 0.06) / sr), a2: -0.9994 * 0.9994, y1: 0, y2: 0})) : [];
      for (let i = 0; i < len; i++) {
        const t = i / sr, fr = f0 * (1 + 1.4 * Math.exp(-t * 60)); ph += TAU * fr / sr;
        const thump = Math.sin(ph) * Math.exp(-t * 38) * 0.9;
        const n = R() * 2 - 1; lp += (n - lp) * (kind === "closed" ? 0.75 : 0.5);
        const scuff = (n - lp) * Math.exp(-t * (kind === "closed" ? 120 : 70)) * (kind === "closed" ? 0.8 : 0.45);
        let ring = 0; for (const z of res) { const vv = scuff * 0.05 + z.a1 * z.y1 + z.a2 * z.y2; z.y2 = z.y1; z.y1 = vv; ring += vv; }
        d[i] = thump + scuff + ring * 0.08;
      }
      let pk = 1e-9; for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(d[i])); for (let i = 0; i < len; i++) d[i] /= pk;
      out.push(b);
    }
    return out;
  }
  // 空の稜線 → 波形。稜線(0〜90°)を1周1波形として倍音に分け、基音(純音)に足す。ギザギザ(エネルギー)が大きいほど倍音を強く
  skyWave(hz) {
    const N = 72, H = 28, re = new Float32Array(H + 1), im = new Float32Array(H + 1);
    let mean = 0; for (let k = 0; k < N; k++) mean += hz[k] / 90; mean /= N;
    let E = 0;
    for (let n = 1; n <= H; n++) {
      let a = 0, b = 0; for (let k = 0; k < N; k++) { const w = hz[k] / 90 - mean, ph = TAU * n * k / N; a += w * Math.cos(ph); b += w * Math.sin(ph); }
      re[n] = a * 2 / N; im[n] = b * 2 / N; E += re[n] ** 2 + im[n] ** 2;
    }
    E = Math.sqrt(E);
    // 天井まで閉じた所(地下)は稜線が平ら → 純音。開いた広場もほぼ純音。ビルの谷のギザギザほど、ざらつく
    const gain = clamp(E * 7, 0, 3.2) / (E + 1e-6);
    for (let n = 1; n <= H; n++) { re[n] *= gain; im[n] *= gain; }
    im[1] += 1.0;  // 基音
    let s = 0; for (let n = 1; n <= H; n++) s += Math.hypot(re[n], im[n]);
    for (let n = 1; n <= H; n++) { re[n] /= s * 0.55; im[n] /= s * 0.55; }
    return {wave: this.ctx.createPeriodicWave(re, im, {disableNormalization: true}), E};
  }

  // ---------- 毎回(約40msごと)呼ぶ ----------
  // L = {x, y, heading(北から右回り, rad), moving(bool)}
  tick(now, L, h, look = 0.12) {
    const ctx = this.ctx, f = this.city.at(L.x, L.y, h, L.heading || 0, L.edge != null ? L.edge : -1), m = this.mute;
    this.f = f; this.t = now;
    // 坂(進んだ距離あたりの高さの変化)
    // 8m 進むごとに測り、なめらかにする(点の高さの細かいでこぼこで息が乱れないように)
    if (this.prev) { const ds = Math.hypot(L.x - this.prev.x, L.y - this.prev.y); if (ds > 8) { this.slope = lerp(this.slope, clamp((f.z - this.prev.z) / ds, -0.2, 0.2), 0.4); this.prev = {x: L.x, y: L.y, z: f.z}; } }
    else this.prev = {x: L.x, y: L.y, z: f.z};
    if (!L.moving) this.slope *= 0.95;
    const svf = f.svf, open = f.closed ? 0 : svf, wall = clamp((f.c - 25) / 55), encl = f.closed ? 1 : 1 - svf;
    this.wall = wall;
    // 高さ → 根音
    this.root = rootHz(m.flat ? 18 : f.z);
    const root = this.root, T = now;
    // 空
    if (f.i !== this.waveI && now - this.lastWave > 0.7) {
      const {wave, E} = this.skyWave(f.hz); this.E = E;
      const nx = this.slots[1 - this.slot], cur = this.slots[this.slot];
      nx.o1.setPeriodicWave(wave); nx.o2.setPeriodicWave(wave);
      this.P(nx.g.gain, 1, T, 0.35); this.P(cur.g.gain, 0, T, 0.35);
      this.slot = 1 - this.slot; this.waveI = f.i; this.lastWave = now;
    }
    for (const s of this.slots) { this.P(s.o1.frequency, root * 2, T, 0.9); this.P(s.o2.frequency, root * 3 * 1.002, T, 0.9); this.P(s.lp.frequency, 900 + 3600 * (1 - open) , T, 0.6); }
    this.P(this.sub.frequency, root, T, 0.9);
    const skyOn = m.sky ? 0 : 1;
    this.P(this.skyLevel.gain, skyOn * (0.012 + 0.04 * encl), T, 0.6);
    this.P(this.subG.gain, skyOn * (f.closed ? 0.05 : 0.03), T, 0.6);
    this.P(this.airL.gain, skyOn * 0.075 * Math.pow(open, 1.6) * (0.4 + 0.6 * f.skyL / Math.max(0.01, (f.skyL + f.skyR) / 2) / 2), T, 0.5);
    this.P(this.airR.gain, skyOn * 0.075 * Math.pow(open, 1.6) * (0.4 + 0.6 * f.skyR / Math.max(0.01, (f.skyL + f.skyR) / 2) / 2), T, 0.5);
    for (const a of this.airBand) this.P(a.frequency, 2600 + 4200 * open, T, 0.6);
    this.P(this.arpBus.gain, skyOn * 0.5, T, 0.5);
    // 音の天井と響き
    this.P(this.ceil.frequency, f.closed ? 3200 : 2000 * Math.pow(2, 3.1 * svf), T, 0.5);
    this.P(this.sendOpen.gain, f.closed ? 0.02 : 0.08 + 0.42 * Math.pow(svf, 1.3), T, 0.6);
    this.P(this.sendRoom.gain, f.closed ? 0.55 : 0.05 + 0.25 * (1 - svf), T, 0.6);
    const D = f.closed ? 6 : f.D, canyon = f.closed ? 0.35 : clamp(1 - D / 45) * clamp((0.75 - svf) / 0.45);
    this.P(this.flDelay.delayTime, clamp(2 * D / 343, 0.012, 0.5), T, 0.4);
    this.P(this.flFb.gain, 0.62 * canyon, T, 0.5); this.P(this.flSend.gain, 0.5 * canyon, T, 0.5);
    // 遠い街
    this.P(this.far.gain, (m.far ? 0 : 1) * 0.16 * Math.pow(f.city / this.city.cityMax, 0.8) * (0.35 + 0.65 * open), T, 1.0);
    // 人
    const cr = m.crowd ? 0 : 1, N = f.N;
    // 数えられる粒(1人あたり 0.4回/秒、多くて160回/秒) → 多すぎる分は塊(ノイズ)になる。dens: 聞こえる人 40人で0、540人で1
    this.lambda = Math.min(160, N * 0.4);
    const dens = clamp((N - 40) / 500); this.dens = dens;
    this.P(this.massG.gain, cr * 0.3 * Math.pow(dens, 1.0), T, 0.6);
    this.P(this.massBp.frequency, 3400 * Math.pow(0.35, dens), T, 0.8); this.P(this.massBp.Q, 0.7 + 1.8 * dens, T, 0.8);
    this.P(this.mass2G.gain, cr * clamp(0.12 * dens * dens + 0.12 * wall, 0, 0.22), T, 0.6);
    this.P(this.press.frequency, root / 2, T, 0.9); this.P(this.press2.frequency, root / 2 * 1.5 * 1.003, T, 0.9);
    this.P(this.pressG.gain, cr * 0.2 * Math.pow(wall, 1.2), T, 0.5); this.P(this.pressDrive.gain, 0.4 + 2.4 * wall, T, 0.5);
    this.P(this.duck.gain, 1 - 0.75 * wall * cr, T, 0.4);
    const w = 1 - 0.8 * wall * cr;
    this.P(this.wLL.gain, (1 + w) / 2, T, 0.5); this.P(this.wRR.gain, (1 + w) / 2, T, 0.5); this.P(this.wLR.gain, (1 - w) / 2, T, 0.5); this.P(this.wRL.gain, (1 - w) / 2, T, 0.5);
    // 地下の唸り
    this.P(this.humG.gain, m.hum ? 0 : f.closed ? 0.07 : f.env === 1 ? 0.012 : 0, T, 0.8);
    // 息の速さ(1分あたり): ふだん11回。道の息苦しさ・上り坂・人の壁・歩いていること で速く
    const brTarget = clamp(11 + 13 * f.s + 9 * wall + 140 * Math.max(0, this.slope) + (L.moving ? 3 : 0), 9, 38);
    this.breathRate = this.breathRate == null ? brTarget : lerp(this.breathRate, brTarget, 0.04);  // 息は急に変わらない(約1秒でなじむ)
    this.P(this.brLevel, m.breath || this.V.body ? 0 : 1, T, 0.3);
    const V = this.V;
    // B: 主役だけ前に。その場所で渋谷の中でいちばん目立つもの(人・店・空)を選ぶ(1.5秒は替えない、0.12以上の差で交代)
    if (V.focus) {
      const sc = {crowd: Math.max(clamp(Math.log(Math.max(N, 1) / 20) / Math.log(25)), wall), shops: clamp((f.nShops - 15) / 60), sky: f.closed ? 0.75 : clamp((svf - 0.45) / 0.3)};
      let best = this.leader || "sky"; for (const k in sc) if (sc[k] > sc[best] + 0.12) best = k;
      if (this.leader == null || (best !== this.leader && now - this.leadT > 1.5)) { if (best !== this.leader) this.leadT = now; this.leader = best; }
      const quiet = Math.max(sc.crowd, sc.shops, sc.sky) < 0.2;  // どれも目立たない道は、全部を小さく
      this.quiet = quiet; this.scores = sc;
      const gl = (k, boost) => quiet ? 0.6 : k === this.leader ? boost : 0.25;
      this.P(this.crowdBus.gain, gl("crowd", 1), T, 0.5); this.P(this.shopBus.gain, gl("shops", 1.7), T, 0.5); this.P(this.skyBus.gain, gl("sky", 1.6), T, 0.5);
    }
    // D: 緊張と解放。緊張 ＝ 人の壁、または空のせまさ・地下。ぐっと下がった瞬間に解放
    if (V.release) {
      const ten = Math.max(wall, f.closed ? 0.8 : clamp((0.45 - svf) / 0.45) * 0.6);
      this.tFast = this.tFast == null ? ten : lerp(this.tFast, ten, 0.25); this.tSlow = this.tSlow == null ? ten : lerp(this.tSlow, ten, 0.025);
      this.tension = this.tFast;
      if (this.tSlow - this.tFast > 0.2 && now - this.lastRelease > 6) { this.release(now + 0.05); this.lastRelease = now; }
      this.P(this.tensG.gain, cr * 0.045 * Math.pow(wall, 1.3), T, 0.6);
      this.P(this.tens1.frequency, root * 2 * 16 / 15, T, 0.9); this.P(this.tens2.frequency, root * 2 * 45 / 32, T, 0.9);
    }
    this.crossing = V.cross && !!this.city.L.cross[f.edge];

    // ---------- 予定を入れる(今から look 秒先まで) ----------
    const t0 = Math.max(this.schedT, now), t1 = now + look;
    if (t1 > t0) { this.schedule(t0, t1, f, L); this.schedT = t1; }
    this.first = false;
    return f;
  }
  schedule(t0, t1, f, L) {
    const ctx = this.ctx, R = this.R, m = this.mute;
    // 砂鉄の粒: ポアソン過程。どの包みから来たかを人の重みで選び、方向 → 左右、距離 → 大きさ
    if (!m.crowd && this.lambda > 0 && f.q.cum.length) {
      const dt = t1 - t0, lam = this.lambda * dt; let n = 0;
      if (lam > 25) n = Math.round(lam + Math.sqrt(lam) * (R() + R() + R() - 1.5) * 2); else { const Lm = Math.exp(-lam); let p = 1; do { n++; p *= R(); } while (p > Lm); n--; }
      const cum = f.q.cum, tot = cum[cum.length - 1];
      for (let k = 0; k < n; k++) {
        const u = R() * tot; let lo = 0, hi = cum.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < u) lo = mid + 1; else hi = mid; }
        const d = f.q.d[lo], rel = f.q.a[lo] - (L.heading || 0), pan = clamp(Math.sin(rel) * Math.min(1, d / 6), -0.95, 0.95);
        const gr = this.grains[Math.floor(R() * this.grains.length)], t = t0 + R() * dt;
        const s = ctx.createBufferSource(); s.buffer = gr.b; s.playbackRate.value = (0.75 + R() * 0.5) * (gr.metal ? 1 : 0.9);
        const gg = ctx.createGain(); gg.gain.value = (gr.metal ? 0.26 : 0.3) * (0.35 + 0.65 * R()) / (1 + d / 9) * (1 - 0.4 * this.wall);
        s.connect(gg); gg.connect(this.panBus[Math.round((pan / 0.95 + 1) * 4)]); s.start(t); s.stop(t + gr.b.duration / s.playbackRate.value + 0.01);
      }
    }
    const V = this.V;
    // C: 足音を拍にする。半歩きざみの格子に、店(周期 4〜16歩)と横断歩道の誘導音を乗せる。人の密度で歩く速さが落ちると、テンポも落ちる
    if (V.pulse) while (this.nextSub < t1) {
      const t = Math.max(this.nextSub, t0), v = walkSpeed(f.rho), cad = L.moving ? clamp(v / (0.42 + 0.22 * v), 0.9, 2.0) : 0.9, k = this.subK++;
      if (k % 2 === 0 && L.moving && !m.breath) this.footstep(t, f, (k / 2) % 4 === 0, true);
      if (!m.shops) { let n = 0; for (const sp of f.shops) { const per = [8, 12, 16, 24, 32][Math.floor(hash(sp.j, 1) * 5)], ph = Math.floor(hash(sp.j, 2) * per); if (((k - ph) % per + per) % per === 0 && n < 3) { this.shopNote(t, sp, f, L); n++; } } }
      if (this.crossing) this.crossTone(t, f, k);
      this.nextSub = t + 1 / (2 * cad);
    }
    // 店: それぞれの周期(1.6〜8秒、0.2秒きざみ)と位相で鳴る
    if (!m.shops && !V.pulse) for (const sp of f.shops) {
      const j = sp.j, per = 1.6 + Math.round(hash(j, 1) * 32) * 0.2, ph = hash(j, 2) * per;
      let k = Math.ceil((t0 - ph) / per);
      for (let t = ph + k * per; t < t1; t = ph + (++k) * per) if (t >= t0) this.shopNote(t, sp, f, L);
    }
    // 稜線のアルペジオ: 前から右回りに10度ずつ、1歩0.18秒(1周6.5秒)
    if (!m.sky) while (this.nextArp < t1) {
      const t = Math.max(this.nextArp, t0), k0 = Math.round(((L.heading || 0) * 180 / Math.PI % 360 + 360) % 360 / 5), k = (k0 + this.arpK * 2) % 72, th = f.hz[k];
      if (th >= 10 && !f.closed) {
        const step = Math.round(clamp((th - 10) / 70) * 11), scale = [1, 9 / 8, 6 / 5, 4 / 3, 3 / 2, 8 / 5, 9 / 5], deg = scale[step % 7] * Math.pow(2, Math.floor(step / 7));
        const fr = this.root * 8 * deg, rel = k * 5 * Math.PI / 180 - (L.heading || 0);
        this.pluck(t, fr, 0.022 * (0.5 + 0.5 * (1 - f.svf)), Math.sin(rel) * 0.7, 0.5, this.arpBus, "glass");
      }
      this.arpK = (this.arpK + 1) % 36; this.nextArp = t + 0.18;
    }
    // 息: 吸う(短く高く) → 吐く(長く低く)
    if (!m.breath) while (this.nextBreath < t1) {
      const t = Math.max(this.nextBreath, t0), per = 60 / this.breathRate, ins = per * (0.36 - 0.06 * f.s), ex = per * 0.5;
      if (V.body) {  // D: 息の音は出さず、音全体が吸うと明るく大きく、吐くと暗く小さくなる。息苦しいほど速く深く
        const depth = 0.1 + 0.22 * f.s + 0.15 * this.wall, bm = this.breathMod.gain, bl = this.breathLp.frequency;
        bm.setTargetAtTime(1, t, ins * 0.4); bm.setTargetAtTime(1 - depth, t + ins, ex * 0.35);
        bl.setTargetAtTime(18000, t, ins * 0.4); bl.setTargetAtTime(18000 * Math.pow(0.25, depth * 2.5), t + ins, ex * 0.35);
        this.nextBreath = t + per; continue;
      }
      const amp = 0.04 + 0.07 * f.s + 0.06 * this.wall, g = this.brEnv.gain;
      g.setTargetAtTime(amp * 0.75, t, ins * 0.35); g.setTargetAtTime(0.0, t + ins, 0.05);
      g.setTargetAtTime(amp, t + ins + 0.05, ex * 0.18); g.setTargetAtTime(0, t + ins + 0.05 + ex * 0.45, ex * 0.3);
      this.brF1.frequency.setTargetAtTime(1200 + 500 * f.s, t, 0.05); this.brF2.frequency.setTargetAtTime(2600, t, 0.05);
      this.brF1.frequency.setTargetAtTime(650 + 250 * f.s, t + ins, 0.08); this.brF2.frequency.setTargetAtTime(1700, t + ins, 0.08);
      this.nextBreath = t + per;
    }
    // 足音: 速さ(人の密度で決まる)と歩幅から歩数。場所で音が変わる
    if (L.moving && !m.breath && !V.pulse) while (this.nextStep < t1) {
      const t = Math.max(this.nextStep, t0), v = walkSpeed(f.rho), cad = clamp(v / (0.42 + 0.22 * v), 0.9, 2.0);
      this.footstep(t, f, false, false);
      this.nextStep = t + 1 / cad;
    } else if (!L.moving) this.nextStep = Math.max(this.nextStep, t1);
    // 風(空の広い所で、ゆっくりした息のような強弱)
    while (this.nextGust < t1) { const t = Math.max(this.nextGust, t0); this.gust.gain.setTargetAtTime(0.45 + 0.9 * R(), t, 1.2); this.nextGust = t + 1.5 + 3 * R(); }
  }
  // 足音(場所で音が変わる)。tonal: 根音の2倍に合わせた低い「トン」を足して拍にする(4歩ごとに少し強く)
  footstep(t, f, accent, tonal) {
    const ctx = this.ctx, R = this.R, kind = f.steps ? "stairs" : f.closed ? "closed" : f.env === 1 ? "deck" : "open", bank = this.steps[kind];
    const s = ctx.createBufferSource(); s.buffer = bank[Math.floor(R() * bank.length)]; s.playbackRate.value = 0.95 + R() * 0.1 + (kind === "stairs" ? Math.sign(this.slope) * 0.12 : 0);
    const gg = ctx.createGain(); gg.gain.value = (kind === "deck" ? 0.13 : 0.1) * (0.8 + 0.4 * R()); const p = ctx.createStereoPanner(); p.pan.value = 0.12 * this.stepSide; this.stepSide *= -1;
    s.connect(gg); gg.connect(p); p.connect(this.bodyBus); s.start(t);
    if (tonal) {
      const o = ctx.createOscillator(), og = ctx.createGain(), a = accent ? 0.16 : 0.1;
      o.frequency.setValueAtTime(this.root * 4, t); o.frequency.exponentialRampToValueAtTime(this.root * 2, t + 0.04);
      og.gain.setValueAtTime(0, t); og.gain.linearRampToValueAtTime(a, t + 0.004); og.gain.setTargetAtTime(0, t + 0.01, 0.07);
      o.connect(og); og.connect(this.bodyBus); o.start(t); o.stop(t + 0.5);
    }
  }
  // 横断歩道の誘導音(ぼかしたもの)。東西の横断歩道は「ピヨ」、南北は「カッコー」
  crossTone(t, f, k) {
    const L = this.city.L, e = f.edge, a = L.a[e], b = L.b[e], ew = Math.abs(L.nodes[2 * b] - L.nodes[2 * a]) > Math.abs(L.nodes[2 * b + 1] - L.nodes[2 * a + 1]);
    const ctx = this.ctx, tone = (t0, f0, f1, dur, amp) => {
      const o = ctx.createOscillator(), g = ctx.createGain(), lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 2600;
      o.frequency.setValueAtTime(f0, t0); o.frequency.exponentialRampToValueAtTime(f1, t0 + dur * 0.7);
      g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(amp, t0 + 0.01); g.gain.setTargetAtTime(0, t0 + dur * 0.6, dur * 0.3);
      o.connect(lp); lp.connect(g); g.connect(this.bus); o.start(t0); o.stop(t0 + dur * 2.5);
    };
    if (ew) { if (k % 2 === 0) tone(t, 2100, 3000, 0.07, 0.03); }
    else if (k % 4 === 0) { tone(t, 1150, 1100, 0.12, 0.03); tone(t + 0.2, 920, 880, 0.4, 0.03); }
  }
  // 解放: 緊張がぐっと下がった瞬間。響きが広がり、根音の上の落ち着いた和音がふくらんで消える
  release(t) {
    const ctx = this.ctx, r = this.root, b = this.bloomSend.gain;
    b.cancelScheduledValues(t); b.setValueAtTime(0, t); b.linearRampToValueAtTime(0.9, t + 0.25); b.setTargetAtTime(0, t + 0.6, 1.2);
    for (const [mul, a] of [[2, 0.05], [3, 0.04], [4, 0.035], [5, 0.03], [6, 0.022], [8, 0.014]]) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = r * mul * (1 + (this.R() - 0.5) * 0.004);
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + 0.35); g.gain.setTargetAtTime(0, t + 0.8, 1.4);
      o.connect(g); g.connect(this.padBus); o.start(t); o.stop(t + 7);
    }
    this.gust.gain.setTargetAtTime(1.6, t, 0.2);
    if (this.onRelease) this.onRelease(t);
  }
  // 店の一音
  shopNote(t, sp, f, L) {
    const c = this.city, kind = c.bigNames[c.big[sp.j]] || "other", V = VOICE[kind] || VOICE.other;
    const r = V.r[hash(sp.j, 3) < 0.62 ? 0 : 1], oct = V.oct[hash(sp.j, 4) < 0.55 ? 0 : 1];
    const fr = this.root * r * Math.pow(2, oct), est = !!c.est[sp.j];
    const amp = 0.2 * Math.pow(sp.o, 0.7) / (1 + Math.pow(sp.d / 9, 1.4)) * (1 - 0.45 * this.wall);
    const pan = clamp(Math.sin(sp.a - (L.heading || 0)) * Math.min(1, sp.d / 5), -0.9, 0.9);
    this.pluck(t, fr, amp, pan, est ? 1 : 0, this.shopBus, V.kind);
    if (this.onShop) this.onShop(t, sp.j, amp, kind);
  }
  // 音色(推定の店は blur=1: 立ち上がりをゆっくり、こもらせる)
  pluck(t, fr, amp, pan, blur, dest, kind) {
    const ctx = this.ctx, o = ctx.createOscillator(), gg = ctx.createGain(), p = ctx.createStereoPanner(), lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = blur > 0.9 ? 1400 : 9000; p.pan.value = pan;
    const atk = blur > 0.9 ? 0.06 : 0.003, dur = {mallet: 0.6, glass: 1.6, soft: 0.9, neon: 1.1, pulse: 0.35, wood: 0.25}[kind] || 0.8;
    gg.gain.value = 0; gg.gain.setValueAtTime(0, t); gg.gain.linearRampToValueAtTime(amp, t + atk); gg.gain.setTargetAtTime(0, t + atk, dur / 4);
    o.frequency.value = fr; let mod = null, mg = null, o2 = null;
    if (kind === "glass" || kind === "mallet" || kind === "pulse") {
      mod = ctx.createOscillator(); mg = ctx.createGain(); mod.frequency.value = fr * (kind === "glass" ? 3.5 : kind === "mallet" ? 4 : 1);
      const idx = fr * (kind === "glass" ? 1.8 : kind === "mallet" ? 1.2 : 2.2);
      mg.gain.setValueAtTime(idx, t); mg.gain.setTargetAtTime(idx * 0.05, t, dur / 6); mod.connect(mg); mg.connect(o.frequency); mod.start(t); mod.stop(t + dur * 1.6);
    }
    if (kind === "neon") { o.type = "sawtooth"; o2 = ctx.createOscillator(); o2.type = "sawtooth"; o2.frequency.value = fr * 1.006; o2.connect(lp); o2.start(t); o2.stop(t + dur * 1.6);
      lp.frequency.value = blur > 0.9 ? 900 : 1700; gg.gain.cancelScheduledValues(t); gg.gain.setValueAtTime(0, t); gg.gain.linearRampToValueAtTime(amp * 0.5, t + 0.12); gg.gain.setTargetAtTime(0, t + 0.3, dur / 3); }
    if (kind === "wood") o.type = "triangle";
    if (kind === "pulse") { gg.gain.setValueAtTime(amp, t + 0.13); gg.gain.setTargetAtTime(0, t + 0.14, 0.05); }
    o.connect(lp); lp.connect(gg); gg.connect(p); p.connect(dest); o.start(t); o.stop(t + dur * 1.6);
  }
}

// ---------- 道を探す(56 の道。人の壁をよける道と、いちばん近い道) ----------
class Router {
  constructor(L, tol = 25, lam = 10) {
    this.L = L; this.tol = tol; this.lam = lam; const NE = L.a.length; this.NN = L.nodes.length / 2;
    this.adj = Array.from({length: this.NN}, () => []);
    for (let e = 0; e < NE; e++) if (L.ok[e]) { this.adj[L.a[e]].push(e); this.adj[L.b[e]].push(e); }
    this.okNode = new Uint8Array(this.NN); for (let e = 0; e < NE; e++) if (L.ok[e] && !L.c[e]) { this.okNode[L.a[e]] = 1; this.okNode[L.b[e]] = 1; }
  }
  nearestNode(x, y) { const L = this.L; let best = -1, bd = 1e18; for (let i = 0; i < this.NN; i++) if (this.okNode[i]) { const d = (L.nodes[2 * i] - x) ** 2 + (L.nodes[2 * i + 1] - y) ** 2; if (d < bd) { bd = d; best = i; } } return best; }
  search(src, dst, cost) {
    const L = this.L, NN = this.NN, dist = new Float64Array(NN).fill(Infinity), prev = new Int32Array(NN).fill(-1), heap = [[0, src]]; dist[src] = 0;
    const push = it => { heap.push(it); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const t = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; let i = 0; for (;;) { const a = 2 * i + 1, b = a + 1; let m = i; if (a < heap.length && heap[a][0] < heap[m][0]) m = a; if (b < heap.length && heap[b][0] < heap[m][0]) m = b; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return t; };
    while (heap.length) { const [d, u] = pop(); if (d > dist[u]) continue; if (u === dst) break;
      for (const e of this.adj[u]) { const v = L.a[e] === u ? L.b[e] : L.a[e], nd = d + cost(e); if (nd < dist[v]) { dist[v] = nd; prev[v] = e; push([nd, v]); } } }
    const nodes = [dst], edges = []; let u = dst; while (u !== src && prev[u] >= 0) { const e = prev[u]; edges.push(e); u = L.a[e] === u ? L.b[e] : L.a[e]; nodes.push(u); }
    return {nodes: nodes.reverse(), edges: edges.reverse()};
  }
  crowd(e, h) { const L = this.L, h0 = Math.floor(h) % 24; return L.n[e * 24 + h0] / 10 * L.unit.peak; }
  routes(src, dst, h) {
    const L = this.L, s = this.search(src, dst, e => L.L[e]);
    const p = this.search(src, dst, e => { const c = this.crowd(e, h); return L.L[e] * (c > this.tol ? 1 + this.lam * c / this.tol : 1); });
    const st = r => { let len = 0, bad = 0; for (const e of r.edges) { len += L.L[e]; if (this.crowd(e, h) > this.tol) bad += L.L[e]; } return {len, bad: bad / L.unit.walk_v * 60}; };
    return {short: s, avoid: p, S: st(s), P: st(p)};
  }
  xy(nodes) { return nodes.map(i => [this.L.nodes[2 * i], this.L.nodes[2 * i + 1]]); }
}

// ---------- 歩く人(道すじの上を、人の密度で決まる速さで進む) ----------
class Walker {
  constructor(xy, edges = null) { this.xy = xy; this.edges = edges; this.cum = [0]; for (let i = 1; i < xy.length; i++) this.cum.push(this.cum[i - 1] + Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1])); this.len = this.cum[this.cum.length - 1]; this.s = 0; this.j = 0; }
  at(s) {
    s = clamp(s, 0, this.len); let j = Math.min(this.j, this.cum.length - 2); while (j > 0 && this.cum[j] > s) j--; while (j < this.cum.length - 2 && this.cum[j + 1] < s) j++; this.j = j;
    const a = this.xy[j], b = this.xy[j + 1], L = this.cum[j + 1] - this.cum[j] || 1, t = (s - this.cum[j]) / L;
    // 向きは少し先を見てなめらかに
    const k = Math.min(this.xy.length - 1, j + 2), c = this.xy[k];
    return {x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, heading: Math.atan2(c[0] - a[0], c[1] - a[1]), edge: this.edges ? this.edges[j] : null};
  }
  advance(dt, v) { this.s = Math.min(this.len, this.s + v * dt); return this.s >= this.len; }
}

// パターン: A いまの音 / B 主役だけ / C ＋リズム / D ＋緊張と解放・音全体の呼吸・横断歩道
Engine.PATTERNS = {
  A: {},
  B: {focus: true},
  C: {focus: true, pulse: true},
  D: {focus: true, pulse: true, release: true, body: true, cross: true},
};
G.ShibuyaSound = {City, Engine, Walker, Router, walkSpeed, rootHz, VOICE};
})(typeof window !== "undefined" ? window : globalThis);
