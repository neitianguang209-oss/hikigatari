// アーティストで探すための部品。
// ・名前の候補と曲の一覧は、Apple の公開データ(iTunes Search API)から端末が直接引く(速い・カタカナや愛称で打っても当たる)
// ・五十音順の読みがなは hikigatari-find から(一度調べた曲名は端末にも覚えておく)
import { api } from './api.js';
import { FIND_FN_URL } from '../config.js';
import { norm, baseTitle, sameArtist } from './util.js';
import { englishNamesFor } from './readings.js';

const IT = 'https://itunes.apple.com/';
async function itunes(path, ms = 9000) {
  const r = await fetch(IT + path, { signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error('apple ' + r.status);
  return (await r.json()).results || [];
}

// ---------------------------------------------------------------- 名前の候補

const hitCache = new Map();
// 打った言葉がアーティスト名なら { name, apId, artwork } を返す(曲名などなら null)。
// 名前で探した結果の6割以上が同じ人なら、その人のこと(「ミセス」「バクナン」「よねづ」でも当たる)
export async function artistOf(q) {
  const k = norm(q);
  if (k.length < 2) return null;
  if (hitCache.has(k)) return hitCache.get(k);
  const rows = await itunes(`search?term=${encodeURIComponent(q.trim())}&country=jp&entity=song&attribute=artistTerm&limit=30&lang=ja_jp`, 6000);
  const by = new Map();
  for (const x of rows) {
    const e = by.get(x.artistId) || { apId: x.artistId, n: 0, names: new Map(), artwork: '' };
    e.n++;
    e.names.set(x.artistName, (e.names.get(x.artistName) || 0) + 1);
    if (!e.artwork) e.artwork = x.artworkUrl100 || '';
    by.set(x.artistId, e);
  }
  const nameOf = (e) => [...e.names].sort((a, b) => b[1] - a[1])[0][0];
  const list = [...by.values()].sort((a, b) => b.n - a.n);
  // 名前がぴったり同じ人(「Queen」→ クイーン)がいれば、その人
  const same = list.find((e) => e.n >= 3 && [nameOf(e), ...englishNamesFor(nameOf(e))].some((x) => norm(x) === k));
  const top = same || list[0];
  let hit = null;
  if (top) {
    const name = nameOf(top);
    // 「曲名 アーティスト名」のように名前以外も打っているときは出さない(名前の長さとくらべる)
    const extra = norm(name) && k.includes(norm(name)) && k.length > norm(name).length + 1;
    if (same || (!extra && top.n >= Math.max(3, rows.length * 0.6))) hit = { name, apId: top.apId, artwork: top.artwork };
  }
  hitCache.set(k, hit);
  return hit;
}

// 名前が決まっているとき(一覧の画面): 上で引けなければ、アーティスト名の検索でぴったり同じ人を探す
export async function artistIdOf(name) {
  const hit = await artistOf(name).catch(() => null);
  if (hit) return hit.apId;
  const rows = await itunes(`search?term=${encodeURIComponent(name)}&country=jp&entity=musicArtist&limit=10&lang=ja_jp`, 6000);
  return rows.find((x) => norm(x.artistName) === norm(name))?.artistId || null;
}

// ---------------------------------------------------------------- 曲の一覧(Apple Music にあるもの)

const JUNK = /instrumental|カラオケ|off vocal|オフボーカル|-?\s*inst\.?\s*[)\]-]?$|remix|commentary|ドラマcd/i;
const VER = /live|ライ[ヴブ]|ver\.?\b|version|mix|acoustic|anniversary|tour|first take|session|demo/i;
const songsCache = new Map();
// 海外のアーティストか: 曲名に日本の言葉がほとんど無いか、「・」で区切ったカタカナが目立つ
function isWestern(rows) {
  const t = rows.map((x) => x.trackName).filter(Boolean).map(baseTitle);
  if (t.length < 5) return false;
  const kana = t.filter((x) => /^[ァ-ヶー・、,!?！？’'\s\d]+$/.test(x) && x.includes('・')).length;
  const latin = t.filter((x) => !/[ぁ-んァ-ヶ\p{Script=Han}]/u.test(x)).length;
  return kana / t.length > 0.12 || (latin + kana) / t.length > 0.85;
}
// { enName: 英語の表記, songs: [{ title, k, pos, released, artwork, appleId, appleUrl, durationMs }] }(人気の順)
export async function artistSongsOf(apId) {
  if (songsCache.has(apId)) return songsCache.get(apId);
  const look = (country, lang) => itunes(`lookup?id=${apId}&entity=song&country=${country}&lang=${lang}&limit=200`);
  const jp = await look('jp', 'ja_jp');
  // 洋楽は日本の店だと曲名がカタカナ(レット・イット・ビー)になり、譜面のサイト(Let It Be)と合わない。米国の店の一覧を使う
  let rows = jp;
  if (isWestern(jp)) {
    const ids = new Set(jp.map((x) => x.trackId));
    const us = (await look('us', 'en_us').catch(() => [])).filter((x) => x.trackName);
    if (us.length > 5) rows = us.map((x) => (ids.has(x.trackId) ? x : { ...x, trackId: null, trackViewUrl: '' })); // 米国だけの曲番号は日本では開けない
  }
  const by = new Map();
  for (const x of rows) {
    if (!x.trackName || JUNK.test(x.trackName)) continue;
    const title = baseTitle(x.trackName);
    const k = norm(title);
    if (!k) continue;
    const released = String(x.releaseDate || '').slice(0, 10);
    const plain = !VER.test(x.trackName.replace(title, ''));
    const it = {
      title,
      k,
      plain,
      pos: by.size,
      released,
      artwork: x.artworkUrl100,
      appleId: x.trackId,
      appleUrl: (x.trackViewUrl || '').replace(/[?&]uo=\d+/, '').replace(/\?$/, ''),
      durationMs: x.trackTimeMillis,
    };
    const cur = by.get(k);
    if (!cur) by.set(k, it);
    else {
      // ふつうの版 > ライブなど。同じなら先に出たほう(シングル)。発売日はいちばん早いもの
      const better = (plain && !cur.plain) || (plain === cur.plain && released && released < cur.released);
      const first = [cur.released, released].filter(Boolean).sort()[0] || '';
      by.set(k, { ...(better ? it : cur), pos: cur.pos, plain: cur.plain || plain, released: first });
    }
  }
  const out = { enName: jp.find((x) => x.wrapperType === 'artist')?.artistName || '', songs: [...by.values()] };
  if (out.songs.length) songsCache.set(apId, out);
  return out;
}

// サーバーの一覧(人気順・譜面の番号)と Apple の一覧(人気順・発売日)を合わせる
export function mergeSongs(server, apple) {
  const ap = new Map((apple || []).map((s) => [s.k, s]));
  const used = new Set();
  const out = (server || []).map((s, i) => {
    const k = norm(baseTitle(s.title));
    const a = ap.get(k);
    if (a) used.add(k);
    // 人気の並び: Apple の順(先に出るので、あとから並びが変わらない)→ Apple に無い曲は歌ネットの順で後ろ
    const pop = a ? a.pos : 5e3 + (s.rank ?? 1e3 + i);
    return {
      ...s,
      k,
      pop,
      artwork: s.artwork || a?.artwork,
      appleId: s.appleId || a?.appleId,
      appleUrl: s.appleUrl || a?.appleUrl,
      durationMs: s.durationMs || a?.durationMs,
      released: [s.released, a?.released].filter(Boolean).sort()[0] || '',
    };
  });
  for (const a of apple || []) {
    if (used.has(a.k) || (!a.plain && server?.length)) continue;
    out.push({ ...a, uf: [], more: [], pop: a.pos });
  }
  return out.sort((x, y) => x.pop - y.pop);
}

// ---------------------------------------------------------------- 五十音順

const YK = 'hk.yomi';
let yomiMem = null;
function yomiAll() {
  if (yomiMem) return yomiMem;
  try {
    yomiMem = JSON.parse(localStorage.getItem(YK) || '{}');
  } catch {
    yomiMem = {};
  }
  return yomiMem;
}
const yk = (title, artist) => norm(title) + '|' + norm(artist);
const hasKanji = (s) => /[\p{Script=Han}々〆ヶ]/u.test(s);
const toHira = (s) => s.replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));

// 読みがなが要る(漢字が入っている)のに、まだ分からない曲名
export const yomiMissing = (songs, artist) => songs.filter((s) => hasKanji(s.title) && !yomiAll()[yk(s.title, s.artist || artist)]).map((s) => s.title);

export async function fetchYomi(songs, artist) {
  const titles = yomiMissing(songs, artist).slice(0, 260);
  if (!titles.length) return;
  const { yomi } = await api('yomi', { artist, titles }, { url: FIND_FN_URL, timeout: 45000 });
  const all = yomiAll();
  for (const [t, y] of Object.entries(yomi || {})) all[yk(t, artist)] = y;
  try {
    const keys = Object.keys(all);
    if (keys.length > 6000) for (const k of keys.slice(0, 2000)) delete all[k];
    localStorage.setItem(YK, JSON.stringify(all));
  } catch {}
}

const ROWS = ['あいうえお', 'かきくけこ', 'さしすせそ', 'たちつてと', 'なにぬねの', 'はひふへほ', 'まみむめも', 'やゆよ', 'らりるれろ', 'わゐゑをん'];
const BASE = Object.fromEntries('がかぎきぐくげけごこざさじしずすぜせぞそだただちぢちづつでてどとばはびひぶふべへぼほぱはぴひぷふぺへぽほぁあぃいぅうぇえぉおっつゃやゅゆょよゎわゔうゕかゖけ'.match(/../gu).map((p) => [p[0], p[1]]));
const flat = (s) => [...s].map((c) => BASE[c] || c).join('');

// 並べるときの読みと、見出し(あ・か・さ… / A–Z / 数字・記号)
export function sortKeyOf(title, artist = '') {
  const t = title.normalize('NFKC').trim();
  const y = hasKanji(t) ? yomiAll()[yk(title, artist)] || '' : '';
  const s = toHira(y || t).toLowerCase().replace(/^[^\p{L}\p{N}]+/u, '');
  const c = flat(s[0] || '');
  const r = ROWS.findIndex((x) => x.includes(c));
  // 五十音のグループ → 漢字のままで読みが分からない曲 → 英字 → 数字・記号
  if (r >= 0) return { g: r, head: ROWS[r][0], key: s.replace(/[^\p{L}\p{N}ー]/gu, '') };
  if (/[a-z]/.test(c.normalize('NFD')[0] || '')) return { g: 20, head: 'A–Z', key: s };
  if (hasKanji(c)) return { g: 15, head: '漢字', key: s };
  return { g: 30, head: '数字・記号', key: s };
}

const collator = new Intl.Collator('ja', { sensitivity: 'base', numeric: true, ignorePunctuation: true });
export function sortKana(songs, artist = '') {
  return songs
    .map((s) => ({ s, k: sortKeyOf(s.title, s.artist || artist) }))
    .sort((a, b) => a.k.g - b.k.g || collator.compare(a.k.key, b.k.key))
    .map(({ s, k }) => ({ ...s, head: k.head }));
}

// ---------------------------------------------------------------- 手元の名前から(通信を待たない)

// 保存している曲・テーマ別リストに出てくるアーティストから、打った言葉に当たる人
export function localArtists(q, songs, themeArtists = []) {
  const words = [q, ...englishNamesFor(q)].map(norm).filter((w) => w.length >= 2);
  if (!words.length) return [];
  const by = new Map();
  const add = (name, artwork, n) => {
    const k = norm(name);
    if (!k || !words.some((w) => k.includes(w))) return;
    const cur = by.get(k) || { name, artwork: '', n: 0, head: words.some((w) => k.startsWith(w)) };
    cur.artwork = cur.artwork || artwork || '';
    cur.n += n;
    by.set(k, cur);
  };
  for (const s of songs) if (s.artist) add(s.artist, s.artwork, 2);
  for (const a of themeArtists) add(a.name, a.artwork, a.n);
  return [...by.values()].sort((a, b) => Number(b.head) - Number(a.head) || b.n - a.n).slice(0, 3);
}

// 同じ人を1つに(先にあるほうを残し、足りない情報だけもらう)
export function mergeArtists(...lists) {
  const out = [];
  for (const a of lists.flat()) {
    if (!a) continue;
    const cur = out.find((x) => (x.apId && x.apId === a.apId) || norm(x.name) === norm(a.name) || (norm(a.name).length > 3 && sameArtist(x.name, a.name)));
    if (cur) {
      cur.artwork = cur.artwork || a.artwork;
      cur.apId = cur.apId || a.apId;
      cur.unId = cur.unId || a.unId;
      cur.count = cur.count || a.count;
    } else out.push({ ...a });
  }
  return out;
}

export const artistLink = (a, sort = '') =>
  `/artist?name=${encodeURIComponent(a.name)}${a.unId ? `&un=${a.unId}` : ''}${a.apId ? `&ap=${a.apId}` : ''}${sort ? `&sort=${sort}` : ''}`;
