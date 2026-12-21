// MV の頭のずれを自動で合わせる部品。
// 原曲が MV だと、曲が鳴りはじめる前に映像だけの場面(会話・無音・効果音)が入ることがある。
// 譜面の時計は「曲の頭」からなので、動画の中で曲が鳴りはじめる時刻(intro)が分かれば合わせられる。
//  ① 動画の音をマイクで聞いた「音の大きさの流れ」から、曲が鳴りはじめた時刻を探す(findMusicStart)
//  ② マイクが使えないときは、動画の長さと曲の長さの差から見積もる(introByLength)

const mean = (a, i, j) => {
  let s = 0;
  let n = 0;
  for (let k = Math.max(0, i); k < Math.min(a.length, j); k++) {
    s += a[k];
    n++;
  }
  return n ? s / n : NaN;
};

// series: [{ t: 動画の時刻(秒), db: 音の大きさ(dB) }, …](ほぼ時刻順)。
// 戻り値: { start: 曲が鳴りはじめた動画の時刻(秒), conf: 'high' | 'mid', why } か { fail: 'short' | 'quiet' | 'none' }
export function findMusicStart(series) {
  const pts = (series || []).filter((p) => isFinite(p.t) && isFinite(p.db)).sort((a, b) => a.t - b.t);
  if (pts.length < 40) return { fail: 'short' };
  const t0 = pts[0].t;
  const t1 = pts[pts.length - 1].t;
  if (t1 - t0 < 7) return { fail: 'short' };
  // 0.1 秒ごとの平均にそろえる
  const H = 0.1;
  const n = Math.floor((t1 - t0) / H) + 1;
  const sum = new Float64Array(n);
  const cnt = new Uint16Array(n);
  for (const p of pts) {
    const k = Math.min(n - 1, Math.max(0, Math.round((p.t - t0) / H)));
    sum[k] += p.db;
    cnt[k]++;
  }
  const raw = new Float64Array(n);
  let last = null;
  for (let k = 0; k < n; k++) {
    if (cnt[k]) last = sum[k] / cnt[k];
    raw[k] = last == null ? NaN : last;
  }
  let first = raw.findIndex((x) => isFinite(x));
  if (first < 0) return { fail: 'short' };
  for (let k = 0; k < first; k++) raw[k] = raw[first];
  // 0.3 秒の移動平均
  const db = new Float64Array(n);
  for (let k = 0; k < n; k++) db[k] = mean(raw, k - 1, k + 2);
  const sorted = Float64Array.from(db).sort();
  const peak = sorted[Math.floor(n * 0.95)];
  const floor = sorted[Math.floor(n * 0.08)];
  const range = peak - floor;
  if (peak < -58) return { fail: 'quiet' };
  const W = Math.round(4 / H); // 4 秒
  const B = Math.round(2 / H); // 直前の 2 秒
  const level = Math.max(peak - 12, floor + range * 0.5);
  // 最初から曲が鳴っている(冒頭のずれなし)
  if (mean(db, 0, Math.round(2 / H)) >= peak - 8 && range < 30) {
    return { start: 0, conf: 'mid', why: 'loud-start' };
  }
  if (range < 9) return { fail: 'quiet' };
  const need = Math.max(6, range * 0.35);
  for (let k = B; k + W <= n; k++) {
    const after = mean(db, k, k + W);
    const before = mean(db, k - B, k);
    if (after - before < need || after < level) continue;
    // その4秒のあいだ、大きさが続いている(一瞬の効果音ではない)
    let hold = 0;
    for (let j = k; j < k + W; j++) if (db[j] >= level - 6) hold++;
    if (hold < W * 0.75) continue;
    // 立ち上がり: 前後の中間の大きさを最初に越えたところ
    const mid = (before + after) / 2;
    let s = k - B;
    for (let j = Math.max(0, k - B); j < k + Math.round(1.5 / H) && j < n; j++) {
      if (db[j] >= mid) {
        s = j;
        break;
      }
    }
    return { start: Math.round((t0 + s * H) * 10) / 10, conf: after - before >= 10 ? 'high' : 'mid', why: 'rise' };
  }
  // ずっと同じ大きさで、立ち上がりが見つからない
  return { fail: 'none' };
}

// 動画の長さと曲の長さの差から、冒頭の映像の長さを見積もる。見込めなければ null
export function introByLength(videoDur, songDur) {
  if (!(videoDur > 30) || !(songDur > 30)) return null;
  const d = videoDur - songDur;
  if (d < -5 || d > 120) return null;
  if (d < 4) return { sec: 0, note: '動画と曲の長さがほぼ同じなので、冒頭の映像は無さそうです' };
  return { sec: Math.round((d - 1) * 10) / 10, note: `動画のほうが約${Math.round(d)}秒長いので、冒頭に約${Math.round(d)}秒の映像があるかもしれません（目安です）` };
}
