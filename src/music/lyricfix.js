// 譜面の歌詞を、正しい歌詞(LRCLIB・歌ネットなど。Spotify や Apple Music と同じ歌詞が入っていることが多い)に合わせて直す。
// コード([C])と小節線(|)の位置は、元の歌詞のどの単語・文字の上にあったかを手がかりに、直した歌詞の同じ単語・文字の上へ移す。
// 行の数や並びは変えない(足りない行を足したりはしない)。ふりがな付きの行「心(ここ[Bm]ろ)」は触らない。

// ---------------------------------------------------------------- 文字の単位
// 英語などは単語ごと、日本語は1文字ごとを「単位」にして比べる(空白・記号は比べない)
const UNIT = /[A-Za-z0-9À-ɏ'’]+|[ぁ-ゖァ-ヺー一-鿿々〆ヶ가-힯]/g;

function kata2hira(s) {
  return s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}
// 比べるとき: 全角半角・大文字小文字・カタカナひらがな・アポストロフィの有無は同じとみなす
const keyOf = (s) => kata2hira(s.normalize('NFKC').toLowerCase()).replace(/['’]/g, '');
// 「違う」とみなすか: 大文字小文字と記号は同じ、アポストロフィは区別する(im → I'm は直す)
const showKey = (units) => units.map((u) => kata2hira(u.s.normalize('NFKC').toLowerCase()).replace(/’/g, "'")).join(' ');

export function unitsOf(text) {
  const out = [];
  for (const m of String(text || '').matchAll(UNIT)) out.push({ s: m[0], a: m.index, b: m.index + m[0].length, k: keyOf(m[0]) });
  return out;
}

const latinRate = (text) => {
  const s = String(text || '').replace(/\s/g, '');
  return s ? (s.match(/[A-Za-z]/g) || []).length / s.length : 0;
};
export function isWestern(lines) {
  const t = (lines || []).join('');
  return latinRate(t) > 0.5;
}

// 似ている単語(綴りまちがい・gonna/gotta など)は半分だけ合っているとみなす
function near(a, b) {
  if (a === b) return 2;
  if (a.length < 3 || b.length < 3 || /[^a-z0-9À-ɏ]/.test(a + b)) return -1;
  // 頭の3文字が同じ・長さが近い
  if (a.slice(0, 3) === b.slice(0, 3) && Math.abs(a.length - b.length) <= 2) return 0.5;
  return -1;
}

// S(譜面の1行の単位)を W(正しい歌詞の単位の並び)のどこかに当てはめる(W の前後は余ってよい)
// 戻り値: { score, match: S の各単位 → W の位置(-1 は対応なし), hits: ぴったり合った数, from, to }
function fit(S, W) {
  const n = S.length;
  const m = W.length;
  const G = -1;
  const D = Array.from({ length: n + 1 }, () => new Float32Array(m + 1));
  const P = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1)); // 1=斜め 2=上(S を飛ばす) 3=左(W を飛ばす)
  for (let i = 1; i <= n; i++) {
    D[i][0] = D[i - 1][0] + G;
    P[i][0] = 2;
  }
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const d = D[i - 1][j - 1] + near(S[i - 1].k, W[j - 1].k);
      const u = D[i - 1][j] + G;
      const l = D[i][j - 1] + (i === n ? 0 : G); // 最後まで来たら W の残りは無料…ではなく、下で末尾は自由にする
      let best = d;
      let p = 1;
      if (u > best) {
        best = u;
        p = 2;
      }
      if (l > best) {
        best = l;
        p = 3;
      }
      D[i][j] = best;
      P[i][j] = p;
    }
  }
  // W の末尾は余ってよい: 最後の行(i=n)でいちばん良い j
  let bj = 0;
  for (let j = 1; j <= m; j++) if (D[n][j] > D[n][bj]) bj = j;
  const match = new Array(n).fill(-1);
  let hits = 0;
  let i = n;
  let j = bj;
  while (i > 0 && j > 0) {
    const p = P[i][j];
    if (p === 1) {
      const v = near(S[i - 1].k, W[j - 1].k);
      if (v > 0) {
        match[i - 1] = j - 1;
        if (v === 2) hits++;
      } else match[i - 1] = j - 1; // 置きかえ(違う単語が同じ場所にある)
      i--;
      j--;
    } else if (p === 2) i--;
    else j--;
  }
  const used = match.filter((x) => x >= 0);
  return { score: D[n][bj], match, hits, from: used.length ? Math.min(...used) : -1, to: used.length ? Math.max(...used) : -1 };
}

// ---------------------------------------------------------------- 譜面の行を分ける
const RUBY = /[一-鿿々〆ヵヶ]+[(（](?:[ぁ-んゔァ-ヶー]|\[[^\]]*\])+[)）]/;
// 生の行 → { plain: 歌詞の文字だけ, marks: [{ p: plain の何文字目の前か, tok: '[C]' か '|' }] }
function splitRaw(raw) {
  const marks = [];
  let plain = '';
  const re = /\[[^\]]*\]|\|/g;
  let last = 0;
  let m;
  while ((m = re.exec(raw))) {
    plain += raw.slice(last, m.index);
    marks.push({ p: plain.length, tok: m[0] });
    last = re.lastIndex;
  }
  plain += raw.slice(last);
  return { plain, marks };
}

const LABELISH = /^[\s　]*[【\[(（<＜《]?\s*(イントロ|intro|前奏|[a-d]\s*メロ|サビ|大サビ|落ちサビ|ラスサビ|間奏|後奏|アウトロ|outro|verse|pre-?chorus|chorus|bridge|interlude|solo|ソロ|ブリッジ|コーラス|hook|refrain)/i;

// 正しい歌詞の行 → 当てはめ先の候補(1行・続く2行をつないだもの)
function windowsOf(official) {
  const lines = official.map((t) => String(t || '').trim()).filter(Boolean);
  const out = [];
  lines.forEach((t, j) => {
    out.push({ j, text: t, units: unitsOf(t), n: 1 });
    if (lines[j + 1]) {
      const t2 = t + ' ' + lines[j + 1];
      out.push({ j, text: t2, units: unitsOf(t2), n: 2 });
    }
  });
  return out.filter((w) => w.units.length);
}

// ---------------------------------------------------------------- 直す
// text: 譜面のテキスト、official: 正しい歌詞の行の配列
// 戻り値: { changes: [{ row: 生の行番号, before, after, oldRaw, newRaw }], text: 全部直したテキスト, matched: 合わせられた行の数, total: 歌詞の行の数 }
export function lyricFix(text, official) {
  const rows = String(text || '').split('\n');
  const wins = windowsOf(official || []);
  const changes = [];
  let total = 0;
  let matched = 0;
  let lastJ = -1;
  rows.forEach((raw, row) => {
    const t = raw.trim();
    if (!t || t.startsWith('{') || t.startsWith('#') || RUBY.test(raw)) return;
    const { plain, marks } = splitRaw(raw);
    if (LABELISH.test(plain) && plain.trim().length < 20) return;
    const S = unitsOf(plain);
    const western = latinRate(plain) > 0.5;
    if (S.length < (western ? 3 : 4)) return;
    total++;
    // いちばん合う候補(同じくらいなら、前の行の続きにあるもの)
    let best = null;
    for (const w of wins) {
      if (w.units.length > S.length * 3 + 8) continue;
      const f = fit(S, w.units);
      const rate = f.hits / S.length;
      const cover = f.to >= 0 ? (f.to - f.from + 1) / S.length : 0;
      let sc = rate - Math.abs(1 - cover) * 0.15 + (w.j > lastJ && w.j <= lastJ + 3 ? 0.04 : 0) - (w.n === 2 ? 0.02 : 0);
      if (!best || sc > best.sc) best = { sc, rate, f, w };
    }
    if (!best || best.rate < 0.55) return;
    matched++;
    lastJ = best.w.j;
    const { f, w } = best;
    // 正しい歌詞のどこからどこまでを使うか: 行の頭・終わりの近くまで来ていれば、行の端まで(記号も含めて)
    let a = f.from;
    let b = f.to;
    const lineEnd = w.units.length - 1;
    if (a <= 1 && f.match[0] >= 0) a = 0;
    if (lineEnd - b <= 1 && f.match[S.length - 1] >= 0) b = lineEnd;
    const ca = a === 0 ? 0 : w.units[a].a;
    const cb = b === lineEnd ? w.text.length : w.units[b].b;
    const newPlain = w.text.slice(ca, cb).trim();
    const lead = w.text.slice(ca, cb).length - w.text.slice(ca, cb).trimStart().length;
    const base = ca + lead; // newPlain の0文字目は w.text の何文字目か
    const NU = w.units.slice(a, b + 1);
    if (showKey(NU) === showKey(S)) return; // 大文字小文字・記号だけの違いは直さない
    // コード・小節線の置き場所: 元の単位 → 新しい単位
    const posOf = (p) => {
      // p の位置にある単位、なければ p より後ろの最初の単位
      let u = S.findIndex((x) => p < x.b);
      if (u < 0) return newPlain.length;
      const off = p > S[u].a ? p - S[u].a : 0;
      // 対応のある単位を後ろへ探す。無ければ前へ(その単位の終わり)
      for (let q = u; q < S.length; q++) {
        if (f.match[q] >= 0) {
          const W = w.units[f.match[q]];
          const o = q === u ? Math.min(off, Math.max(0, W.s.length - 1)) : 0;
          return Math.max(0, Math.min(newPlain.length, W.a - base + o));
        }
      }
      for (let q = u - 1; q >= 0; q--) if (f.match[q] >= 0) return Math.max(0, Math.min(newPlain.length, w.units[f.match[q]].b - base));
      return 0;
    };
    // 歌詞の終わりより後ろ(行末のコードだけの所「[G] [F] [C]」)は、元のまま残す
    const tailAt = plain.trimEnd().length;
    let prev = 0;
    const placed = marks
      .filter((mk) => mk.p < tailAt)
      .map((mk) => {
        const p = Math.max(prev, posOf(mk.p));
        prev = p;
        return { p, tok: mk.tok };
      });
    let out = '';
    let at = 0;
    for (const mk of placed) {
      out += newPlain.slice(at, mk.p) + mk.tok;
      at = mk.p;
    }
    out += newPlain.slice(at);
    let tail = '';
    let q = tailAt;
    for (const mk of marks.filter((x) => x.p >= tailAt)) {
      tail += plain.slice(q, mk.p) + mk.tok;
      q = mk.p;
    }
    out += tail + plain.slice(q);
    const indent = raw.match(/^[\s　]*/)[0];
    changes.push({ row, before: plain.trim(), after: newPlain, oldRaw: raw, newRaw: indent + out, rate: best.rate });
  });
  const all = rows.slice();
  for (const c of changes) all[c.row] = c.newRaw;
  return { changes, text: all.join('\n'), matched, total };
}

// 選んだ変更だけを当てる
export function applyChanges(text, changes) {
  const rows = String(text || '').split('\n');
  for (const c of changes) if (rows[c.row] === c.oldRaw) rows[c.row] = c.newRaw;
  return rows.join('\n');
}

// 2つの文の違いを単語(日本語は文字)ごとに: [{ s, d: 0 同じ | 1 足した | -1 消した }]
export function wordDiff(before, after) {
  const tok = (s) => String(s).match(/[A-Za-z0-9À-ɏ'’]+|\s+|./gu) || [];
  const A = tok(before);
  const B = tok(after);
  const k = (x) => keyOf(x);
  const n = A.length;
  const m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = k(A[i]) === k(B[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && k(A[i]) === k(B[j])) {
      out.push({ s: B[j], d: 0 });
      i++;
      j++;
    } else if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) out.push({ s: B[j++], d: 1 });
    else out.push({ s: A[i++], d: -1 });
  }
  return out;
}

// 譜面の歌詞の行(読み方を付けるときの「この行」の目印)。同じ歌詞の行(くり返しのサビなど)は同じ目印
export function lineKey(text) {
  return keyOf(String(text || '')).replace(/[^a-z0-9À-ɏぁ-ゖー一-鿿々]/g, '').slice(0, 80);
}
