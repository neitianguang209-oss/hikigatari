// YouTube のページ(m.youtube.com / www.youtube.com)の下半分に、ひきがたりを出しているときのつなぎ役。
//
// iPhone・iPad では、ひきがたりに埋め込んだ YouTube に自分のログイン(Premium)が届かないことがある
// (Safari が、よそのサイトの中の youtube.com に Cookie を渡さないため)。
// そこで逆に、YouTube のページそのもの(自分のログインで Premium が確実に効く)を開き、
// その下に Userscripts(Safari の機能拡張)の台本 hikigatari-yt.user.js が、ひきがたりを枠(iframe)で出す。
// 譜面で歌詞やコードを押すと、ここから台本に「この秒へ」と頼み、台本が上の YouTube の動画を動かす。
//
// やりとりは台本からもらう専用の通り道(MessageChannel)だけを使う。
// この枠の保存場所は YouTube のページごとに分かれていて消えることもあるので、端末の鍵は台本にも控えてもらい、開くたびに戻す。
// 鍵の読み込み(api.js・store.js)より先に、台本からのあいさつを待つ(このファイルを api.js の先頭で読み込む)。

const YT_ORIGIN = /^https:\/\/(m|www)\.youtube\.com$/;
const KEY = 'hk.key';

export const HOST = (() => {
  try {
    return new URLSearchParams(location.search).get('host') === 'yt' && window.top !== window;
  } catch {
    return false;
  }
})();

let port = null;
const subs = new Set();
let last = null; // 台本から最後に届いた知らせ

export let hostHello = null; // { vid, v: 台本の版, origin: 上のページの住所 }

if (HOST) {
  document.documentElement.classList.add('is-host');
  await new Promise((resolve) => {
    // 台本が古い・入っていないときでも、アプリは開く(動画は動かせない)
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      resolve();
    }, 3000);
    window.addEventListener('message', (e) => {
      if (!YT_ORIGIN.test(e.origin) || e.source !== window.parent || e.data?.hk !== 'hello' || !e.ports?.[0]) return;
      // 開き直し(台本が新しい通り道をくれた)にも対応する
      try {
        port?.close();
      } catch {}
      port = e.ports[0];
      port.onmessage = (ev) => {
        last = ev.data;
        subs.forEach((f) => f(ev.data));
      };
      hostHello = { vid: e.data.vid || null, v: e.data.v || '', origin: e.origin };
      try {
        const k = typeof e.data.key === 'string' ? e.data.key : '';
        if (k && !localStorage.getItem(KEY)) {
          localStorage.setItem(KEY, k);
          // あいさつが遅れて、鍵なしで開き始めてしまった → 鍵を入れたので開き直す(はじめの画面のままにしない)
          if (late) {
            location.reload();
            return;
          }
        }
        // 台本に控えが無く、ここにはある → 控えてもらう
        else if (!k && localStorage.getItem(KEY)) port.postMessage({ t: 'key', key: localStorage.getItem(KEY) });
      } catch {}
      // いま開いている場所(#/song/…)を台本に覚えてもらう。YouTube のページを開き直したとき、同じ場所で開き直すため
      port.postMessage({ t: 'route', hash: location.hash });
      clearTimeout(timer);
      resolve();
      subs.forEach((f) => f({ t: 'hello' }));
    });
    window.addEventListener('hashchange', () => port?.postMessage({ t: 'route', hash: location.hash }));
    // 台本に「用意できた」と知らせる(台本はこれを聞いてから通り道を渡す)
    window.parent.postMessage({ hk: 'ready' }, '*');
  });
}

export const hostOn = () => !!port;
export const hostLast = () => last;
// 動画を動かす頼みごと(play など)は、台本 1.1.0 からは window.postMessage で送る。
// iPhone・iPad は「押した操作のあと」でないと音を出させてくれず、その「押した」が相手に伝わるのは
// window.postMessage だけで、専用の通り道(MessageChannel)では伝わらない(WebKit のソース LocalDOMWindow.cpp で確認)。
// 送り先は、あいさつをくれた YouTube のページだけ(ほかの住所のページには届かない)
const CMDS = new Set(['play', 'pause', 'seek', 'rate', 'load']);
const viaWindow = () => {
  const [a, b] = String(hostHello?.v || '').split('.').map(Number);
  return a > 1 || (a === 1 && b >= 1);
};
export function hostSend(msg) {
  try {
    if (CMDS.has(msg.t) && port && viaWindow()) {
      // tap: いま「押した操作」の直後か(台本は、これが本当のときだけ、消えている音を出す。くり返しで戻るときなどは音に触らない)
      const ua = navigator.userActivation;
      window.parent.postMessage({ hk: 'cmd', m: { ...msg, tap: ua ? ua.isActive : msg.t === 'play' } }, hostHello.origin);
    }
    else port?.postMessage(msg);
  } catch {}
}
export function onHost(f) {
  subs.add(f);
  return () => subs.delete(f);
}
// 端末の鍵が入った・変わったとき、台本にも控えてもらう(api.js の deviceKey.set から呼ぶ)
export function hostSaveKey(key) {
  if (HOST) hostSend({ t: 'key', key: key || '' });
}
