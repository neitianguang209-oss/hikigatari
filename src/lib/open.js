// 曲を開く部品: 検索結果・テーマ別リスト・アーティストの一覧から、曲を手元に入れて曲の画面へ
import { lib } from './store.js';
import { go } from './router.js';
import { apiRetry } from './api.js';
import { songIdFor, baseTitle, norm, sameArtist } from './util.js';
import { setQueue } from './queue.js';

export async function openGroup(g, { replace = false } = {}) {
  const id = await saveGroup(g);
  go('/song/' + id, { replace });
}

// 検索結果をライブラリに入れる(開かない)。返すのは曲の ID
export async function saveGroup(g) {
  const id = songIdFor(g.title, g.artist);
  const cur = lib.get(id);
  const first = g.sources[0];
  if (cur && !cur.deleted) {
    await lib.patch(id, {
      sources: g.sources,
      artwork: cur.artwork || g.artwork || null,
      appleId: cur.appleId || g.appleId || null,
      appleUrl: cur.appleUrl || g.appleUrl || null,
      durationMs: cur.durationMs || g.durationMs || null,
      ...(cur.sheet ? {} : { source: cur.source || first.source, sourceId: cur.sourceId || first.id, sourceUrl: cur.sourceUrl || first.url, sourceLabel: cur.sourceLabel ?? first.label }),
    });
  } else {
    await lib.put({
      id,
      title: baseTitle(g.title),
      artist: g.artist || '',
      artwork: g.artwork || null,
      appleId: g.appleId || null,
      appleUrl: g.appleUrl || null,
      durationMs: g.durationMs || null,
      source: first.source,
      sourceId: first.id,
      sourceUrl: first.url,
      sourceLabel: first.label || '',
      sources: g.sources,
      sheet: null,
      fav: false,
      settings: {},
      createdAt: Date.now(),
    });
  }
  return id;
}

// ---------------------------------------------------------------- 一覧(テーマ別リスト・アーティスト)の曲

// 一覧の曲 s = { title, artist, uf: [{ id, label, easy }], more: [譜面], artwork, appleId, appleUrl, durationMs }
export const itemId = (s) => songIdFor(s.title, s.artist);

// 手元に保存している同じ曲(アーティストの書き方が少し違っても)
export function savedOf(s) {
  const c = lib.get(itemId(s));
  if (c && !c.deleted) return c;
  const t = norm(baseTitle(s.title));
  return lib.all().find((x) => norm(baseTitle(x.title)) === t && sameArtist(x.artist, s.artist)) || null;
}

const sourcesOf = (s) => [
  ...(s.uf || []).map((u) => ({ source: 'ufret', id: String(u.id), label: u.label || (u.easy ? '初心者ver' : ''), url: `https://www.ufret.jp/song.php?data=${u.id}` })),
  ...(s.more || []),
];

const findGroup = async (s) => {
  const r = await apiRetry('search', { q: `${s.title} ${s.artist}` });
  return (r.groups || []).find((x) => x.sources.length && norm(baseTitle(x.title)) === norm(baseTitle(s.title)) && sameArtist(x.artist, s.artist)) || null;
};

// 譜面の場所が分かっている曲は、探すのを待たずにすぐ開く(ほかのサイトの譜面は、開いたあと裏で探して足す)。
// 分からない曲は、いつもの検索で探してから開く。list を渡すと、曲の画面の最後に「次の曲」が出る
export async function openItem(s, { list = null, label = '', replace = false } = {}) {
  if (list) setQueue(list.map((x) => savedOf(x)?.id || itemId(x)), label, list);
  const saved = savedOf(s);
  if (saved && (saved.sheet || saved.sourceId)) {
    go('/song/' + saved.id, { replace });
    return;
  }
  const own = sourcesOf(s);
  if (!own.length) {
    const g = await findGroup(s);
    if (!g) {
      go('/search?q=' + encodeURIComponent(`${s.title} ${s.artist}`), { replace });
      return;
    }
    await openGroup({ ...g, title: s.title, artist: s.artist, artwork: s.artwork || g.artwork, appleId: s.appleId || g.appleId, appleUrl: s.appleUrl || g.appleUrl, durationMs: s.durationMs || g.durationMs }, { replace });
    return;
  }
  const id = await saveGroup({ ...s, sources: own });
  go('/song/' + id, { replace });
  findGroup(s)
    .then((g) => {
      const cur = lib.get(id);
      if (!g || !cur || cur.deleted) return;
      const add = g.sources.filter((x) => !(cur.sources || []).some((y) => y.source === x.source && String(y.id) === String(x.id)));
      if (add.length || (!cur.artwork && g.artwork)) lib.patch(id, { sources: [...(cur.sources || []), ...add], artwork: cur.artwork || g.artwork || null });
    })
    .catch(() => {});
}
