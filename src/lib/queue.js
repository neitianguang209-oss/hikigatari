// 曲の並び(ホームのお気に入り・最近ひらいた曲・テーマ別リスト・アーティストの一覧などで、どの並びから曲を開いたか)。
// 曲の画面の最後に「次の曲」「前の曲」を出して、一覧へ戻らずに続けて弾けるようにする。
// この端末のこの間だけ(sessionStorage)。使えないブラウザでは、開いている間だけ覚える
const KEY = 'hk.queue';
let mem = null;

// items: まだ手元に入れていない曲もある一覧のとき、開くのに要る情報(ids と同じ並び)
export function setQueue(ids, label = '', items = null) {
  const seen = new Set();
  const q = { ids: [], label, items: items ? {} : null };
  ids.forEach((id, i) => {
    if (seen.has(id) || q.ids.length >= 300) return;
    seen.add(id);
    q.ids.push(id);
    if (items?.[i]) {
      const { title, artist, uf, more, artwork, appleId, appleUrl, durationMs } = items[i];
      q.items[id] = { title, artist, uf, more, artwork, appleId, appleUrl, durationMs };
    }
  });
  mem = q;
  try {
    sessionStorage.setItem(KEY, JSON.stringify(q));
  } catch {}
}

export function getQueue() {
  if (mem) return mem;
  try {
    mem = JSON.parse(sessionStorage.getItem(KEY) || 'null');
  } catch {
    mem = null;
  }
  return mem;
}

// id の前後の曲(並びに入っていなければ null)
export function neighbors(id) {
  const q = getQueue();
  if (!q?.ids?.length) return null;
  const i = q.ids.indexOf(id);
  if (i < 0) return null;
  const prev = q.ids[i - 1] || null;
  const next = q.ids[i + 1] || null;
  return { prev, next, prevItem: q.items?.[prev] || null, nextItem: q.items?.[next] || null, label: q.label, pos: i + 1, total: q.ids.length };
}
