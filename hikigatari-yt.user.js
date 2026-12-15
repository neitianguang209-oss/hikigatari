// ==UserScript==
// @name         ひきがたり × YouTube
// @namespace    https://neitianguang209-oss.github.io/hikigatari/
// @version      1.0.1
// @description  YouTube のページ(自分のログインなので Premium なら広告なし)の下に、ひきがたりの譜面を出す。歌詞やコードを押すと、上の動画がそこへ飛ぶ。
// @author       ひきがたり
// @match        https://m.youtube.com/*
// @match        https://www.youtube.com/*
// @run-at       document-start
// @noframes
// @inject-into  content
// @grant        GM.getValue
// @grant        GM.setValue
// @updateURL    https://neitianguang209-oss.github.io/hikigatari/hikigatari-yt.user.js
// @downloadURL  https://neitianguang209-oss.github.io/hikigatari/hikigatari-yt.user.js
// ==/UserScript==

// 使い方: ひきがたりの曲の画面 →「曲と合わせる」→「YouTube Premium（広告なし）」→「YouTube のページで弾く」。
// その YouTube のページ(…/watch?v=動画#hk=/song/曲)を開くと、この台本が下半分にひきがたりを出す。
// この台本がするのは、上の動画の「再生・一時停止・位置・速さ」を、ひきがたりに頼まれたとおりに動かすことと、
// 再生位置をひきがたりに知らせることだけ。広告には触らない(広告が流れているあいだは、位置も速さも変えない。
// Premium なら、もともと広告は出ない)。
// 端末の鍵(合言葉で入ったときにもらう鍵)は、この台本の保存場所にも控える(下の枠の保存場所は消えることがあるため)。

(function () {
  'use strict';
  if (window.top !== window) return;

  const VERSION = '1.0.1';
  const APP = 'https://neitianguang209-oss.github.io/hikigatari/';
  const APP_ORIGIN = new URL(APP).origin;
  const SS_ROUTE = 'hk.route'; // このタブで、下の枠に出しているひきがたりの場所(#/song/…)
  const SS_OPEN = 'hk.open'; // '1' 出す / '0' 閉じた / 'min' しまった

  const ss = {
    get: (k) => {
      try {
        return sessionStorage.getItem(k);
      } catch (e) {
        return null;
      }
    },
    set: (k, v) => {
      try {
        if (v == null) sessionStorage.removeItem(k);
        else sessionStorage.setItem(k, v);
      } catch (e) {}
    },
  };

  // ひきがたりから開かれた(#hk=/song/…)→ このタブで覚えておく。YouTube が住所の # を消すことがあるので、いちばん最初に読む
  (function takeHash() {
    const m = location.hash.match(/[#&]hk=([^&]+)/);
    if (!m) return;
    let route = '';
    try {
      route = decodeURIComponent(m[1]);
    } catch (e) {
      return;
    }
    if (!/^\/[\w\-/%.~:@!$'()*+,;=]*$/.test(route)) return;
    ss.set(SS_ROUTE, '#' + route);
    ss.set(SS_OPEN, '1');
  })();

  const vidNow = () => {
    if (location.pathname !== '/watch') return null;
    return new URLSearchParams(location.search).get('v');
  };
  const playerEl = () => document.querySelector('#movie_player') || document.querySelector('.html5-video-player');
  const videoEl = () => document.querySelector('#movie_player video') || document.querySelector('.html5-video-player video') || document.querySelector('video');
  // 広告が流れているか(読むだけ)
  const adNow = () => {
    const p = playerEl();
    return !!(p && p.classList.contains('ad-showing'));
  };

  let wrap = null;
  let frame = null;
  let pill = null;
  let port = null;
  let tickTimer = 0;
  let wantRate = null; // ひきがたりで選んだ速さ(YouTube のプレーヤーが元に戻すことがあるので、ずれたらかけ直す)
  let rateVid = null; // その速さを頼まれた動画(別の動画に移ったら、速さは YouTube に任せる)

  // 選んだ速さをやめる(閉じた・つなぎ直した・別の動画に移ったとき)。こちらで変えた速さだけ 1 に戻す
  function dropRate() {
    if (!wantRate) return;
    const v = videoEl();
    if (v && !adNow() && Math.abs(v.playbackRate - wantRate) < 0.01) v.playbackRate = 1;
    wantRate = null;
    rateVid = null;
  }

  // ---------------------------------------------------------------- ひきがたりとのやりとり

  function tick() {
    if (!port) return;
    const v = videoEl();
    const ad = adNow();
    if (wantRate && rateVid !== vidNow()) dropRate();
    // 速さのかけ直しは本編だけ。広告に、こちらで選んだ速さが残っていたら、ふつうの速さ(1)に戻す
    if (v && wantRate && !ad && Math.abs(v.playbackRate - wantRate) > 0.01) v.playbackRate = wantRate;
    else if (v && wantRate && ad && Math.abs(v.playbackRate - wantRate) < 0.01) v.playbackRate = 1;
    try {
      port.postMessage({
        t: 'tick',
        vid: vidNow(),
        time: v ? v.currentTime : 0,
        dur: v && isFinite(v.duration) ? v.duration : 0,
        paused: v ? v.paused : true,
        ended: v ? v.ended : false,
        rate: v ? v.playbackRate : 1,
        ready: !!v && v.readyState >= 1,
        // 広告のあいだは譜面を進めないため(読むだけ。広告には触らない)
        ad,
        title: document.title.replace(/\s*-\s*YouTube\s*$/, ''),
      });
    } catch (e) {}
  }

  function onCmd(e) {
    const m = e.data || {};
    const v = videoEl();
    // 再生・位置・速さは、ひきがたりの曲の動画が上に出ているときだけ(YouTube が次の動画へ進んだあとなどは動かさない)
    if ((m.t === 'play' || m.t === 'pause' || m.t === 'seek' || m.t === 'rate') && m.vid && m.vid !== vidNow()) return;
    switch (m.t) {
      case 'play':
        if (v) {
          const r = v.play();
          if (r && r.catch) r.catch(() => {});
        }
        break;
      case 'pause':
        if (v) v.pause();
        break;
      case 'seek':
        // 広告のあいだは位置を変えない(広告を飛ばすことになるため)。ひきがたりが頼んだ場所を覚えていて、本編に戻ってから頼み直す
        if (v && isFinite(m.s) && !adNow()) v.currentTime = Math.max(0, Number(m.s));
        break;
      case 'rate':
        if (Number(m.x) > 0) {
          if (Number(m.x) === 1) dropRate();
          else {
            wantRate = Number(m.x);
            rateVid = vidNow();
          }
          // 広告のあいだは変えない(本編に戻ったら tick がかける)
          if (v && !adNow()) v.playbackRate = Number(m.x);
        }
        break;
      case 'load':
        // 曲の動画に替える(ページごと開き直す。下の枠は、覚えておいた場所で開き直す)
        if (typeof m.id === 'string' && /^[\w-]{6,20}$/.test(m.id) && m.id !== vidNow()) location.assign('/watch?v=' + encodeURIComponent(m.id));
        break;
      case 'route':
        if (typeof m.hash === 'string' && m.hash.length < 400) ss.set(SS_ROUTE, m.hash || '#/');
        break;
      case 'key':
        if (typeof m.key === 'string' && m.key.length < 300) GM.setValue('hkKey', m.key);
        break;
    }
    setTimeout(tick, 60);
  }

  async function hello() {
    if (!frame || !frame.contentWindow) return;
    const ch = new MessageChannel();
    try {
      if (port) port.close();
    } catch (e) {}
    port = ch.port1;
    port.onmessage = onCmd;
    dropRate(); // ひきがたりを開き直した → 速さは 1 から(ひきがたりの速さのボタンも 1 から始まる)
    let key = '';
    try {
      key = (await GM.getValue('hkKey', '')) || '';
    } catch (e) {}
    frame.contentWindow.postMessage({ hk: 'hello', key, vid: vidNow(), v: VERSION }, APP_ORIGIN, [ch.port2]);
    clearInterval(tickTimer);
    tickTimer = setInterval(tick, 250);
    tick();
  }

  window.addEventListener('message', (e) => {
    if (!frame || e.source !== frame.contentWindow || e.origin !== APP_ORIGIN) return;
    if (e.data && e.data.hk === 'ready') hello();
  });

  // ---------------------------------------------------------------- 下の枠

  const BAR = 30;
  function css(el, o) {
    for (const k in o) el.style.setProperty(k, o[k], 'important');
  }
  function button(label, title, fn) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.setAttribute('aria-label', title);
    css(b, { all: 'unset', cursor: 'pointer', padding: '0 10px', height: BAR + 'px', 'line-height': BAR + 'px', font: '600 13px -apple-system, system-ui, sans-serif', color: '#fff' });
    b.addEventListener('click', fn);
    return b;
  }

  function mount() {
    if (wrap) return;
    const route = ss.get(SS_ROUTE) || '#/';
    wrap = document.createElement('div');
    wrap.id = 'hk-panel';
    css(wrap, {
      position: 'fixed',
      left: '0',
      right: '0',
      bottom: '0',
      'z-index': '2147483600',
      display: 'flex',
      'flex-direction': 'column',
      background: '#1d1d20',
      'box-shadow': '0 -6px 24px rgba(0,0,0,.35)',
      'border-radius': '14px 14px 0 0',
      overflow: 'hidden',
      'padding-bottom': 'env(safe-area-inset-bottom)',
    });
    const bar = document.createElement('div');
    css(bar, { display: 'flex', 'align-items': 'center', height: BAR + 'px', 'flex-shrink': '0', background: '#1d1d20', color: '#fff' });
    const name = document.createElement('span');
    name.textContent = 'ひきがたり';
    css(name, { flex: '1', padding: '0 12px', font: '700 12px -apple-system, system-ui, sans-serif', color: '#f5c08a', 'letter-spacing': '.04em' });
    bar.append(name, button('しまう ▾', '譜面をしまう（下に細く残す）', () => setOpen('min')), button('×', '譜面を閉じる', () => setOpen('0')));
    frame = document.createElement('iframe');
    frame.src = APP + '?host=yt' + route;
    frame.title = 'ひきがたり';
    frame.setAttribute('allow', 'autoplay; clipboard-read; clipboard-write; microphone; screen-wake-lock; fullscreen');
    css(frame, { flex: '1', width: '100%', border: '0', background: '#FBF8F3', display: 'block' });
    wrap.append(bar, frame);
    document.body.appendChild(wrap);
    place();
  }

  // 小さな丸ボタン(しまった・閉じたとき)
  function showPill(show) {
    if (!pill) {
      pill = button('ひきがたり ▴', '譜面を出す', () => setOpen('1'));
      css(pill, { position: 'fixed', right: '12px', bottom: 'calc(16px + env(safe-area-inset-bottom))', 'z-index': '2147483600', background: '#1d1d20', 'border-radius': '999px', 'box-shadow': '0 4px 14px rgba(0,0,0,.35)', padding: '0 14px' });
      document.body.appendChild(pill);
    }
    css(pill, { display: show ? 'block' : 'none' });
  }

  function setOpen(v) {
    ss.set(SS_OPEN, v);
    if (v === '0') {
      // 閉じるときは止めて、選んだ速さもやめる(音だけ流れ続けたり、ほかの動画まで速さが変わったりしないように)
      if (port) {
        const el = videoEl();
        if (el) el.pause();
      }
      dropRate();
      clearInterval(tickTimer);
    }
    place();
  }

  // 上の動画の下(横長の画面で右があいていれば、動画の右)に置く
  function place() {
    const open = ss.get(SS_OPEN);
    const onWatch = !!vidNow();
    if (!wrap) return;
    if (!onWatch || open !== '1') {
      css(wrap, { display: 'none' });
      showPill(onWatch && open === 'min');
      return;
    }
    showPill(false);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const p = playerEl();
    let r = p ? p.getBoundingClientRect() : null;
    if (!r || r.height < 60 || r.bottom <= 0) r = { top: 0, bottom: Math.round((vw * 9) / 16) + 48, left: 0, right: vw };
    if (vw > vh && vw - r.right >= 300) {
      css(wrap, { display: 'flex', top: Math.max(0, Math.round(r.top)) + 'px', left: Math.round(r.right + 8) + 'px', right: '0', bottom: '0', 'border-radius': '14px 0 0 0' });
    } else {
      const top = Math.round(Math.min(Math.max(r.bottom, 64), vh * 0.62));
      css(wrap, { display: 'flex', top: top + 'px', left: '0', right: '0', bottom: '0', 'border-radius': '14px 14px 0 0' });
    }
  }

  // ---------------------------------------------------------------- 見張り(YouTube はページを開き直さずに中身を入れ替えるので、ときどき見る)

  function watch() {
    if (!document.body) return;
    if (!ss.get(SS_ROUTE)) return; // ひきがたりから開いたタブだけ
    if (!wrap && vidNow()) mount();
    place();
  }

  function start() {
    watch();
    setInterval(watch, 700);
    window.addEventListener('resize', place);
    window.addEventListener('orientationchange', () => setTimeout(place, 300));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
