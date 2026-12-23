// テーマ別リストの見出しと、曲の取り出し。曲の中身は src/data/themes.js(tools/build-themes.py が作る)。
// 「今週の人気」「新しい譜面」だけは、そのつどサーバーから(つながらないときは作った日の一覧)
import { api } from './api.js';
import { FIND_FN_URL } from '../config.js';
import { norm, baseTitle } from './util.js';

const M = (...m) => m;
export const THEMES = {
  week: { name: '今週の人気', note: 'いま U-FRET でよく見られている曲', group: 'rank', ranked: true, live: true },
  all: { name: '歴代の人気', note: 'これまでにいちばん弾かれてきた曲', group: 'rank', ranked: true },
  new: { name: '新しい譜面', note: '最近のったばかりの譜面', group: 'rank', live: true },
  oudou: { name: '弾き語りの王道', note: '迷ったらここから。みんなが弾く定番', group: 'play' },
  easy: { name: 'やさしく弾ける', note: '初心者向けの譜面がある人気曲（やさしい版で開きます）', group: 'play', easy: true },
  winter: { name: '冬の曲', note: '寒い夜に弾きたい曲', group: 'season', months: M(12, 1, 2) },
  xmas: { name: 'クリスマス', note: '12月になったら', group: 'season', months: M(12), until: 25 },
  spring: { name: '春・卒業', note: '桜と、旅立ちの曲', group: 'season', months: M(3, 4, 5) },
  summer: { name: '夏の曲', note: '海と花火と、夏の終わり', group: 'season', months: M(6, 7, 8) },
  autumn: { name: '秋の曲', note: '少しさみしい季節に', group: 'season', months: M(9, 10, 11) },
  love: { name: 'ラブソング', note: '好きな人に聴かせたい曲', group: 'mood' },
  broken: { name: '失恋', note: '泣きたい日に', group: 'mood' },
  cheer: { name: '応援ソング', note: '背中を押してくれる曲', group: 'mood' },
  night: { name: '夜に弾きたい', note: '静かに弾くのが似合う曲', group: 'mood' },
  heisei: { name: '平成ヒット', note: 'みんなで歌える、なつかしの曲', group: 'era' },
  showa: { name: '昭和・フォーク', note: 'ギター一本が似合う名曲', group: 'era' },
  western: { name: '洋楽', note: '英語で弾き語り', group: 'era' },
  vocalo: { name: 'ボカロ', note: 'ボーカロイドの人気曲', group: 'era' },
  anime: { name: 'アニメ', note: 'アニメの主題歌', group: 'screen' },
  screen: { name: 'ドラマ・映画', note: '主題歌と挿入歌', group: 'screen' },
  ghibli: { name: 'ジブリ', note: 'スタジオジブリの歌', group: 'screen' },
};
export const GROUPS = [
  ['season', '季節の曲'],
  ['rank', 'ランキング'],
  ['play', '弾き語りをはじめる'],
  ['mood', '気分で選ぶ'],
  ['era', '時代・ジャンル'],
  ['screen', 'アニメ・ドラマ・映画'],
];

// いまの季節の一覧(クリスマスは25日まで先頭に)
export function seasonNow(d = new Date()) {
  const m = d.getMonth() + 1;
  const on = Object.keys(THEMES).filter((k) => THEMES[k].months?.includes(m) && !(THEMES[k].until && d.getDate() > THEMES[k].until));
  return on.sort((a, b) => (THEMES[b].until || 0) - (THEMES[a].until || 0));
}
// 季節の並び: いまの季節から順に(クリスマスは冬といっしょに)
export function seasonOrder(d = new Date()) {
  const m = d.getMonth() + 1;
  const now = seasonNow(d);
  const rest = Object.keys(THEMES).filter((k) => THEMES[k].months && !now.includes(k));
  return [...now, ...rest.sort((a, b) => ((THEMES[a].months[0] - m + 12) % 12) - ((THEMES[b].months[0] - m + 12) % 12))];
}
export const themesIn = (group) => (group === 'season' ? seasonOrder() : Object.keys(THEMES).filter((k) => THEMES[k].group === group));

let data = null;
let loading = null;
export const themeData = () => data;
export function loadThemes() {
  loading ||= import('../data/themes.js').then(({ SONGS, LISTS, MADE }) => {
    const songs = SONGS.map(([title, artist, uf, easy, art, appleId, durationMs]) => ({
      title,
      artist,
      uf: [uf ? { id: uf } : null, easy ? { id: easy, label: '初心者ver', easy: true } : null].filter(Boolean),
      artwork: art ? art.replace('~', 'https://is1-ssl.mzstatic.com/image/thumb/').replace('^', '/100x100bb.jpg') : '',
      appleId: appleId || null,
      durationMs: durationMs || null,
    }));
    const by = new Map(songs.map((s) => [keyOf(s), s]));
    // よく弾かれているアーティスト(人気曲・定番のリストに多い人から)
    const hot = new Set(['week', 'all', 'oudou', 'easy'].flatMap((k) => LISTS[k] || []));
    const ar = new Map();
    for (const [i, s] of songs.entries()) {
      if (/^(クリスマスソング|童謡|唱歌|民謡|不明|作者不詳|Traditional)/i.test(s.artist)) continue; // 人の名前ではないもの
      const a = ar.get(s.artist) || { name: s.artist, n: 0, artwork: '' };
      a.n += hot.has(i) ? 5 : 1;
      a.artwork = a.artwork || s.artwork;
      ar.set(s.artist, a);
    }
    data = { songs, by, lists: LISTS, made: MADE, artists: [...ar.values()].sort((a, b) => b.n - a.n) };
    return data;
  }).catch((e) => {
    loading = null;
    throw e;
  });
  return loading;
}
const keyOf = (s) => norm(baseTitle(s.title)) + '|' + norm(s.artist);

export const listSongs = (id) => (data?.lists[id] || []).map((i) => data.songs[i]);
export const listCount = (id) => data?.lists[id]?.length || 0;

// サーバーの今の一覧 → 同じ曲(ふつうの版・初心者ver)を1つにまとめ、手持ちのジャケットを付ける
const live = new Map();
export async function liveList(id) {
  if (live.has(id)) return live.get(id);
  await loadThemes();
  const { rows, at } = await api('rank', { type: id }, { url: FIND_FN_URL, timeout: 20000 });
  if (!rows?.length) return null;
  const by = new Map();
  for (const r of rows) {
    const s = { title: baseTitle(r.title), artist: r.artist, uf: [] };
    const k = keyOf(s);
    if (!by.has(k)) {
      const have = data.by.get(k);
      by.set(k, { ...(have || {}), ...s, artwork: have?.artwork || '' });
    }
    by.get(k).uf.push(r.easy ? { id: r.id, label: '初心者ver', easy: true } : { id: r.id });
  }
  const songs = [...by.values()].slice(0, 100);
  for (const s of songs) s.uf.sort((a, b) => Number(!!a.easy) - Number(!!b.easy));
  const out = { songs, at };
  live.set(id, out);
  return out;
}
