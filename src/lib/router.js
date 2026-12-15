// ハッシュルーター(#/song/xxx など)。GitHub Pages のサブパスでも壊れない
import { useEffect, useState } from 'react';
import { HOST } from './host.js';

export function parseHash() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [path, qs] = h.split('?');
  return { path: path || '/', params: Object.fromEntries(new URLSearchParams(qs || '')) };
}

export function useRoute() {
  const [r, setR] = useState(parseHash);
  useEffect(() => {
    const f = () => setR(parseHash());
    window.addEventListener('hashchange', f);
    window.addEventListener('popstate', f);
    return () => {
      window.removeEventListener('hashchange', f);
      window.removeEventListener('popstate', f);
    };
  }, []);
  return r;
}

// history.state.hk に「アプリ内で何画面進んだか」を持たせ、戻るボタンでアプリの外に出ないようにする
const depth = () => (history.state && history.state.hk) || 0;

// YouTube のページの中(HOST)では、戻る履歴をタブ全体(YouTube のページ)と分け合っている。
// 履歴を積むと「戻る」で YouTube の動画のほうが戻ってしまうので、アプリの中だけで覚える
const hostStack = [];

export function go(path, { replace = false } = {}) {
  const url = '#' + path;
  if (HOST) {
    if (!replace) hostStack.push(location.hash || '#/');
    history.replaceState({ hk: 0 }, '', url);
  } else if (replace) history.replaceState({ hk: depth() }, '', url);
  else history.pushState({ hk: depth() + 1 }, '', url);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
}

export function back(fallback = '/') {
  if (HOST) {
    history.replaceState({ hk: 0 }, '', hostStack.pop() || '#' + fallback);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else if (depth() > 0) history.back();
  else go(fallback, { replace: true });
}
