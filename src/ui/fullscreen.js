// iPhone・iPad の Safari のタブで開いているとき、画面いっぱい(全画面)にして、アドレス欄などのバーを丸ごと消す。
//
// なぜこの形か: 自分の YouTube Premium(広告なし)が届くのは Safari のタブだけで、バーの無い「ホーム画面のアプリ」には届かない
// (2026-12-14〜22 の記録で全部だめだった)。タブのまま全画面にすれば、広告なしとバーなしの両方がそろう。
//  - iPad: はじめから使える(iPadOS 16.4 から)
//  - iPhone: 仕組みは入っているが、切り替えがオフで出荷されている。設定アプリ → アプリ → Safari → 詳細 → 機能フラグ →「Fullscreen API」を
//    オンにすると使えるという報告がある(案内は premium.js の BarGuide)。無い端末では、なぞると縮む slimbar.js のほうが働く
//
// WebKit のソースで確かめた決まり(2026-12-22):
//  - 押した操作のあとでしか全画面にできない → アプリの中をどこか1回押したら、自動で入る
//  - 下へ速くなぞると、端末の側の手つきで全画面が終わる(ページからは止められない) → 次に押したとき、また自動で入る
//  - 文字の欄を押すと、端末の側で全画面が終わる(文字が打てるように) → 打ち終えて別のところを押したら、また入る
//  - 左上に × が出る(アプリの「戻る」と重なるので、is-full のあいだは上のバーの中身を右へずらす。styles.css)
//  - 短いあいだに離れた場所を何度も押すと「入力しているようです」という確認が出ることがある(にせのキーボードよけ)
// 実機での様子は hikigatari_premtest に from:'full' で残す
import { useEffect, useState } from 'react';
import { HOST } from '../lib/host.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { IS_IOS, openedIn, reportPremium } from './premium.js';
import { toast } from './common.js';

const root = document.documentElement;
const request = root.requestFullscreen || root.webkitRequestFullscreen;
const exit = document.exitFullscreen || document.webkitExitFullscreen;
const current = () => document.fullscreenElement || document.webkitFullscreenElement || null;

const TAB = IS_IOS && !HOST && (openedIn() === 'safari' || openedIn() === 'chrome');
// この端末・この開き方で、全画面にできるか
export const HAS_FULL = TAB && !!request && (document.fullscreenEnabled ?? document.webkitFullscreenEnabled) !== false;

const TEXT = 'input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]), textarea, select, [contenteditable=""], [contenteditable=true]';
// 押しても全画面にしないもの: 文字の欄・外へのリンク・音の調整の画面(共有の操作とぶつかる)・開いているメニューや案内の中
const SKIP = `${TEXT}, a[target], a[href]:not([href^="#"]), .sheet-layer`;
const SKIP_PATH = /^#\/(voice|add|edit|pair)/;

const subs = new Set();
let broken = false; // 入ろうとして続けてだめだった(この画面を開いているあいだは、もう試さない)
let fails = 0;
let resting = false; // × で終わらせた。別の画面へ移るまでは、自動で入らない
let sent = 0;

const tell = () => subs.forEach((f) => f());
const note = (r) => {
  if (sent++ < 8) reportPremium({ from: 'full', h: window.innerHeight, ...r });
};

// works: 全画面でバーを消す作りが働いている(slimbar.js は休む)
export function useFull() {
  const [prefs] = usePrefs();
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    subs.add(f);
    return () => subs.delete(f);
  }, []);
  return { works: HAS_FULL && !broken && prefs.full !== false, broken };
}

// 設定で切ったとき
export function leaveFull() {
  if (current()) {
    why = 'self';
    exit?.call(document);
  }
}

let why = null; // こちらから終わらせたときの理由
let y0 = 0; // 入る・出るときに、一覧の位置が動かないように覚えておく

function start() {
  const touch = { at: -1e9, y: 0, dy: 0 };
  let hiddenAt = -1e9;
  let fileAt = -1e9;
  let tryAt = 0;

  const typing = () => !!document.activeElement?.matches?.(TEXT);
  const ok = () => !broken && !resting && getPrefs().full !== false && !current() && document.visibilityState === 'visible' && !SKIP_PATH.test(location.hash);

  const failed = (err) => {
    if (current() || !tryAt) return;
    tryAt = 0;
    const msg = String(err?.message || err || '').slice(0, 160);
    note({ step: 'fail', err: msg });
    // 「押した操作のあとではない」だけは、次に押せば入れるので数えない
    if (/activation|gesture/i.test(msg)) return;
    if (++fails >= 3) {
      broken = true;
      tell();
    }
  };

  const go = () => {
    // 文字の欄に入ったまま(打っている途中)なら入らない。検索の結果を押して曲を開いたときは、もう欄が無いので入る
    if (!ok() || typing() || performance.now() - fileAt < 1000) return;
    tryAt = performance.now();
    y0 = window.scrollY;
    try {
      request.call(root)?.catch?.(failed);
    } catch (e) {
      failed(e);
    }
  };

  // 画面の部品が知らせを止めても届くように、先に受け取る(capture)。入るのは、押したものの動き(曲を流すなど)が済んだあと
  window.addEventListener(
    'click',
    (e) => {
      const t = e.target;
      if (t?.type === 'file') {
        fileAt = performance.now(); // ファイル選びの画面が出るところなので、じゃましない
        return;
      }
      if (!ok() || t?.closest?.(SKIP) || t?.closest?.('label')?.querySelector('input[type=file]')) return;
      setTimeout(go, 0);
    },
    true,
  );

  const early = { passive: true, capture: true };
  window.addEventListener('touchstart', (e) => Object.assign(touch, { at: performance.now(), y: e.touches[0]?.clientY ?? 0, dy: 0 }), early);
  window.addEventListener(
    'touchmove',
    (e) => {
      touch.at = performance.now();
      touch.dy = Math.max(touch.dy, (e.touches[0]?.clientY ?? 0) - touch.y);
    },
    early,
  );
  document.addEventListener('visibilitychange', () => {
    hiddenAt = performance.now();
  });
  window.addEventListener('hashchange', () => {
    resting = false;
  });

  const keepPlace = () => {
    const y = y0;
    const at = location.hash;
    setTimeout(() => location.hash === at && Math.abs(window.scrollY - y) > 2 && window.scrollTo(0, y), 60);
  };

  let on = false;
  const onChange = () => {
    if (!!current() === on) return;
    on = !on;
    root.classList.toggle('is-full', on);
    keepPlace();
    if (on) {
      fails = 0;
      tryAt = 0;
      setTimeout(() => note({ step: 'in' }), 1200);
      if ((getPrefs().fullHint || 0) < 1) {
        setPrefs({ fullHint: 1 });
        toast('バーを消しました。左上の × を押すか、下へ速くなぞると戻ります', { ms: 5000 });
      }
    } else {
      const now = performance.now();
      const how =
        why || (typing() ? 'type' : document.visibilityState !== 'visible' || now - hiddenAt < 2500 ? 'away' : now - touch.at < 1500 && touch.dy > 25 ? 'swipe' : 'close');
      why = null;
      note({ step: 'out', how });
      if (how === 'close') {
        resting = true;
        toast('バーを出しました。別の画面へ移ってから押すと、また消えます', { ms: 4500 });
      } else if (how === 'swipe' && (getPrefs().fullSwipeHint || 0) < 2) {
        setPrefs({ fullSwipeHint: (getPrefs().fullSwipeHint || 0) + 1 });
        toast('下へ速くなぞると、バーが戻ります。画面を1回押すと、また消えます', { ms: 4500 });
      }
    }
    tell();
  };
  // 出る直前の一覧の位置
  window.addEventListener('scroll', () => on && (y0 = window.scrollY), { passive: true });
  for (const p of ['', 'webkit']) {
    document.addEventListener(p + 'fullscreenchange', onChange);
    document.addEventListener(p + 'fullscreenerror', () => setTimeout(() => failed('error'), 0));
  }
}

if (HAS_FULL) start();
