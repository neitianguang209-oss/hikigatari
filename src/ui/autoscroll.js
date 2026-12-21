// BPMに合わせた自動スクロール。
// 譜面の各行に「何拍ぶんか」を割り当てて時間軸を作り、今弾いている行が画面の真ん中に来るよう滑らかに動かす
// (行の真ん中の高さを目印にする。行の頭で、その行の真ん中がちょうど画面の真ん中)。
// 行をタップすると、その行が真ん中へ寄ってきて、そこから流れ始める(流している間はその行へ移る)。
// 途中で指やホイールで動かすと一時停止し、手を離したところから続きを刻む。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { audioCtx, click as clickSound, holdPlayback, releasePlayback } from '../lib/sound.js';

// 小節線の無い行の長さ(小節数)の見積もり。
// ChordWiki の小節線つき譜面(10曲・319行)で、コード数と歌詞の音数から実際の小節数を当てはめた式。
// 速い曲ほど1小節に入る音が少ない(1秒あたりに歌える音の数はだいたい同じ)ので、歌詞の音数にテンポをかける。
// 曲ごとに1曲ずつ外して確かめた誤差は平均0.67小節・偏り0(2026-10 に小節の数え方を直して当てはめ直し。
// 前の式は「何十|」のようなはみ出しを1小節と数えた正解で作っていたので、1行あたり0.4小節長めに出ていた)
export function estimateBars(line, bpm = 100) {
  if (line.type === 'chords') return Math.min(8, Math.max(1, Math.round(0.4 * line.chordCount + 1)));
  const est = 0.3125 * (line.chordCount || 0) + 0.0443 * (line.mora || 0) * (Math.max(50, Math.min(200, bpm || 100)) / 100) + 0.6056;
  return Math.min(8, Math.max(1, Math.round(est)));
}

// barsPerLine: 0 = 自動で見積もる / 1〜4 = その小節数に固定。bpm: 見積もりに使うテンポ
export function lineBeats(line, barsPerLine, bpb, bpm = 100) {
  if (line.type !== 'lyric' && line.type !== 'chords') return 0;
  if (line.bars) return line.bars * bpb;
  if (!barsPerLine) return estimateBars(line, bpm) * bpb;
  if (line.type === 'chords') return Math.min(8, Math.max(1, line.chordCount)) * bpb;
  return barsPerLine * bpb;
}

// 譜面全体の拍数(BPM が分からない曲で、曲の長さからテンポを見積もるのに使う)
export function timelineBeats(lines, barsPerLine, bpb, bpm = 100) {
  let t = 0;
  for (const l of lines) t += lineBeats(l, barsPerLine, bpb, bpm);
  return t;
}

// 行ごとの頭の拍(starts)と長さ(durs)。timed: 長さのある行(歌詞・コードの行)の番号
export function timelineOf(lines, barsPerLine, bpb, bpm = 100) {
  const starts = [];
  const durs = [];
  let t = 0;
  for (const l of lines) {
    const d = lineBeats(l, barsPerLine, bpb, bpm);
    starts.push(t);
    durs.push(d);
    t += d;
  }
  const timed = [];
  durs.forEach((d, i) => d > 0 && timed.push(i));
  return { starts, durs, total: t, timed };
}

// 譜面全体を曲の実際の長さに合わせるための倍率(時間の伸び縮み)。合わせないときは 1
export function songFit(totalBeats, bpm, durationMs) {
  if (!durationMs || !bpm || !totalBeats) return null;
  const est = (totalBeats * 60) / bpm;
  const ratio = durationMs / 1000 / est;
  // 譜面に抜けている部分がある等で大きくずれるときは、無理に合わせない
  if (ratio < 0.6 || ratio > 1.7) return { ratio, usable: false };
  return { ratio, usable: true };
}

// ---------------------------------------------------------------- 自分の録音に合わせる
// anchors: [{ line, t }] = 「この行はこの時刻に始まる」の目印(歌を聴きながら行をタップして作る)。
// 目印と目印のあいだは拍どおりに割り振り、前後ははみ出しぶんを近くの速さで伸ばす。目印が無ければ BPM どおり
function points(anchors, starts) {
  const p = (anchors || [])
    .filter((a) => starts[a.line] != null && isFinite(a.t))
    .map((a) => [a.t, starts[a.line]])
    .sort((x, y) => x[0] - y[0]);
  // 時刻の順に並べたとき、拍が戻ってしまう目印(くり返しの歌詞が別の回に結びついたものなど)は使わない。
  // 戻りがあると、そのあいだの行の時刻が計算できず、曲の頭から流れてしまっていた
  const out = [];
  for (const q of p) if (!out.length || q[1] > out[out.length - 1][1]) out.push(q);
  return out;
}
export function beatAtTime(t, anchors, starts, bps) {
  const p = points(anchors, starts);
  if (!p.length) return t * bps;
  const rate = (k) => Math.max(0.05, (p[k + 1][1] - p[k][1]) / Math.max(0.05, p[k + 1][0] - p[k][0]));
  if (t <= p[0][0]) return p[0][1] + (t - p[0][0]) * (p.length > 1 ? rate(0) : bps);
  for (let k = 0; k < p.length - 1; k++) if (t <= p[k + 1][0]) return p[k][1] + (t - p[k][0]) * rate(k);
  const L = p.length - 1;
  return p[L][1] + (t - p[L][0]) * (L > 0 ? rate(L - 1) : bps);
}
export function timeAtBeat(b, anchors, starts, bps) {
  const p = points(anchors, starts);
  if (!p.length) return b / bps;
  const rate = (k) => Math.max(0.05, (p[k + 1][1] - p[k][1]) / Math.max(0.05, p[k + 1][0] - p[k][0]));
  if (b <= p[0][1]) return p[0][0] + (b - p[0][1]) / (p.length > 1 ? rate(0) : bps);
  for (let k = 0; k < p.length - 1; k++) if (b <= p[k + 1][1]) return p[k][0] + (b - p[k][1]) / rate(k);
  const L = p.length - 1;
  return p[L][0] + (b - p[L][1]) / (L > 0 ? rate(L - 1) : bps);
}

// 今弾いている行を置く高さ(画面の上から何割か)
const READ_AT = 0.5;

export function unlockAudio() {
  audioCtx();
}

// なめらかに動かす(ブラウザの smooth に頼らず、はじめと終わりをゆっくりに)。指で動かしたら止める
const easeSine = (k) => -(Math.cos(Math.PI * k) - 1) / 2;
let glideRaf = 0;
let glideStop = null;
let glideTarget = null; // 動いている途中なら、行き先の位置
export function stopGlide() {
  glideStop?.();
}
// 今の位置(動いている途中なら行き先)。続けてタップしたとき、前の行き先から次へ進むため
export function glideHeading(el) {
  return glideTarget ?? el?.scrollTop ?? 0;
}
export function glideTo(el, top, ms = null) {
  if (!el) return;
  glideStop?.();
  const from = el.scrollTop;
  const to = Math.max(0, Math.min(el.scrollHeight - el.clientHeight, top));
  const dist = Math.abs(to - from);
  if (dist < 2) return;
  const dur = ms ?? Math.min(1100, 450 + dist * 0.7); // 画面の6割(約350px)で0.7秒ほど
  const t0 = performance.now();
  glideTarget = to;
  const stop = () => {
    cancelAnimationFrame(glideRaf);
    glideTarget = null;
    el.removeEventListener('touchmove', stop);
    el.removeEventListener('wheel', stop);
    if (glideStop === stop) glideStop = null;
  };
  el.addEventListener('touchmove', stop, { passive: true }); // 指で動かしたら止める(タップだけなら続ける)
  el.addEventListener('wheel', stop, { passive: true });
  glideStop = stop;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    el.scrollTop = from + (to - from) * easeSine(k);
    if (k < 1) glideRaf = requestAnimationFrame(step);
    else stop();
  };
  glideRaf = requestAnimationFrame(step);
}

// clock: 自分の録音・原曲の動画に合わせるときの時計 { time, seekTime, play, pause, ended, duration, anchors, bps }(使わないときは null)
// clickVolume: クリック音の大きさ(0.6 / 1 / 1.5)
// speed: 自分で決める速さの微調整(1 = そのまま。クリック音も同じだけ速く・遅くなるので、ずれない)
export function useAutoScroll({ scrollRef, lines, bpm, barsPerLine, beatsPerBar, countIn, click, durationMs, fitSong, clock = null, clickVolume = 1, speed = 1, estBpm = null }) {
  const [playing, setPlaying] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const [progress, setProgress] = useState(0);
  const [loop, setLoopState] = useState(null); // 区間リピート { from, to }(行の番号)
  // 曲を流しながら、指で譜面を別の場所へ動かした(曲はそのまま。譜面は追いかけない。行を押すか「いまの場所へ」で戻る)
  const [detached, setDetachedState] = useState(false);
  const s = useRef({ beat: 0, raf: 0, last: 0, holding: false, idle: 0, expect: null, tops: [], heights: [], countEnd: null, startBeat: 0, lastInt: null, cur: -1, lastProg: 0, clickPhase: 0, loop: null, sched: 0 }).current;
  const live = useRef({});

  const tl = useMemo(() => timelineOf(lines, barsPerLine, beatsPerBar, estBpm || bpm), [lines, barsPerLine, beatsPerBar, estBpm || bpm]);
  s.tl = tl; // requestAnimationFrame のループからも常に最新の時間軸を見る

  // 曲の長さに合わせる: 譜面の拍を進める速さだけを変える(クリック音は本来のBPMのまま)
  const fit = useMemo(() => songFit(tl.total, bpm, durationMs), [tl.total, bpm, durationMs]);
  const scrollRate = fitSong && fit && fit.usable ? 1 / fit.ratio : 1;
  live.current = { bpm, click, countIn, beatsPerBar, scrollRate, clock, clickVolume, speed };
  const clockBeat = () => {
    const c = live.current.clock;
    return beatAtTime(c.time(), c.anchors, s.tl.starts, c.bps);
  };
  const clockSeek = (b) => {
    const c = live.current.clock;
    const d = c.duration() || Infinity;
    c.seekTime(Math.max(0, Math.min(d - 0.05, timeAtBeat(b, c.anchors, s.tl.starts, c.bps))));
  };

  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const base = el.getBoundingClientRect().top - el.scrollTop;
    s.tops = [];
    s.heights = [];
    el.querySelectorAll('[data-i]').forEach((n) => {
      const r = n.getBoundingClientRect();
      s.tops[+n.dataset.i] = r.top - base;
      s.heights[+n.dataset.i] = r.height;
    });
    // 行の下の「読み方・和訳・メモ」(data-ip)は、その行の高さに含める
    el.querySelectorAll('[data-ip]').forEach((n) => {
      const i = +n.dataset.ip;
      const r = n.getBoundingClientRect();
      if (s.tops[i] != null) s.heights[i] = Math.max(s.heights[i], r.bottom - base - s.tops[i]);
    });
  }, []);

  // 読む位置 = 画面の真ん中
  const anchor = () => (scrollRef.current ? scrollRef.current.clientHeight * READ_AT : 300);
  // 1行目・2行目など、画面の真ん中より上にある行から流し始めたとき: 真ん中まで待たずにすぐ動き出し、
  // その行のいまの高さから、少しずつ真ん中へ寄せていく(以前は真ん中に来るまで画面が止まったままに見えた)
  const anchorAt = (b) => {
    const base = anchor();
    const rp = s.ramp;
    if (!rp) return base;
    const d = posAtBeat(b) - rp.p0;
    if (d >= rp.R) {
      s.ramp = null;
      return base;
    }
    return rp.y + (base - rp.y) * easeSine(Math.max(0, d) / rp.R);
  };
  // 拍 b から流し始める(移る)ときに呼ぶ。その場所が真ん中に置けない(上すぎる)ときだけ、寄せ方を決める
  const setRamp = (b) => {
    const base = anchor();
    const p0 = posAtBeat(b);
    if (p0 >= base) {
      s.ramp = null;
      return;
    }
    const y = Math.max(0, p0);
    // 寄せる長さは、ずれの 2.2 倍ぶん読み進めるあいだ(そのあいだも画面は止まらず、いつもの3割以上の速さで動く)
    s.ramp = { y, p0, R: Math.max(40, 2.2 * (base - y)) };
  };
  // 行の目印の高さ = 行の真ん中
  const midOf = (i) => (s.tops[i] ?? 0) + (s.heights[i] || 0) / 2;

  const timedIndexAt = (b) => {
    const { timed, starts, durs } = s.tl;
    if (!timed.length) return -1;
    let lo = 0;
    let hi = timed.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[timed[mid]] <= b) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // 拍 → 譜面の中の高さ(行の頭でその行の真ん中、行の終わりで次の行の真ん中)
  const posAtBeat = (b) => {
    const { timed, starts, durs } = s.tl;
    const k = timedIndexAt(b);
    if (k < 0) return 0;
    const i = timed[k];
    const at = midOf(i);
    const next = k + 1 < timed.length ? midOf(timed[k + 1]) : at + (s.heights[i] || 40);
    const f = Math.min(1, Math.max(0, (b - starts[i]) / durs[i]));
    return at + f * (next - at);
  };

  const beatAtPos = (y) => {
    const { timed, starts, durs, total } = s.tl;
    for (let k = 0; k < timed.length; k++) {
      const i = timed[k];
      const at = midOf(i);
      const next = k + 1 < timed.length ? midOf(timed[k + 1]) : at + (s.heights[i] || 40);
      if (y < next) return y <= at ? starts[i] : starts[i] + ((y - at) / Math.max(1, next - at)) * durs[i];
    }
    return total;
  };

  // その拍を含む行の頭の拍(行の後ろ3割より先まで読み進めていたら、次の行の頭)
  const lineStartAt = (b) => {
    const { timed, starts, durs } = s.tl;
    const k = timedIndexAt(b);
    if (k < 0) return 0;
    const i = timed[k];
    if (b - starts[i] > durs[i] * 0.7 && k + 1 < timed.length) return starts[timed[k + 1]];
    return starts[i];
  };

  // 今の読み位置(画面の真ん中)にある拍。いちばん上にいるときは曲の頭
  const beatFromScroll = () => {
    const el = scrollRef.current;
    if (!el || el.scrollTop < 4) return 0;
    return beatAtPos(el.scrollTop + anchor());
  };

  const setScroll = (y) => {
    const el = scrollRef.current;
    if (!el) return;
    // 行へ飛んだ直後は、元の位置から新しい位置へなめらかに寄せていく
    if (s.glide) {
      const k = Math.min(1, (performance.now() - s.glide.t0) / s.glide.ms);
      y = s.glide.from + (y - s.glide.from) * easeSine(k);
      if (k >= 1) s.glide = null;
    }
    const max = el.scrollHeight - el.clientHeight;
    const v = Math.max(0, Math.min(max, y));
    s.expect = v;
    el.scrollTop = v;
  };

  const highlight = (b) => {
    const k = timedIndexAt(b);
    const i = k >= 0 ? s.tl.timed[k] : -1;
    if (i === s.cur) return;
    const el = scrollRef.current;
    if (!el) return;
    el.querySelector('.is-current')?.classList.remove('is-current');
    if (i >= 0 && s.playingFlag) el.querySelector(`[data-i="${i}"]`)?.classList.add('is-current');
    s.cur = i;
  };

  const clearHighlight = () => {
    scrollRef.current?.querySelector('.is-current')?.classList.remove('is-current');
    s.cur = -1;
  };

  // 指で動かしたあとの「止まったところから続ける」の待ちを取り消す。
  // スクロールして(慣性で流れている途中も)すぐ行を押すと、0.45秒後にこの待ちが動いて、押した行ではなく
  // スクロールしていた場所へ戻され、押しても流れないように見えることがあった
  const dropHold = () => {
    clearTimeout(s.idle);
    s.holding = false;
  };
  const setDetached = (v) => {
    if (s.detached === v) return;
    s.detached = v;
    setDetachedState(v);
  };
  // 譜面を、いま流れている場所へなめらかに戻す
  const follow = () => {
    if (!s.detached) return;
    s.followAt = performance.now();
    setDetached(false);
    s.glide = { from: scrollRef.current?.scrollTop ?? 0, t0: performance.now(), ms: 600 };
  };

  // 画面を閉じている・ほかのアプリに移っているあいだは画面の書きかえ(frame)が止まるので、
  // 区間リピートの折り返しと曲の終わりは、こちらでも見張る(閉じても区間どおりに流れつづける)
  const bgTick = () => {
    const c = live.current.clock;
    if (!s.playingFlag || !c) return;
    if (s.loop) {
      const a = s.tl.starts[s.loop.from];
      const b = s.tl.starts[s.loop.to] + s.tl.durs[s.loop.to];
      if (b > a && clockBeat() >= b) clockSeek(a);
    }
    if (c.ended()) stop();
  };
  const runBg = () => {
    clearInterval(s.tick);
    s.tick = setInterval(bgTick, 200);
  };

  const frame = (ts) => {
    if (!s.playingFlag) return;
    // 自分の録音に合わせるとき: 録音の再生位置から今の拍を出す(クリックもカウントもしない)
    if (live.current.clock) {
      const c = live.current.clock;
      let eff = clockBeat();
      if (s.loop) {
        const a = s.tl.starts[s.loop.from];
        const b = s.tl.starts[s.loop.to] + s.tl.durs[s.loop.to];
        if (eff >= b && b > a) {
          clockSeek(a);
          eff = a;
        }
      }
      // 「合わせる」が終わったら、手で動かしていた譜面を、いまの位置へなめらかに戻す
      if (s.free && !c.sync) {
        s.free = false;
        setDetached(false);
        s.glide = { from: scrollRef.current?.scrollTop ?? 0, t0: performance.now(), ms: 600 };
      }
      if (!s.holding && !s.free && !s.detached) setScroll(posAtBeat(eff) - anchorAt(eff));
      highlight(eff);
      if (ts - s.lastProg > 250) {
        s.lastProg = ts;
        const d = c.duration();
        setProgress(d ? Math.min(1, c.time() / d) : 0);
      }
      if (c.ended()) {
        stop();
        return;
      }
      s.raf = requestAnimationFrame(frame);
      return;
    }
    // 拍は音の時計から計算する(クリック・拍の点・コードの切り替わり・スクロールが全部同じ時計)
    const { beatsPerBar: bpb } = live.current;
    reanchor();
    wrapLoop();
    // 画面は「音が実際に耳に届く時刻」に合わせる(スピーカー・イヤホンまでの遅れぶん、目印を遅らせる)
    const ac = audioCtx();
    const lat = s.holding ? 0 : Math.min(0.5, ac.outputLatency || ac.baseLatency || 0);
    const b = beatNow() - lat * s.bps;
    s.beat = b;
    let eff = b;
    if (s.countEnd != null) {
      if (b < s.countEnd) {
        eff = s.startBeat;
        const n = Math.max(1, Math.min(bpb, Math.ceil(s.countEnd - b - 1e-6)));
        if (n !== s.lastCount) {
          s.lastCount = n;
          setCountdown(n);
        }
      } else {
        s.countEnd = null;
        s.lastCount = 0;
        setCountdown(0);
      }
    }
    if (!s.holding) setScroll(posAtBeat(eff) - anchorAt(eff));
    highlight(eff);
    if (ts - s.lastProg > 250) {
      s.lastProg = ts;
      setProgress(s.tl.total ? Math.min(1, eff / s.tl.total) : 0);
    }
    if (eff >= s.tl.total && s.tl.total > 0) {
      stop();
      return;
    }
    s.raf = requestAnimationFrame(frame);
  };

  // ---- 拍の時計
  // 拍 = anchorBeat + (音の時刻 - anchorTime) × 1秒あたりの拍数。基準は音の時計(audioCtx().currentTime)なので、
  // 画面の書きかえが遅れても、クリックの鳴る瞬間とコードの切り替わりはずれない
  const nowT = () => audioCtx().currentTime;
  // その拍での速さ: カウント中とクリック音オンのときは BPM どおり、それ以外は曲の長さに合わせた速さ。そこに自分の微調整をかける
  const wantBps = (at) => {
    const { bpm: B, click: C, scrollRate, speed: S } = live.current;
    const counting = s.countEnd != null && at < s.countEnd;
    return (B / 60) * (counting || C ? 1 : scrollRate) * (S || 1);
  };
  const beatNow = () => (s.holding ? s.frozenBeat : s.anchorBeat + (nowT() - s.anchorTime) * s.bps);
  const setBeat = (b, lead = 0) => {
    s.anchorBeat = b;
    s.anchorTime = nowT() + lead;
    s.bps = wantBps(b);
  };
  // 速さが変わったら(BPM・クリックのオンオフ・カウントの終わり)、今の拍を起点に付け直す
  const reanchor = () => {
    if (s.holding) return;
    const b = beatNow();
    const bps = wantBps(b);
    if (Math.abs(bps - s.bps) > 1e-9) {
      s.anchorBeat = b;
      s.anchorTime = nowT();
      s.bps = bps;
    }
  };
  // 区間リピート: 最後の行を弾き終えたら最初の行へ(ずらすのは小節の整数倍なので、強拍の位置も崩れない)
  const wrapLoop = () => {
    if (!s.loop || s.holding) return;
    const a = s.tl.starts[s.loop.from];
    const e = s.tl.starts[s.loop.to] + s.tl.durs[s.loop.to];
    if (e <= a) return;
    const b = beatNow();
    if ((s.countEnd != null && b < s.countEnd) || b < e) return;
    const shift = (e - a) * Math.floor((b - a) / (e - a));
    s.anchorBeat -= shift;
    s.sched -= shift;
  };
  // クリックの予約係: 画面の書きかえとは別に 25ミリ秒ごとに動き、0.15秒先までの拍を、音の時計の正確な時刻に予約する
  const tickClicks = () => {
    if (!s.playingFlag || live.current.clock) return;
    reanchor();
    wrapLoop();
    if (s.holding) return;
    const { click: C, beatsPerBar: bpb, clickVolume } = live.current;
    const now = nowT();
    for (let guard = 0; guard < 16; guard++) {
      const next = s.sched + 1;
      const t = s.anchorTime + (next - s.anchorBeat) / s.bps;
      if (t > now + 0.15) break;
      s.sched = next;
      if (t < now - 0.03) continue; // 間に合わなかった拍(アプリが裏にいた等)は鳴らさない
      const counting = s.countEnd != null && next < s.countEnd;
      if (C || counting) clickSound(((next % bpb) + bpb) % bpb === 0, t, clickVolume);
    }
  };

  const start = (fromBeat) => {
    if (!s.tl.timed.length) return;
    dropHold();
    if (live.current.clock) {
      // 録音: 止めたところから続ける(行を指定されたらその行の時刻から)
      measure();
      stopGlide();
      s.glide = { from: scrollRef.current?.scrollTop ?? 0, t0: performance.now(), ms: 500 };
      if (fromBeat != null) clockSeek(fromBeat);
      else if (s.loop) {
        const a = s.tl.starts[s.loop.from];
        const e = s.tl.starts[s.loop.to] + s.tl.durs[s.loop.to];
        const b = clockBeat();
        if (b < a || b >= e) clockSeek(a);
      }
      if (live.current.clock.ended()) live.current.clock.seekTime(0);
      setRamp(fromBeat ?? clockBeat());
      live.current.clock.play();
      s.holding = false;
      setDetached(false);
      s.playingFlag = true;
      setPlaying(true);
      runBg();
      cancelAnimationFrame(s.raf);
      s.raf = requestAnimationFrame(frame);
      return;
    }
    unlockAudio();
    measure();
    // いま読んでいる行の頭(= 小節の頭)から始める。拍の途中から始めると、クリックとコードの切り替わりがずれるため
    // (なめらかに動いている途中なら、行き先の位置で決める)
    const heading = glideTarget;
    stopGlide();
    let b = fromBeat != null ? fromBeat : lineStartAt(heading != null ? (heading < 4 ? 0 : beatAtPos(heading + anchor())) : beatFromScroll());
    // 始めるときも、今の位置からなめらかに寄せる
    s.glide = { from: scrollRef.current?.scrollTop ?? 0, t0: performance.now(), ms: 500 };
    // 区間リピート中は、区間の外から始めたら区間の頭から
    if (s.loop) {
      const a = s.tl.starts[s.loop.from];
      const e = s.tl.starts[s.loop.to] + s.tl.durs[s.loop.to];
      if (b < a || b >= e) b = a;
    }
    s.startBeat = b >= s.tl.total ? 0 : b;
    setRamp(s.startBeat);
    const { countIn: ci, beatsPerBar: bpb } = live.current;
    s.countEnd = ci ? s.startBeat : null;
    s.holding = false;
    s.beat = ci ? s.startBeat - bpb : s.startBeat;
    // 60ミリ秒あとを最初の拍(カウントの1拍目)にして、そこから音の時計で刻む
    setBeat(s.beat, 0.06);
    s.sched = s.beat - 1;
    s.playingFlag = true;
    setPlaying(true);
    clearInterval(s.tick);
    s.tick = setInterval(tickClicks, 25);
    tickClicks();
    cancelAnimationFrame(s.raf);
    s.raf = requestAnimationFrame(frame);
  };

  const stop = () => {
    dropHold();
    live.current.clock?.pause();
    s.ramp = null;
    s.playingFlag = false;
    s.free = false;
    setDetached(false);
    clearInterval(s.tick);
    cancelAnimationFrame(s.raf);
    s.countEnd = null;
    setCountdown(0);
    setPlaying(false);
    clearHighlight();
  };

  // 区間リピートを決める/やめる(行の番号。範囲外や逆順も受け付ける)
  const setLoop = (from, to, opt = {}) => {
    if (from == null) {
      s.loop = null;
      setLoopState(null);
      return;
    }
    const lo = Math.min(from, to);
    const hi = Math.max(from, to);
    s.loop = { from: lo, to: hi };
    setLoopState({ from: lo, to: hi });
    if (!s.playingFlag && opt.jump !== false) jumpToLine(lo);
  };

  const toggle = () => (s.playingFlag ? stop() : start());

  const toStart = () => {
    stop();
    live.current.clock?.seekTime(0);
    const el = scrollRef.current;
    glideTo(el, 0);
    setProgress(0);
  };

  // 流しているあいだに別の拍へ移る: 新しい位置まで0.6秒かけてなめらかに追いつく(一瞬で飛ばない)
  const jumpToBeat = (b) => {
    dropHold();
    s.glide = { from: scrollRef.current?.scrollTop ?? 0, t0: performance.now(), ms: 600 };
    s.countEnd = null;
    setCountdown(0);
    s.holding = false;
    s.beat = s.startBeat = b;
    setRamp(b);
    setBeat(b, 0.03);
    s.sched = b - 1;
    tickClicks();
  };

  // 行へ移動(再生中はその行から続ける)。行は画面の真ん中へ
  const jumpToLine = (i) => {
    measure();
    const b = s.tl.starts[i] ?? 0;
    if (live.current.clock) {
      if (s.playingFlag) {
        dropHold();
        setDetached(false);
        s.glide = { from: scrollRef.current?.scrollTop ?? 0, t0: performance.now(), ms: 600 };
        clockSeek(b);
        setRamp(b);
      } else {
        clockSeek(b);
        glideTo(scrollRef.current, midOf(i) - anchor());
      }
      return;
    }
    if (s.playingFlag) jumpToBeat(b);
    else glideTo(scrollRef.current, midOf(i) - anchor());
  };

  // タップした行から流す: 止まっていれば、その行を画面の真ん中へ寄せながら流し始める。流していれば、その行へ移る
  const startAt = (i) => {
    measure();
    if (s.tl.starts[i] == null || !s.tl.durs[i]) return;
    if (s.playingFlag) jumpToLine(i);
    else start(s.tl.starts[i]);
  };

  // 押したところ(歌詞の文字・コード)から流す: 止まっていれば流し始め、流していればそこへ移る。
  // beat: 譜面の拍(小節の頭)。time: 曲(録音・動画)の時刻が分かっていれば、拍から計算せずにその時刻から
  const playFrom = ({ beat, time = null }) => {
    measure();
    if (!s.tl.timed.length) return;
    const c = live.current.clock;
    if (!c) {
      if (s.playingFlag) jumpToBeat(beat);
      else start(beat);
      return;
    }
    stopGlide();
    dropHold();
    s.glide = { from: scrollRef.current?.scrollTop ?? 0, t0: performance.now(), ms: 600 };
    if (time != null) c.seekTime(Math.max(0, Math.min((c.duration() || Infinity) - 0.05, time)));
    else clockSeek(beat);
    setRamp(clockBeat());
    c.play();
    s.holding = false;
    setDetached(false);
    if (s.playingFlag) return;
    s.playingFlag = true;
    setPlaying(true);
    runBg();
    cancelAnimationFrame(s.raf);
    s.raf = requestAnimationFrame(frame);
  };

  const step = (dir) => {
    measure();
    const cur = live.current.clock && s.playingFlag ? clockBeat() : s.playingFlag ? Math.max(beatNow(), s.startBeat) : beatFromScroll();
    const k = timedIndexAt(cur);
    const nk = Math.max(0, Math.min(s.tl.timed.length - 1, k + dir));
    const i = s.tl.timed[nk];
    if (i != null) jumpToLine(i);
  };

  // ユーザーが自分でスクロールしたら、止まるまで待ってからそこを新しい位置にする
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      if (!s.playingFlag) return;
      if (s.expect != null && Math.abs(el.scrollTop - s.expect) <= 3) return;
      // 「合わせる」の間(いま歌っている歌詞を探して押す): 手で動かしたら、譜面は追いかけるのをやめて、そこに置いたままにする。
      // 録音・動画の再生位置は動かさない(探している間に曲が飛ばないように)
      if (live.current.clock?.sync) {
        s.free = true;
        s.glide = null;
        return;
      }
      // 曲(録音・動画)を流しているとき: 指で動かしても曲の位置は動かさない。譜面は追いかけるのをやめて、
      // そこに置いたままにする(先を見たいだけのことが多い)。行を押すとそこへ曲が移り、また追いかける
      if (live.current.clock) {
        // 指(・ホイール・スクロールバー)で動かしたときだけ。文字の大きさを変えた・最後の行で止められた、などの動きや、
        // 「いまの場所へ」を押す前のはじいた勢いの残りでは、追いかけるのをやめない
        const now = performance.now();
        const byUser = s.touching || now - (s.wheelAt || 0) < 400 || ((s.touchEndAt || 0) > (s.followAt || 0) && now - s.touchEndAt < 2500);
        if (!byUser) return;
        s.glide = null;
        s.ramp = null;
        setDetached(true);
        return;
      }
      // 指で動かしている間は、拍の時計を止めておく
      if (!s.holding) s.frozenBeat = beatNow();
      s.holding = true;
      s.glide = null;
      s.ramp = null;
      clearTimeout(s.idle);
      s.idle = setTimeout(() => {
        measure();
        // 手を離したところの行の頭から、拍をそろえて続ける
        if (s.countEnd != null) {
          s.countEnd = null;
          setCountdown(0);
        }
        s.holding = false;
        s.beat = lineStartAt(beatFromScroll());
        setBeat(s.beat, 0.05);
        s.sched = s.beat - 1;
        s.expect = el.scrollTop;
      }, 450);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    const down = () => {
      s.touching = true;
    };
    const up = () => {
      if (!s.touching) return;
      s.touching = false;
      s.touchEndAt = performance.now();
    };
    const wheel = () => {
      s.wheelAt = performance.now();
    };
    el.addEventListener('touchstart', down, { passive: true });
    el.addEventListener('pointerdown', down, { passive: true });
    window.addEventListener('touchend', up, { passive: true });
    window.addEventListener('touchcancel', up, { passive: true });
    window.addEventListener('pointerup', up, { passive: true });
    el.addEventListener('wheel', wheel, { passive: true });
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener('touchstart', down);
      el.removeEventListener('pointerdown', down);
      window.removeEventListener('touchend', up);
      window.removeEventListener('touchcancel', up);
      window.removeEventListener('pointerup', up);
      el.removeEventListener('wheel', wheel);
      ro.disconnect();
    };
  }, [scrollRef.current]);

  useEffect(() => {
    measure();
    // 譜面が変わったら(版の切り替えなど)区間リピートは解除する
    s.loop = null;
    setLoopState(null);
  }, [lines]);

  // クリック音を鳴らしながら流している間だけ、マナーモードでも聞こえるようにする
  useEffect(() => {
    const want = playing && click && !clock;
    if (want && !s.held) {
      holdPlayback();
      s.held = true;
    } else if (!want && s.held) {
      releasePlayback();
      s.held = false;
    }
  }, [playing, click, !!clock]);

  useEffect(() => () => {
    s.playingFlag = false;
    clearInterval(s.tick);
    cancelAnimationFrame(s.raf);
    if (s.held) releasePlayback();
  }, []);

  return { playing, isPlaying: () => !!s.playingFlag, countdown, progress, toggle, start, startAt, playFrom, stop, toStart, jumpToLine, step, measure, totalBeats: tl.total, starts: tl.starts, durs: tl.durs, fit, scrollRate, loop, setLoop, detached, follow };
}
