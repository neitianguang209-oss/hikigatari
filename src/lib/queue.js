// 曲の並び(ホームのお気に入り・最近ひらいた曲・キーで探す などで、どの並びから曲を開いたか)。
// 曲の画面の最後に「次の曲」「前の曲」を出して、ホームへ戻らずに続けて弾けるようにする。
// この端末のこの間だけ(sessionStorage)。使えないブラウザでは、開いている間だけ覚える
const KEY = 'hk.queue';
let mem = null;

export function setQueue(ids, label = '') {
  const q = { ids: [...new Set(ids)].slice(0, 300), label };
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
  return { prev: q.ids[i - 1] || null, next: q.ids[i + 1] || null, label: q.label, pos: i + 1, total: q.ids.length };
}
