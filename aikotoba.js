/* 自作アプリ共通の合言葉ログイン(どのアプリにも同じ中身のファイルを置く。正本は tools/aikotoba/aikotoba.js)
 *
 * - 合言葉は端末に残さない。サーバーの窓口 app_login に1回だけ送り、通ったら「この端末だけの長い鍵」をもらって
 *   localStorage['jibun-note:key'] に入れる。各アプリはこれまでどおり、その鍵でサーバーとやりとりする。
 * - まちがいが5回続くと15分、1日20回でその日は、サーバー側で止まる。
 * - 合言葉入りのリンク(…#k=鍵)を貼ったときは、その鍵をそのまま使う。
 *
 * 使い方: <script src="aikotoba.js"></script> を先に読み込み、
 *   Aikotoba.get()                 いまの鍵(なければ '')
 *   await Aikotoba.ask({ app, reason, wrong })  共通の入力画面を出す → 鍵 / null(あとで)
 *   Aikotoba.clear()               この端末の鍵を消す
 *   window の 'aikotoba' イベント   鍵が入ったとき(detail.key)
 *   await Aikotoba.relogin()       入力画面を出し、入れたら読み込み直す
 *
 * script タグの指定: data-app(端末一覧に出る名前) / data-auto(鍵がない端末では開いたときに画面を出す)
 *   data-off(合言葉で入れたときに消す、そのアプリの古い印。カンマ区切り)
 * どのアプリでも、サーバーが「その鍵は使えない(bad key)」と返したら、この画面を出す。
 */
(function () {
  'use strict';
  if (window.Aikotoba) return;
  var SB = 'https://gzayrjlhruhvklsidraw.supabase.co';
  var PK = 'sb_publishable_-sNQxpwsU7JxhPF9S2vn5A_-CCTqQZL';
  var STORE = 'jibun-note:key';
  var ME = document.currentScript;
  var CONF = {
    app: (ME && ME.getAttribute('data-app')) || '',
    auto: !!(ME && ME.hasAttribute('data-auto')),
    off: ((ME && ME.getAttribute('data-off')) || '').split(',').filter(Boolean)
  };
  function dropOld() { CONF.off.forEach(function (k) { try { localStorage.removeItem(k); } catch (e) { /* 消せない環境 */ } }); }

  function get() { try { return localStorage.getItem(STORE) || ''; } catch (e) { return ''; } }
  function set(v) {
    try { v ? localStorage.setItem(STORE, v) : localStorage.removeItem(STORE); } catch (e) { /* 保存できない環境 */ }
    if (v) { try { window.dispatchEvent(new CustomEvent('aikotoba', { detail: { key: v } })); } catch (e) { /* 古い端末 */ } }
  }
  function clear() { set(''); }

  // リンクを丸ごと貼った・鍵そのものを貼ったときは、その鍵を取り出す
  function keyFromText(t) {
    var m = String(t || '').match(/[#&?]k=([^&\s]+)/);
    if (m) { try { return decodeURIComponent(m[1]); } catch (e) { return m[1]; } }
    if (/^[0-9a-f]{64}$/i.test(String(t || '').trim())) return String(t).trim();
    return '';
  }

  function deviceName(app) {
    var u = navigator.userAgent || '';
    var d = /iPad/.test(u) || (/Macintosh/.test(u) && navigator.maxTouchPoints > 1) ? 'iPad'
      : /iPhone/.test(u) ? 'iPhone' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac/.test(u) ? 'Mac' : 'ブラウザ';
    var b = /Edg\//.test(u) ? 'Edge' : /Brave/.test(u) ? 'Brave' : /CriOS|Chrome\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : '';
    var pwa = false;
    try { pwa = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true; } catch (e) { /* 判定できない */ }
    return d + '・' + (app || document.title || 'アプリ') + (pwa ? '(ホーム画面)' : b ? '(' + b + ')' : '');
  }

  // 合言葉を送って鍵をもらう → { key } / { error: 'bad', left } / { error: 'locked', until } / { error: 'net' }
  function login(pass, app) {
    var linked = keyFromText(pass);
    if (linked) { dropOld(); set(linked); return Promise.resolve({ key: linked }); }
    return fetch(SB + '/rest/v1/rpc/app_login', {
      method: 'POST',
      headers: { apikey: PK, Authorization: 'Bearer ' + PK, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_pass: String(pass || ''), p_device: deviceName(app) })
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (x) {
        var j = x.j || {};
        if (x.ok && j.ok && j.token) { dropOld(); set(j.token); return { key: j.token }; }
        if (j.error === 'locked') return { error: 'locked', until: j.until };
        if (j.error === 'bad') return { error: 'bad', left: j.left };
        return { error: 'net' };
      })
      .catch(function () { return { error: 'net' }; });
  }

  function hhmm(iso) {
    try {
      var d = new Date(iso), now = new Date();
      var t = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
      return d.toDateString() === now.toDateString() ? t : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + t;
    } catch (e) { return 'しばらくあと'; }
  }

  var CSS = '' +
    '.akt-bg{position:fixed;inset:0;z-index:2147483000;background:rgba(40,32,24,.45);display:flex;align-items:center;justify-content:center;padding:20px;' +
    'font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Hiragino Kaku Gothic ProN","Yu Gothic UI","Meiryo",sans-serif;-webkit-text-size-adjust:100%}' +
    '.akt-box{background:#fbf8f2;color:#2b2620;width:100%;max-width:340px;border-radius:16px;padding:22px 20px 18px;box-shadow:0 12px 40px rgba(0,0,0,.25);box-sizing:border-box}' +
    '.akt-box h2{margin:0 0 6px;font-size:18px;font-weight:700;letter-spacing:.02em}' +
    '.akt-box p{margin:0 0 12px;font-size:13px;line-height:1.6;color:#6b6258}' +
    '.akt-in{display:block;width:100%;box-sizing:border-box;font-size:17px;padding:11px 12px;border:1.5px solid #d8cfc2;border-radius:10px;background:#fff;color:#2b2620;outline:none}' +
    '.akt-in:focus{border-color:#a9553f}' +
    '.akt-show{display:flex;align-items:center;gap:6px;margin:8px 0 0;font-size:12px;color:#6b6258}' +
    '.akt-err{min-height:1.2em;margin:8px 0 0;font-size:13px;color:#b23a2a;line-height:1.5}' +
    '.akt-row{display:flex;gap:8px;margin-top:14px}' +
    '.akt-row button{flex:1;font-size:15px;padding:11px 0;border-radius:10px;border:0;cursor:pointer;font-family:inherit}' +
    '.akt-later{background:#ece5da;color:#4d453c}' +
    '.akt-go{background:#a9553f;color:#fff;font-weight:700}' +
    '.akt-go[disabled]{opacity:.6}' +
    '.akt-fine{margin:12px 0 0 !important;font-size:11.5px !important;color:#8b8277 !important}' +
    '@media (prefers-color-scheme:dark){.akt-box{background:#2a2622;color:#eee7dc}.akt-box p{color:#b9afa2}' +
    '.akt-in{background:#1f1c19;color:#eee7dc;border-color:#4a433b}.akt-later{background:#3a342e;color:#ddd3c6}.akt-show{color:#b9afa2}.akt-err{color:#f08c78}}';

  var open = null;

  // 共通の入力画面。opts: { app: 'アプリ名', reason: '説明', wrong: true(前の鍵が通らなかった), cancel: false(あとでを出さない) }
  var appAsked = false;   // アプリ自身が画面を出した(そのときは入れたあと読み込み直さない)
  function ask(opts) {
    opts = opts || {};
    if (!opts._auto) appAsked = true;
    if (open) return open;
    open = new Promise(function (resolve) {
      if (!document.getElementById('akt-css')) {
        var st = document.createElement('style'); st.id = 'akt-css'; st.textContent = CSS; document.head.appendChild(st);
      }
      var bg = document.createElement('div');
      bg.className = 'akt-bg';
      bg.setAttribute('role', 'dialog');
      bg.setAttribute('aria-modal', 'true');
      bg.innerHTML = '<form class="akt-box" autocomplete="on">' +
        '<h2>合言葉</h2>' +
        '<p class="akt-msg"></p>' +
        '<input type="text" name="username" autocomplete="username" value="hikaru-apps" style="display:none" aria-hidden="true" tabindex="-1">' +
        '<input class="akt-in" type="password" name="password" autocomplete="current-password" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="go" aria-label="合言葉">' +
        '<label class="akt-show"><input type="checkbox"> 入れた文字を見る</label>' +
        '<div class="akt-err" aria-live="polite"></div>' +
        '<div class="akt-row">' + (opts.cancel === false ? '' : '<button type="button" class="akt-later">あとで</button>') +
        '<button type="submit" class="akt-go">入る</button></div>' +
        '<p class="akt-fine">どのアプリも同じ合言葉です。この端末で1回入れると覚えておきます。まちがいが5回続くと15分止まります。</p>' +
        '</form>';
      var msg = bg.querySelector('.akt-msg'), inp = bg.querySelector('.akt-in'), err = bg.querySelector('.akt-err');
      var go = bg.querySelector('.akt-go'), later = bg.querySelector('.akt-later');
      msg.textContent = (opts.wrong ? 'この端末の合言葉が古くなっています。新しい合言葉を入れてください。' : '') + (opts.reason || (opts.wrong ? '' : 'クラウドのデータを読み書きするのに使います。'));
      bg.querySelector('.akt-show input').addEventListener('change', function (e) { inp.type = e.target.checked ? 'text' : 'password'; });
      function done(v) {
        if (bg.parentNode) bg.parentNode.removeChild(bg);
        open = null;
        resolve(v);
      }
      if (later) later.addEventListener('click', function () { done(null); });
      bg.querySelector('form').addEventListener('submit', function (e) {
        e.preventDefault();
        var v = inp.value.trim();
        if (!v) { err.textContent = '合言葉を入れてください。'; inp.focus(); return; }
        go.disabled = true; go.textContent = '確かめています…'; err.textContent = '';
        login(v, opts.app || CONF.app).then(function (r) {
          go.disabled = false; go.textContent = '入る';
          if (r.key) return done(r.key);
          inp.select();
          if (r.error === 'bad') err.textContent = '合言葉がちがいます。' + (r.left > 0 && r.left < 5 ? '(あと' + r.left + '回まちがえると15分止まります)' : '');
          else if (r.error === 'locked') err.textContent = 'まちがいが続いたので止めています。' + hhmm(r.until) + ' からもう一度どうぞ。';
          else err.textContent = 'つながりませんでした。電波を確かめて、もう一度どうぞ。';
        });
      });
      document.body.appendChild(bg);
      setTimeout(function () { try { inp.focus(); } catch (e) { /* 古い端末 */ } }, 50);
    });
    return open;
  }

  // 合言葉入りリンク(#k=…)で開いたら覚えて、アドレス欄から消す
  function takeFromUrl() {
    var m = location.hash.match(/[#&]k=([^&]+)/);
    if (!m) return false;
    try { set(decodeURIComponent(m[1])); } catch (e) { set(m[1]); }
    var rest = location.hash.replace(/[#&]k=[^&]+/, '').replace(/^#&/, '#');
    try { history.replaceState(null, '', location.pathname + location.search + (rest === '#' ? '' : rest)); } catch (e) { /* 古い端末 */ }
    return true;
  }

  // 登録した端末の一覧・取り消し・合言葉の変更
  function devices(action, args) {
    return fetch(SB + '/rest/v1/rpc/app_devices', {
      method: 'POST',
      headers: { apikey: PK, Authorization: 'Bearer ' + PK, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_key: get(), p_action: action, p_args: args || {} })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (!r.ok) throw new Error(/bad key/.test(j.message || '') ? 'bad key' : /old pass/.test(j.message || '') ? 'old pass' : (j.message || 'error'));
        return j;
      });
    });
  }

  function relogin(opts) {
    return ask(opts).then(function (k) { if (k) location.reload(); return k; });
  }

  // サーバーが「その鍵は使えない」と返したら、どのアプリでも同じ画面を出す
  var asked = false;
  function oldKeyOf() {
    var list = [get()];
    CONF.off.forEach(function (k) { try { var v = localStorage.getItem(k); if (v && v.length > 3) list.push(v); } catch (e) { /* 読めない */ } });
    return list.filter(Boolean);
  }
  var realFetch = window.fetch;
  if (realFetch) {
    window.fetch = function (input, init) {
      var p = realFetch.apply(this, arguments);
      var url = String((input && input.url) || input || '');
      if (url.indexOf(SB) !== 0 || /rpc\/app_(login|devices)/.test(url)) return p;
      return p.then(function (r) {
        if (!asked && (r.status === 400 || r.status === 401)) {
          var sent = String((init && init.body) || '') + JSON.stringify((init && init.headers) || {});
          try { if (init && init.headers && init.headers.forEach) init.headers.forEach(function (v) { sent += v; }); } catch (e) { /* 読めない */ }
          if (oldKeyOf().some(function (k) { return sent.indexOf(k) >= 0; })) {
            r.clone().text().then(function (t) {
              if (/bad key/.test(t) && !asked) {
                asked = true; appAsked = false;
                ask({ wrong: true, _auto: true }).then(function (k) { if (k && !appAsked) location.reload(); });
              }
            }).catch(function () { /* 読めない */ });
          }
        }
        return r;
      });
    };
  }

  window.Aikotoba = { relogin: relogin, get: get, set: set, clear: clear, ask: ask, login: login, takeFromUrl: takeFromUrl, devices: devices, deviceName: deviceName };

  takeFromUrl();
  if (CONF.auto && !get()) {
    var start = function () {
      try { if (sessionStorage.getItem('aikotoba:later')) return; } catch (e) { /* 読めない */ }
      relogin().then(function (k) { if (!k) { try { sessionStorage.setItem('aikotoba:later', '1'); } catch (e) { /* 保存できない */ } } });
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  }
})();
