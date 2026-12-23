// チューナーの耳(音の計算だけ。画面は ui/tuner.js)
// 考え方:
// ・弦をはじいた瞬間を、音の成り立ち(周波数ごとの強さ)の「増えた分」で見つける。
//   増えた分だけを見て高さを決めるので、前に鳴らした弦の余韻が残っていても、今はじいた弦が分かる
//   (2弦 B は 6弦 E の3倍音と同じ高さ。波の形だけで測ると、6弦の余韻と混ざって6弦と読み違えていた)
// ・まわりの音の大きさは、弦が鳴っていないときだけ覚える(鳴らし続けても、細い弦の小さな音を締め出さない)
// ・細かい高さは、少しずらした2つの時間の「波の進み具合」の差から出す(1セントより細かい)
// ・はじいた直後は音が少し高めに出るので、落ち着いてから合否を見る
import { freqOf, midiOf } from './pitch.js';

const MIN_F = 58;
const MAX_F = 720; // 弦そのものの高さの上限(1弦を少し高く張っても届く)
const TOP_F = 1750; // 倍音を見る上限
const STIFF = 6e-5; // 弦の硬さで倍音が少し高めにずれる分(ギターの弦のだいたいの値)
const REF_MS = 210; // 「増えた分」をくらべる相手は、これだけ前の音

// 2のべき乗の長さの FFT(計算の表は1回だけ作る)
function makeFFT(n) {
  const cos = new Float32Array(n / 2);
  const sin = new Float32Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  const rev = new Uint32Array(n);
  let bits = 0;
  while (1 << bits < n) bits++;
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
    rev[i] = r;
  }
  return (re, im) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const a = re[i];
        re[i] = re[j];
        re[j] = a;
        const b = im[i];
        im[i] = im[j];
        im[j] = b;
      }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const half = len >> 1;
      const st = n / len;
      for (let i = 0; i < n; i += len) {
        for (let k = 0, t = 0; k < half; k++, t += st) {
          const p = i + k;
          const q = p + half;
          const xr = re[q] * cos[t] + im[q] * sin[t];
          const xi = im[q] * cos[t] - re[q] * sin[t];
          re[q] = re[p] - xr;
          im[q] = im[p] - xi;
          re[p] += xr;
          im[p] += xi;
        }
      }
    }
  };
}

const median = (a) => {
  const s = [...a].sort((x, y) => x - y);
  return s[s.length >> 1];
};

// マイクの1回分に要る長さ(画面側の AnalyserNode の fftSize)
export const bufferSizeFor = (sr) => (sr >= 60000 ? 32768 : sr >= 30000 ? 16384 : 8192);

// 倍音 h の高さは、弦の硬さのぶん h 倍より少し高い
const stretch = (h) => Math.sqrt((1 + STIFF * h * h) / (1 + STIFF));

export function createTunerCore(sr) {
  const D = sr >= 60000 ? 4 : sr >= 30000 ? 2 : 1;
  const fs = sr / D;
  const N = 4096; // 24kHz で約170ミリ秒
  const total = bufferSizeFor(sr) / D;
  const fft = makeFFT(N);
  const win = new Float32Array(N);
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 0.5)) / N);
  const y = new Float32Array(total);
  const re = new Float32Array(N);
  const im = new Float32Array(N);
  const BIN = fs / N;
  const K0 = Math.max(3, Math.floor(48 / BIN));
  const K1 = Math.min(N / 2 - 2, Math.ceil(TOP_F / BIN));

  let amb = null; // まわりの音(弦が鳴っていないときだけ覚える)
  let hist = []; // 少し前までの音の成り立ち
  let note = null; // いま鳴っている弦の音
  let cand = null; // はじいていないのに聞こえている音(続いたら採用)
  let soft = null; // 大きな余韻の中に、小さく現れた音
  let hf = []; // 高い音(はじく音)の大きさの流れ
  let hfFloor = 0;
  let clickT = -1e9; // はじく音の始まり
  let clickL = -1e9; // はじく音が最後に聞こえたとき
  let born = null; // 聞き始めた時刻
  let gone = { t: -1e9, f: 0 }; // 最後に鳴り終わった音

  const reset = () => {
    hist = [];
    note = null;
    cand = null;
    soft = null;
    gone = { t: -1e9, f: 0 };
  };

  // 新しいほうから N 個ぶんの、周波数ごとの強さ
  function spectrum() {
    const o = total - N;
    for (let i = 0; i < N; i++) {
      re[i] = y[o + i] * win[i];
      im[i] = 0;
    }
    fft(re, im);
    const P = new Float32Array(K1 + 2);
    const g = 4 / N;
    for (let k = K0 - 1; k <= K1 + 1; k++) P[k] = (re[k] * re[k] + im[k] * im[k]) * g * g;
    return P;
  }

  // 山(倍音の候補)を拾う。noise より十分大きいものだけ
  function peaksOf(S, noise) {
    const out = [];
    for (let k = K0; k <= K1; k++) {
      if (S[k] > S[k - 1] && S[k] >= S[k + 1] && S[k] > noise) {
        const a = Math.log(S[k - 1] + 1e-20);
        const b = Math.log(S[k] + 1e-20);
        const c = Math.log(S[k + 1] + 1e-20);
        const den = a + c - 2 * b;
        const off = den < 0 ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0;
        out.push({ f: (k + off) * BIN, a: Math.sqrt(S[k]) });
      }
    }
    // 強い山のすぐわき(窓のすそ)にできる小さな山は数えない
    out.sort((p, q) => q.a - p.a);
    const keep = [];
    for (const p of out) {
      if (keep.length >= 24) break;
      if (p.a < out[0].a * 0.02) break;
      if (keep.some((q) => Math.abs(q.f - p.f) < 3.2 * BIN && p.a < q.a * 0.35)) continue;
      keep.push(p);
    }
    return keep;
  }

  // f を弦の高さとしたとき、聞こえている山のうちどれだけを説明できるか
  function explain(pk, f) {
    let hit = 0;
    let all = 0;
    let sw = 0;
    let sf = 0;
    let low = 0; // 1〜3倍音の中に本当にある数
    const seen = new Set();
    for (const p of pk) {
      const w = p.a;
      all += w;
      const h = Math.max(1, Math.round(p.f / f));
      const e = p.f / (h * stretch(h)) / f - 1;
      if (Math.abs(p.f - h * stretch(h) * f) < Math.max(0.018 * p.f, 0.55 * BIN) && Math.abs(e) < 0.03) {
        hit += w;
        if (!seen.has(h)) {
          seen.add(h);
          if (h <= 3) low++;
          const ww = w * h;
          sw += ww;
          sf += ww * (p.f / (h * stretch(h)));
        }
      }
    }
    return { share: all ? hit / all : 0, f: sw ? sf / sw : f, low, n: seen.size };
  }

  // 弦 f の倍音のうち、mul の倍数でないもの(= 別の弦とは重ならないもの)が、前とくらべて何倍になったか(真ん中の値)。
  // 高い倍音ほど早く消えるので、同じ弦を弾き直せばはっきり伸びる。別の弦を弾いたのなら弱まっていく
  function regrown(P, before, f, mul, noise) {
    const r = [];
    let own = 0; // さっきの弦だけの倍音の大きさ
    let both = 0; // 別の弦と重なる倍音の大きさ
    for (let h = 1; h <= 14; h++) {
      const k = Math.round((f * h * stretch(h)) / BIN);
      if (k + 2 > K1) break;
      let p = 0;
      let q = 0;
      for (let j = Math.max(K0, k - 2); j <= k + 2; j++) {
        p += P[j];
        q += before[j];
      }
      if (h % mul === 0) both += Math.sqrt(p);
      else own += Math.sqrt(p);
      if (h % mul && Math.max(p, q) > noise * 40) r.push(Math.sqrt((p + noise) / (q + noise)));
    }
    if (own < both * 0.25) return 0; // さっきの弦はほとんど鳴っていない = 別の弦
    return r.length > 2 ? median(r) : 1;
  }

  // 2弦は6弦の3倍音、1弦は6弦の4倍音・5弦の3倍音と同じ高さ。太い弦のほうがしっかり鳴っているなら、
  // 細い弦を弾いたのか、太い弦の倍音を聞いているだけなのか言い切れない(その間は「できあがり」にしない)
  function lowerRings(P, f, med, strings, shift) {
    for (const s of strings) {
      const x = f / freqOf(s.midi + shift);
      const mul = Math.round(x);
      if (mul < 2 || mul > 5 || Math.abs(x / mul - 1) > 0.04) continue;
      let own = 0;
      let both = 0;
      for (let h = 1; h <= 14; h++) {
        const k = Math.round(((f / mul) * h * stretch(h)) / BIN);
        if (k + 2 > K1) break;
        let p = 0;
        for (let j = Math.max(K0, k - 2); j <= k + 2; j++) p += Math.max(0, P[j] - med * 4);
        if (h % mul) own += Math.sqrt(p);
        else both += Math.sqrt(p);
      }
      if (own > both * 0.9) return true;
    }
    return false;
  }

  // 山の並びから、弦の高さを1つ選ぶ。near: 高さ(音の番号)がどれかの弦に近いほど少し有利にする
  function choose(pk, near, lo, hi) {
    if (!pk.length) return null;
    const cands = [];
    for (const p of pk.slice(0, 8)) {
      for (let d = 1; d <= 6; d++) {
        const f = p.f / (d * stretch(d));
        if (f < lo || f > hi) continue;
        if (cands.some((c) => Math.abs(c.f / f - 1) < 0.012)) continue;
        const x = explain(pk, f);
        if (!x.low) continue;
        cands.push(x);
      }
    }
    if (!cands.length) return null;
    const best = Math.max(...cands.map((c) => c.share));
    if (best < 0.5) return null;
    // 十分に説明できるもののうち、いちばん高い音が弦の高さ(低いほど何でも説明できてしまうため)
    const ok = cands.filter((c) => c.share + near(midiOf(c.f)) >= best * 0.86 && c.share > 0.45);
    ok.sort((a, b) => b.f - a.f);
    return ok[0] || null;
  }

  // 波の進み具合から細かい高さを出す。hop: 2つの時間のずれ(サンプル数)
  function heterodyne(o, f) {
    let c = 0;
    let s = 0;
    const w = (2 * Math.PI * f) / fs;
    // 回転を1つずつ掛けて進める(sin/cos を毎回計算しない)
    let cr = 1;
    let ci = 0;
    const dr = Math.cos(w);
    const di = -Math.sin(w);
    for (let i = 0; i < N; i++) {
      const v = y[o + i] * win[i];
      c += v * cr;
      s += v * ci;
      const t = cr * dr - ci * di;
      ci = cr * di + ci * dr;
      cr = t;
    }
    return [c, s];
  }
  function refine(f0, hop, noiseAmp) {
    const top = total - N;
    const est = [];
    for (let h = 1; h <= 4; h++) {
      let f = f0 * h * stretch(h);
      if (f > TOP_F - 60) break;
      const [ar, ai] = heterodyne(top - hop, f);
      const [br, bi] = heterodyne(top, f);
      const amp = (Math.min(Math.hypot(ar, ai), Math.hypot(br, bi)) * 4) / N;
      const snr = amp / (noiseAmp + 1e-9);
      if (snr < 5) continue;
      // 2つの時間の位相の差(時間の進みで回る分は引く)
      const adv = (2 * Math.PI * f * hop) / fs;
      let ph = Math.atan2(bi * ar - br * ai, br * ar + bi * ai) - adv;
      ph -= 2 * Math.PI * Math.round(ph / (2 * Math.PI));
      f += (ph * fs) / (2 * Math.PI * hop);
      est.push({ f: f / (h * stretch(h)), w: h * Math.min(snr, 200), h, amp });
    }
    if (!est.length) return null;
    // ほかの弦の余韻と混ざった倍音は外す(いちばん強いものを中心に、ずれているものを使わない)
    const top1 = est.reduce((a, b) => (b.w > a.w ? b : a));
    const good = est.filter((e) => Math.abs(1200 * Math.log2(e.f / top1.f)) < 9);
    let sw = 0;
    let sf = 0;
    for (const e of good) {
      const w = e.w * e.w;
      sw += w;
      sf += w * e.f;
    }
    return { f: sf / sw, amp: Math.max(...est.map((e) => e.amp)) };
  }

  // buf: マイクの新しい波形(bufferSizeFor の長さ)、t: ミリ秒
  // strings: [{ n, midi, done }](自動・弦を選ぶ のとき。done = 合わせ終わった弦)、target: 選んだ弦の midi、a4: 基準の高さ、hiss: 2kHz より上の音の大きさ(はじく音を見つける)
  // 戻り値: null(音なし) / { attack: true }(はじいた直後) / { mm, freq, age, slope, id }
  function push(buf, t, { strings = null, target = null, a4 = 440, hiss = 0 } = {}) {
    if (born == null || t < born) born = t;
    let e = 0;
    for (let i = 0; i < total; i++) {
      let v = 0;
      for (let d = 0; d < D; d++) v += buf[i * D + d];
      y[i] = v / D;
      if (i >= total - N) e += y[i] * y[i];
    }
    const rms = Math.sqrt(e / N);
    const P = spectrum();
    let sum = 0;
    for (let k = K0; k <= K1; k++) sum += P[k];
    const shift = 12 * Math.log2(a4 / 440);
    const ambSum = amb ? amb.sum : 0;

    // はじく音: 2kHz より上が急に大きくなった(余韻では高い音から先に消えるので、鳴っている最中でも分かる)
    if (hiss > 0) {
      const old = hf.length >= 5 ? median(hf.slice(0, 4)) : 1e9;
      if (hiss > old * 1.8 && hiss > hfFloor * 2.5) {
        if (t - clickL > 130) clickT = t;
        clickL = t;
      }
      hfFloor = hfFloor ? (hiss < hfFloor ? (hiss + hfFloor) / 2 : hfFloor * 1.004) : hiss;
      hf.push(hiss);
      if (hf.length > 6) hf.shift();
    }

    // まわりの雑音の高さ(山でないところの、ふつうの大きさ)
    const vals = [];
    for (let k = K0; k <= K1; k += 2) vals.push(P[k]);
    const med = median(vals);
    const noiseAmp = Math.sqrt(med);

    hist.push({ t, P, sum });
    while (hist.length > 2 && t - hist[0].t > REF_MS + 700) hist.shift();
    let ref = null;
    for (const q of hist) if (t - q.t >= REF_MS - 15) ref = q;

    // どれかの弦に近い高さなら少し有利に(倍音の取り違えを防ぐ。大きくずれた弦も測れるよう、ごくわずか)
    const near = (m) => {
      if (target != null) return Math.abs(m - shift - target) < 6.5 ? 0.12 : 0;
      if (!strings) return 0;
      // まだ合っていない弦のほうを、合わせ終わった弦より少し有利に
      let v = 0;
      for (const s of strings) if (Math.abs(m - shift - s.midi) < 0.8) v = Math.max(v, s.done ? 0.02 : 0.1);
      return v;
    };
    const lo = target != null ? Math.max(MIN_F, freqOf(target + shift - 6.5)) : MIN_F;
    const hi = target != null ? freqOf(target + shift + 6.5) : strings ? freqOf(Math.max(...strings.map((s) => s.midi)) + shift + 5) : MAX_F * 2;

    // 音の成り立ちから、比べる相手(before)とまわりの音を引いた残り
    const fresh = (before) => {
      const S = new Float32Array(P.length);
      for (let k = K0 - 1; k <= K1 + 1; k++) S[k] = Math.max(0, P[k] - (before ? before[k] * 1.1 : 0) - (amb ? amb.P[k] * 2.5 : 0));
      return S;
    };
    // 聞き始めの一瞬は、まわりの音を覚えるだけ(機械のうなりなど、ずっと鳴っている音を弦と思わないように)
    const loud = rms > 0.00012 && sum > ambSum * 3 && t - born > 350;

    // 少し前までの、周波数ごとのいちばん強かったとき(弦の音はうなりで強弱がつくため、1回分だけとは比べない)
    const envelope = () => {
      const S = new Float32Array(P.length);
      for (const q of hist) {
        if (t - q.t < REF_MS - 15) break;
        for (let k = K0 - 1; k <= K1 + 1; k++) if (q.P[k] > S[k]) S[k] = q.P[k];
      }
      return S;
    };
    const hit = t - clickT < 520 && clickT !== note?.click; // ついさっき、新しくはじく音(カチッという高い音)がした

    // はじいた瞬間: 前より増えた分が大きい
    if (ref && loud) {
      let up = 0;
      for (let k = K0; k <= K1; k++) up += Math.max(0, P[k] - ref.P[k] * 1.1);
      const share = up / (sum + 1e-20);
      const prev = hist.length > 3 ? hist[hist.length - 4] : ref;
      // 鳴っている最中は、はじく音がしたとき・全体がはっきり大きくなったときだけ(うなりで強くなっただけ、を除く)
      const jump = !note || !note.f ? sum > prev.sum * 1.12 : hit ? sum > prev.sum * 1.05 : sum > prev.sum * 1.2 && sum > ref.sum * 1.6;
      const again = note && hit && !note.hit && t - note.t0 < 340; // 余韻の強まりを弾いた音と取り違えた直後に、本当に弾いた
      if (again || (share > 0.3 && jump && sum > ref.sum * 0.75 && (!note || t - note.t0 > 260))) {
        // 直前がほとんど無音なら、もっと前の大きさとはくらべない
        const alone = sum > ref.sum * 5;
        note = {
          t0: t,
          hit,
          click: clickT,
          top: 0,
          grow: 0,
          peak: alone ? ref.P : envelope(),
          before: ref.P,
          votes: [],
          sure: [],
          f: 0,
          vals: [],
          miss: 0,
          id: (note?.id || 0) + 1,
          was: note?.f || note?.was || (t - gone.t < 3000 ? gone.f : 0),
        };
        cand = null;
        soft = null;
      } else if (note && note.f && t - note.t0 > 340) {
        // 太い弦が大きく鳴っているまま、細い弦を小さく弾いた: 全体の大きさはほとんど変わらないので、
        // 「前には無かった高さの山が、倍音のそろった形で現れたか」で見つける
        // 弦の音はうなりで強くなったり弱くなったりするので、くらべる相手は「少し前までの、いちばん強かったとき」
        const S = envelope();
        const rise = (x) => S.map((v, k) => (P[k] > v * x ? P[k] - v : 0));
        let c = choose(peaksOf(rise(hit ? 2 : 3), med * (hit ? 30 : 60)), near, lo, hi);
        const far = c && Math.abs(c.f / note.f - 1) > 0.045 && t - hist[0].t > 500;
        const mul = c ? c.f / note.f : 0;
        const over = mul > 1.9 && Math.abs(mul - Math.round(mul)) < 0.03 * Math.round(mul); // いまの弦の倍音と同じ高さ
        // はじく音がしないまま、いまの弦の倍音と同じ高さが強くなったのは、うなりのことが多い(よほどはっきり増えたときだけ)
        if (far && over && !hit) c = choose(peaksOf(rise(8), med * 60), near, lo, hi);
        if (far && c && c.n >= (over && !hit ? 3 : 2) && c.low >= (hit ? 1 : 2) && c.share > 0.6) {
          soft = soft && Math.abs(soft.f / c.f - 1) < 0.02 ? { ...soft, f: c.f, n: soft.n + 1 } : { f: c.f, n: 1, before: S, t };
          if (soft.n >= (hit ? 2 : 3) && !(over && regrown(P, ref.P, note.f, Math.round(mul), med) > (near(midiOf(c.f)) > 0 ? 1.15 : 0.6))) {
            note = { t0: soft.t - 90, before: soft.before, peak: soft.before, hit, click: clickT, top: 1, grow: 0, sure: [], votes: [c.f, c.f, c.f], f: c.f, vals: [], miss: 0, id: note.id + 1, was: note.f };
            soft = null;
          }
        } else soft = null;
      }
    }

    if (note) {
      const age = t - note.t0;
      if (age < 340) {
        // 増えた分だけを見て高さを決める(数回の多数決)
        // まず「少し前までのいちばん強いとき」を越えた分で。足りなければ(同じ弦を前より弱く弾き直した など)直前との差で
        const c1 = choose(peaksOf(fresh(note.peak), med * 14), near, lo, hi);
        const c = c1 && c1.n >= 2 ? c1 : choose(peaksOf(fresh(note.before), med * 14), near, lo, hi);
        if (c) {
          note.votes.push(c.f);
          if (c === c1) {
            note.votes.push(c.f);
            note.top++;
            note.sure.push(c.f);
          }
        }
        if (note.votes.length >= 2) {
          let best = null;
          for (const f of note.votes) {
            const same = note.votes.filter((g) => Math.abs(g / f - 1) < 0.025);
            if (!best || same.length > best.length || (same.length === best.length && f === note.votes[note.votes.length - 1])) best = same;
          }
          let f = best[best.length - 1];
          // はっきり出ていた高さの、ちょうど何倍かに移った = 高い倍音だけが残って見えている。元の高さのまま
          const root = note.sure.filter((g) => f / g > 1.9 && Math.abs(f / g - Math.round(f / g)) < 0.03 * Math.round(f / g));
          if (root.length >= 2) f = root[root.length - 1];
          // どの弦からも遠い高さで、さっきの弦の音としても説明がつく = 同じ弦を弾き直しただけ
          if (note.was && near(midiOf(f)) <= 0 && Math.abs(f / note.was - 1) > 0.045 && explain(peaksOf(fresh(note.before), med * 14), note.was).share > 0.5) f = note.was;
          // さっきの弦の倍音と同じ高さが出てきたとき: 同じ弦を弾き直したのか、別の弦を弾いたのか
          const mul = note.was ? f / note.was : 0;
          const over = mul > 1.9 && Math.abs(mul - Math.round(mul)) < 0.03 * Math.round(mul);
          if (note.was && !note.hit && !note.top) f = note.was; // はじく音なし = 余韻が強まっただけ
          else if (over) {
            if (age < 240) note.grow = Math.max(note.grow, regrown(P, note.before, note.was, Math.round(mul), med));
            // どの弦の高さでもない音なら、まず間違いなく弾き直し
            if (note.grow > (near(midiOf(f)) <= 0 ? 0.6 : note.hit ? 1.15 : 0.95)) f = note.was;
          }
          if (!note.f || Math.abs(note.f / f - 1) > 0.025) {
            note.f = f;
            note.vals = [];
          }
        }
        if (age < 105 || !note.f) {
          // 高さが決まらなかった: さっきの弦がまだ鳴っているなら、その弦のまま
          if (age > 300 && !note.f) {
            const p2 = peaksOf(fresh(null), med * 14);
            if (note.was && explain(p2, note.was).share > 0.5) note.f = note.was;
            else note = null;
          }
          return { attack: true, rms };
        }
      } else if (!note.f) {
        note = null;
      }
    }

    if (note && note.f) {
      const age = t - note.t0;
      // 細かく測る。鳴り始めは短い時間で素早く、落ち着いたら長い時間で細かく
      const hop = age < 300 ? 1024 : age < 480 ? 2048 : Math.min(4096, total - N);
      let r = refine(note.f, 1024, noiseAmp);
      if (r && hop > 1024) r = refine(r.f, hop, noiseAmp) || r;
      const cents = r ? 1200 * Math.log2(r.f / note.f) : 99;
      if (!r || Math.abs(cents) > 90 || !loud) {
        if (++note.miss > 5) {
          gone = { t, f: note.f };
          note = null;
        }
      } else {
        note.miss = 0;
        // ペグを大きく回して動いたときも、なめらかなうちは追いかける
        note.f = r.f;
        const mm = midiOf(r.f) - shift;
        // 小さいまま、いつまでも弱くならない音は、弦ではなく機械のうなり(まわりの音として覚える)
        if (age > 400) {
          if (!note.a0) note.a0 = note.aMin = r.amp;
          note.aMin = Math.min(note.aMin, r.amp);
        }
        // (はじいた瞬間を聞いていない音は、大きくても疑う。弦なら1秒あまりで必ず弱まる)
        if (strings && ((age > 2600 && rms < 0.003 && r.amp > note.a0 * 0.85) || (note.found && age > 1800 && note.aMin > note.a0 * 0.85))) {
          note = null;
          amb = { P: P.slice(), sum };
          return null;
        }
        note.vals.push({ t, m: mm });
        while (note.vals.length > 9) note.vals.shift();
        // はじいていないのに別の音が続くとき(前の弦を止めて余韻に移った など)は、そちらへ
        const c = choose(peaksOf(fresh(null), med * 14), near, lo, hi);
        const rel = c ? note.f / c.f : 1;
        const over = Math.abs(rel - Math.round(rel)) < 0.03 * Math.round(rel) && Math.round(rel) >= 1; // いまの音は c の倍音 = 余韻と混ざっているだけ
        const strong = c ? explain(peaksOf(fresh(null), med * 14), note.f).share : 1;
        if (c && age > 340 && strong < 0.13 && !(over && Math.round(rel) === 1)) {
          note.other = note.other && Math.abs(note.other.f / c.f - 1) < 0.02 ? { f: c.f, n: note.other.n + 1 } : { f: c.f, n: 1 };
          if (note.other.n >= 6) {
            note = { ...note, f: c.f, vals: [], other: null, id: note.id + 1, was: note.f };
            return { attack: true, rms };
          }
        } else note.other = null;
        const recent = note.vals.slice(-5).map((v) => v.m);
        const m = median(recent);
        // 今の動き(セント/秒)
        let slope = 0;
        const vs = note.vals;
        if (vs.length >= 4) {
          const tm = vs.reduce((a, v) => a + v.t, 0) / vs.length;
          const mmn = vs.reduce((a, v) => a + v.m, 0) / vs.length;
          let sxy = 0;
          let sxx = 0;
          for (const v of vs) {
            sxy += (v.t - tm) * (v.m - mmn);
            sxx += (v.t - tm) ** 2;
          }
          slope = sxx ? (sxy / sxx) * 1000 * 100 : 0;
        }
        return { mm: m, freq: r.f, age, slope, id: note.id, n: vs.length, rms, doubt: !!strings && target == null && lowerRings(P, r.f, med, strings, shift) };
      }
      if (note) return { attack: true, rms };
    }

    // 鳴っている音が無い: はじいた瞬間を逃した音(開いたときにもう鳴っていた など)は、続いていたら採用
    const quiet = () => {
      // 聞き始めにもう弦が鳴っていた: その音をまわりの音として覚えると、弾き続けるあいだずっと聞こえなくなる。
      // 山と山のあいだの大きさだけを覚える(小さな音は機械のうなりかもしれないので、これまで通り覚える)
      if (t - born <= 350 && rms > 0.003) {
        const c = choose(peaksOf(P, med * 40), near, lo, hi);
        const hum = c && [50, 60, 100, 120].some((q) => Math.abs(c.f - q) < 0.7); // 電気のうなり(弦の高さではない)
        if (c && !hum && c.n >= 2 && c.share > 0.6) {
          const flat = med * 1.5;
          const Q = amb ? amb.P : new Float32Array(P.length).fill(flat);
          let q = 0;
          for (let k = K0 - 1; k <= K1 + 1; k++) {
            Q[k] = Math.min(Q[k], flat);
            if (k >= K0 && k <= K1) q += Q[k];
          }
          amb = { P: Q, sum: q };
          return;
        }
      }
      if (!amb) amb = { P: P.slice(), sum };
      else {
        const a = sum < amb.sum ? 0.3 : 0.06;
        amb.sum = 0;
        for (let k = K0 - 1; k <= K1 + 1; k++) {
          amb.P[k] += (P[k] - amb.P[k]) * a;
          if (k >= K0 && k <= K1) amb.sum += amb.P[k];
        }
      }
    };
    if (amb && loud) {
      const pk = peaksOf(fresh(null), med * 40);
      const c = pk.length ? choose(pk, near, lo, hi) : null;
      // 弾いた弦が消えたあと、前の弦の余韻に表示が移らないように、少しのあいだは同じ高さの音だけを拾う
      const stale = c && t - gone.t < 2500 && Math.abs(c.f / gone.f - 1) > 0.045;
      if (c && c.n >= 2 && !stale) {
        cand = cand && Math.abs(cand.f / c.f - 1) < 0.02 ? { f: c.f, n: cand.n + 1, id: cand.id } : { f: c.f, n: 1 };
        if (cand.n >= 5) {
          note = { t0: t - 340, before: null, votes: [], f: c.f, vals: [], miss: 0, id: t, was: 0, found: true };
          cand = null;
        }
        return null;
      }
    }
    cand = null;
    quiet();
    return null;
  }

  return { push, reset, total: total * D };
}

// どの弦を合わせているのかを決める。
// done: 合わせ終わった弦の番号の集まり。合わせ終わった弦は高さが分かっているので、
// そこから外れた音は「まだの弦がずれている」と考える
export function pickString(strings, mm, { done = new Set(), cur = null } = {}) {
  // 同じ弦を巻いている途中(前の高さとつながっている)なら、その弦のまま
  if (cur) {
    const s = strings.find((x) => x.n === cur.n);
    if (s && Math.abs(mm - cur.mm) < 0.9 && Math.abs(mm - s.midi) < 5 && !(done.has(s.n) && Math.abs(mm - s.midi) > 0.5)) return s;
  }
  let best = null;
  for (const s of strings) {
    const d = Math.abs(mm - s.midi);
    const cost = d + (done.has(s.n) && d > 0.5 ? 2.2 : 0);
    if (!best || cost < best.cost) best = { s, cost };
  }
  return best.s;
}

export const IN_TUNE = 3; // ±3セント以内なら合っている
const IN_TUNE_OUT = 4.5; // いったん「合った」になったら、ここまでは合ったまま(境目でちかちかしない)
const DONE_MS = 300; // 合った状態がこれだけたまったら、その弦はできあがり
const SETTLE_MS = 230; // はじいた直後は高めに出るので、これより前は合否を見ない

// 合っているかを見る。raw: ずれ(セント)、slope: 今の動き(セント/秒)、age: はじいてからの時間、dt: 前回からの時間
export function createJudge() {
  let str = null;
  let acc = 0;
  let ok = false;
  return {
    reset() {
      str = null;
      acc = 0;
      ok = false;
    },
    step(n, raw, { slope = 0, age = 1e9, dt = 30, doubt = false } = {}) {
      if (str !== n) {
        str = n;
        acc = 0;
        ok = false;
      }
      const d = Math.abs(raw);
      // ペグを回して通り過ぎる途中の「一瞬ぴったり」は数えない
      const going = Math.abs(raw + slope * 0.25) > 6;
      ok = d <= (ok ? IN_TUNE_OUT : IN_TUNE) && !going && age >= SETTLE_MS;
      if (ok) {
        if (d <= IN_TUNE && !doubt) acc += dt;
      } else acc = d <= 8 ? acc * 0.6 : 0;
      return { ok, done: acc >= DONE_MS };
    },
  };
}
