// 長い一覧の画面で「戻る」を押したとき、前に見ていた場所に戻す(新しく開いたときは一番上から)
import { useLayoutEffect } from 'react';

const pos = new Map();
let popAt = -1e9;
window.addEventListener('popstate', () => (popAt = performance.now()));

export function useScrollMemory(key, ready = true) {
  useLayoutEffect(() => {
    if (!ready) return;
    const back = performance.now() - popAt < 1500;
    window.scrollTo(0, back ? pos.get(key) || 0 : 0);
    const f = () => pos.set(key, window.scrollY);
    window.addEventListener('scroll', f, { passive: true });
    return () => window.removeEventListener('scroll', f);
  }, [key, ready]);
}
