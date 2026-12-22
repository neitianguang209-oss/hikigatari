// iPhone の Safari・Chrome のタブで開いているとき、曲の画面で下のバー(アドレス欄と ボタンの列)を縮める。
//
// Safari のバーは「ページそのもの」を指で上へなぞったときに縮む。曲の画面は、画面いっぱいの枠の中で譜面だけが動く作りなので、
// いくらなぞっても縮まなかった。そこで、バーが出ているあいだだけ譜面の枠の動きを止め、指の動きをページそのものに受けさせて、
// 動いた分をそのまま譜面に写す(見た目はふつうに譜面が動く)。縮んだら、いつもの「枠の中で動く」に戻す。
// こうすると、縮んだあとは譜面を戻してもページは動かないので、バーが出てこない(バーを押すと元に戻り、次になぞったときまた縮む)。
// バーを丸ごと消せる端末(全画面の仕組みがある iPad と、機能フラグをオンにした iPhone)では fullscreen.js が働き、こちらは休む。
// 縮んだかどうかは、画面の高さ(innerHeight)が増えたかで見分ける。実機での値は hikigatari_premtest に from:'bar' で残す
import { useLayoutEffect } from 'react';
import { HOST } from '../lib/host.js';
import { getPrefs, setPrefs } from '../lib/prefs.js';
import { openedIn, reportPremium } from './premium.js';
import { useFull } from './fullscreen.js';
import { toast } from './common.js';

const START = 300; // ページの、はじめの位置(下へなぞったとき=譜面を戻すときのための余裕。いちばん上だと「引っぱって読み直し」になる)
const GREW = 20; // これだけ高さが変わったら、バーが縮んだ・戻ったとみなす
const TRIES = 3; // なぞっても縮まない開き方(バーが無い・もう縮めてあるなど)では、この回数であきらめて、いつもの作りにする
const PHONE = /iPhone|iPod/.test(navigator.userAgent);
export const CAN_SLIM = PHONE && !HOST && (openedIn() === 'safari' || openedIn() === 'chrome');

let probe = null;
// s: バーが出ているときの画面の高さ / l: 縮んだときの高さ / b: 下の安全な余白 / now: いまの高さ
function sizes() {
  if (!probe) {
    probe = document.createElement('div');
    probe.className = 'slim-probe';
    probe.innerHTML = '<i class="is-s"></i><i class="is-l"></i><i class="is-b"></i>';
    document.body.appendChild(probe);
  }
  const [s, l, b] = [...probe.children].map((e) => e.offsetHeight);
  return { s, l, b, now: window.innerHeight };
}

let reported = false;

export function useSlimBar(scrollRef) {
  const { works: full } = useFull();
  // 画面を抜けるときの後片づけを、ブラウザが前の画面の位置を戻すより先に済ませたいので useLayoutEffect
  useLayoutEffect(() => {
    if (!CAN_SLIM || full) return;
    const root = document.documentElement;
    let armed = false;
    let touching = false;
    let last = START;
    let low = 0; // バーが出ているときの高さ
    let high = 0; // 縮んだときの高さ
    let tries = 0;
    let idle = 0;
    let back = 0;
    let wide = window.innerWidth;
    const first = sizes();

    // もう縮んでいるか(前の画面で縮んだまま来た、「ツールバーを非表示」にしてあるなど)
    const slimNow = () => {
      const z = sizes();
      return (low > 0 && z.now - low > GREW) || (z.l - z.s > GREW && z.now >= z.l - 12);
    };
    const recentre = () => {
      last = START;
      window.scrollTo(0, START);
    };
    const arm = () => {
      armed = true;
      low = window.innerHeight;
      root.classList.add('slim-armed');
      recentre();
    };
    const disarm = (slim) => {
      armed = false;
      high = slim ? window.innerHeight : 0;
      root.classList.remove('slim-armed');
      if (!reported) {
        reported = true;
        reportPremium({ from: 'bar', slim, tries, before: first, after: sizes(), fs: !!root.requestFullscreen });
      }
    };
    // 指が離れて動きも止まってから、いつもの作りに戻すか決める(なぞっている途中で切り替えると、譜面が引っかかる)
    const settle = () => {
      if (!armed || touching) return;
      if (slimNow()) return disarm(true);
      if (last - START > 60 && ++tries >= TRIES) return disarm(false);
      recentre();
    };
    const later = () => {
      clearTimeout(idle);
      idle = setTimeout(settle, 180);
    };
    const onScroll = () => {
      const y = window.scrollY;
      const d = y - last;
      last = y;
      if (!armed || !d) return;
      // 下から出る小さな画面を開いているときは、うしろの譜面を動かさない
      const el = scrollRef.current;
      if (el && !document.querySelector('[aria-modal="true"]')) {
        el.scrollTop += d;
        // 動いたことをその場で伝える(ブラウザからの知らせは次のコマになり、その前に自動スクロールが元の位置へ書き戻してしまう)
        el.dispatchEvent(new Event('scroll'));
      }
      later();
    };
    const onDown = () => {
      touching = true;
    };
    const onUp = (e) => {
      touching = e.touches.length > 0;
      if (!touching) later();
    };
    // バーを押すなどして元の大きさに戻った → 次になぞったとき、また縮むように
    const onResize = () => {
      clearTimeout(back);
      back = setTimeout(() => {
        if (window.innerWidth !== wide) {
          // 向きを変えた: 高さの物差しが変わるので、はじめから
          wide = window.innerWidth;
          low = high = tries = 0;
          if (!slimNow()) arm();
          else disarm(true);
        } else if (armed) settle();
        else if (high && high - window.innerHeight > GREW) arm();
      }, 350);
    };

    root.classList.add('slimbar');
    if (slimNow()) disarm(true);
    else arm();
    window.addEventListener('scroll', onScroll, { passive: true });
    // 画面の部品が触った知らせを途中で止めても届くように、先に受け取る(capture)
    const early = { passive: true, capture: true };
    window.addEventListener('touchstart', onDown, early);
    window.addEventListener('touchend', onUp, early);
    window.addEventListener('touchcancel', onUp, early);
    window.addEventListener('resize', onResize);

    // やり方の一言は、はじめの2回だけ
    let hint = 0;
    if (armed && (getPrefs().slimHint || 0) < 2)
      hint = setTimeout(() => {
        if (!armed) return;
        setPrefs({ slimHint: (getPrefs().slimHint || 0) + 1 });
        toast('譜面を上へなぞると、下のバーが縮みます（丸ごと消す方法は 設定 にあります）', { ms: 5000 });
      }, 1500);

    return () => {
      clearTimeout(idle);
      clearTimeout(back);
      clearTimeout(hint);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('touchstart', onDown, early);
      window.removeEventListener('touchend', onUp, early);
      window.removeEventListener('touchcancel', onUp, early);
      window.removeEventListener('resize', onResize);
      root.classList.remove('slimbar', 'slim-armed');
      window.scrollTo(0, 0);
    };
  }, [full]);
}
