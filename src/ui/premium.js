// 原曲の動画(埋め込んだ YouTube)を、自分の YouTube Premium で流すための部品。
//
// 埋め込んだ YouTube は、その枠に youtube.com のログイン(Cookie)が届いたときだけ「自分の YouTube(Premium)」になる。
// 届けば広告は出ず、画面を消しても流せる(backgroundable)。届くかどうかは、端末とひきがたりの開き方で決まる(2026-12-22 に調べ直した結果):
//  - パソコンの Chrome: youtube.com にログインしていれば届く(実際に確かめた)
//  - iPhone・iPad の「ホーム画面のアプリ」(Web アプリとして開くもの): 届かない。ログインの置き場が Safari と別で、
//    よそのサイトの Cookie を通す切り替えも無い(WebKit のソース DefaultWebBrowserChecks.mm: ブラウザのアプリだけが切り替えを持つ)。
//    2026-12-14〜21 の記録でも、つないだあとを含めて一度も届いていない
//  - iPhone・iPad の Safari や Chrome のタブ: 設定アプリで「サイト越えトラッキング」を許可して、そのブラウザで youtube.com に
//    ログインしていれば届くはず。設定は1回だけ。ブラウザは起動したときに1回だけこの設定を読むので、変えたら一度終わらせて開き直す
//  - 同じくタブで、設定を変えない場合: そのタブから YouTube を開いて1回タップすると、そのタブを閉じるまで届くことがある(「つなぐ」。
//    ポップアップでのログイン用に Safari に残っている仕組み)
//  - iPhone・iPad の専用アプリ(ios/。window.hkNative がある): 下のバーが無く、アプリの中で YouTube に1回ログインすれば届く。
//    サイトをまたぐ受け渡しを止める仕組みを、そのアプリの中だけ切ってある(ios/App/Web.swift の passage。Safari の設定をオフにするのと同じ働き)。
//    2026-12-22 にシミュレーターで、アプリの中の YouTube の Cookie が枠まで届くのを確かめた(切らない形では届かない)
//  - どの設定にもよらない方法: YouTube のページそのものの下に譜面を出す(Userscripts の台本 hikigatari-yt.user.js。host.js)
// 広告を消す・飛ばす・隠すことは、YouTube の決まりでできない。YouTube アプリへ飛ばす方式も使わない(本人の希望)
// youtube.com への普通のリンクは iPhone では YouTube アプリが横取りする。?noapp=1 を付けるとブラウザのまま開く
import React, { useState } from 'react';
import htm from 'htm';
import { Icon } from './icons.js';
import { Sheet, toast } from './common.js';
import { SB_URL, SB_PK, APP_VERSION } from '../config.js';
import { getPrefs, setPrefs } from '../lib/prefs.js';
import { deviceLabel } from '../lib/util.js';
const html = htm.bind(React.createElement);

const ua = navigator.userAgent;
const DESK_IPAD = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1; // iPad の Safari は Mac と名乗る
export const IS_IOS = /iPhone|iPad|iPod/.test(ua) || DESK_IPAD;
export const isStandalone = () => !!window.matchMedia?.('(display-mode: standalone)').matches || !!navigator.standalone;

// iPhone・iPad の専用アプリの中で動いているか(アプリが最初に印を付ける)
export const NATIVE = !!window.hkNative;
// 専用アプリへの頼みごと。'status' ログインしているか | 'login' ログインの画面を出す(閉じたら返る) → { login: true/false }
const askApp = (t) => window.webkit.messageHandlers.hk.postMessage({ t });

// いまの開き方: 'native' 専用アプリ | 'app' ホーム画面のアプリ | 'safari' | 'chrome' | 'other'(iPhone・iPad のほかのブラウザや、LINE の中など) | 'pc'
export function openedIn() {
  if (NATIVE) return 'native';
  if (!IS_IOS) return 'pc';
  if (isStandalone()) return 'app';
  if (/CriOS\//.test(ua)) return 'chrome';
  if (/FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\/|Line\/|Instagram|FBAN|FBAV/.test(ua) || !/Safari\//.test(ua)) return 'other';
  return 'safari';
}

const YT_LOGIN = 'https://m.youtube.com/?noapp=1';
const CHECK_PAGE = './premium.html';
const US_APP = 'https://apps.apple.com/jp/app/userscripts/id1463298887';
const usScript = () => new URL('./hikigatari-yt.user.js', location.href).href;

// ---------------------------------------------------------------- 届いたかどうかの記録

let linkedAt = 0; // この画面で最後に「つなぐ」をした時刻(結果の記録に添える)

// 結果を診断用の表に送る(どの開き方なら届くか・裏で流れたかを、あとで Claude が見て直すため)。読めるのは管理する側だけ
export function reportPremium(result) {
  try {
    const env = {
      where: deviceLabel(),
      ua: ua.slice(0, 300),
      standalone: isStandalone(),
      native: NATIVE ? `${window.hkNative.build || '?'}${window.hkNative.pass ? '' : ' 受け渡しを切れず'}` : undefined,
      v: APP_VERSION,
      linkedAgo: linkedAt ? Math.round((Date.now() - linkedAt) / 1000) : null,
    };
    fetch(`${SB_URL}/rest/v1/hikigatari_premtest`, {
      method: 'POST',
      headers: { apikey: SB_PK, Authorization: `Bearer ${SB_PK}`, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify({ env, result }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}

// この端末のこの開き方で、最後に分かった結果(true 届いた / false 届いていない / null まだ分からない)
export function seenPremium() {
  const s = getPrefs().ytPremSeen;
  return s && s.where === deviceLabel() ? s : null;
}

export function notePremium(ok, extra = {}) {
  const prev = seenPremium();
  const same = prev && prev.ok === ok && !!prev.link === linkedAt > 0 && Date.now() - (prev.at || 0) < 6 * 3600e3;
  // 「つなぐ」を試したあと(30分以内)は、同じ結果でも毎回送る(つないで届いたか・届かなかったかを知るため)
  if (!same || (linkedAt && Date.now() - linkedAt < 30 * 60e3)) reportPremium({ from: 'app', ok, ...extra });
  if (same) return;
  setPrefs({ ytPremSeen: { ok, where: deviceLabel(), at: Date.now(), link: linkedAt > 0 } });
}

// 「あとで」を押したら、この端末では2週間、下の欄に案内を出さない
export const premiumHidden = (prefs) => Date.now() - (prefs.ytGuideHideAt || 0) < 14 * 864e5;
export const hidePremium = () => setPrefs({ ytGuideHideAt: Date.now() });

// 下の欄に出す一言(出さなくてよければ null)。premium: いまの動画の窓に届いているか
export function premiumNotice(premium) {
  if (premium === true) return null;
  const w = openedIn();
  // ホーム画面のアプリには届かないと分かっているので、流す前から案内する(流してから広告でがっかりしないように)
  if (w === 'app') return 'ホーム画面のアプリには自分の Premium が届かず、広告が出ます。1回の準備で広告なしにできます';
  if (w === 'native') return premium === false ? 'YouTube に自分のアカウントでログインすると、広告なしで流れます（1回だけ）' : null;
  return premium === false ? '自分の Premium が届いていません（広告が出ることがあります）' : null;
}

// ---------------------------------------------------------------- YouTube を開いて戻ってもらう(ログインの確認と「つなぐ」を兼ねる)

let linkOff = null; // 戻りを待っている「つなぐ」の後始末(押し直したら前のを外す)

// iPad の Safari では、m.youtube.com が www.youtube.com へ移り、「開いた元のタブとのつながりを切る」指定が付く。
// つながりが切れると、このタブに許可が渡らない。切らないのは利用規約などの文のページだけ(2026-12-17 に確認)。
// 上にアカウントの丸も出るので、ログインも確かめられる
const linkUrl = () => (DESK_IPAD ? 'https://www.youtube.com/t/terms?noapp=1' : YT_LOGIN);

// このタブ(いちばん外側の画面)から YouTube を別のタブで開く。戻ってきたら onBack(プレーヤーを作り直す)。
// 押したその場で呼ぶこと(あとからだと、新しいタブを開かせてもらえない)
export function linkYouTube(onBack) {
  if (NATIVE) {
    askApp('login')
      .then((r) => {
        linkedAt = Date.now();
        reportPremium({ from: 'link', step: 'native', login: !!r?.login });
        if (r?.login) onBack?.();
        else toast('まだ YouTube にログインしていません', { ms: 3500 });
      })
      .catch((e) => reportPremium({ from: 'link', step: 'native', err: String(e?.message || e).slice(0, 200) }));
    return true;
  }
  let w = null;
  const url = linkUrl();
  const t0 = Date.now();
  try {
    w = window.open(url, 'hk-yt-link');
  } catch {}
  if (!w) {
    reportPremium({ from: 'link', step: 'blocked', url });
    toast('YouTube を開けませんでした。もう一度押してください', { kind: 'error' });
    return false;
  }
  linkOff?.();
  // 開いた直後に「離れた→戻った」が一瞬で起きることがあるので、2.5秒は何が起きても「戻った」にしない
  const GRACE = 2500;
  let left = document.visibilityState === 'hidden';
  const away = () => {
    left = true;
  };
  const isClosed = () => {
    try {
      return !!w.closed;
    } catch {
      return false;
    }
  };
  const back = () => {
    if (document.visibilityState !== 'visible') {
      left = true;
      return;
    }
    if (Date.now() - t0 < GRACE) return;
    const closed = isClosed();
    if (!left && !closed) return;
    off();
    linkedAt = Date.now();
    reportPremium({ from: 'link', step: 'back', url, how: closed ? 'closed' : 'tab', awaySec: Math.round((Date.now() - t0) / 1000) });
    try {
      w.close();
    } catch {}
    onBack?.();
  };
  // 開いた画面が閉じられたかを見張る(戻っても focus が来ないことがある)
  const poll = setInterval(() => {
    if (isClosed() && Date.now() - t0 >= GRACE) back();
    else if (Date.now() - t0 > 15 * 60e3) off();
  }, 500);
  const off = () => {
    clearInterval(poll);
    document.removeEventListener('visibilitychange', back);
    window.removeEventListener('focus', back);
    window.removeEventListener('blur', away);
    if (linkOff === off) linkOff = null;
  };
  linkOff = off;
  document.addEventListener('visibilitychange', back);
  window.addEventListener('focus', back);
  window.addEventListener('blur', away);
  return true;
}

// ---------------------------------------------------------------- YouTube のページの下に譜面を出す(Userscripts)

// #hk= のあとは、下の枠で開くひきがたりの場所
export const ytPageUrl = (songId, vid) => `https://m.youtube.com/watch?v=${encodeURIComponent(vid)}&noapp=1#hk=${encodeURIComponent('/song/' + songId)}`;
// ホーム画面のアプリからは Safari で開く(機能拡張は Safari の中でだけ動く)
export function openOnYouTube(url) {
  if (isStandalone()) location.href = 'x-safari-' + url;
  else if (!window.open(url, '_blank')) location.href = url;
}

// ---------------------------------------------------------------- 準備の案内

// premium: true(効いている) | false(届いていない) | null(まだ分からない。曲を流すと分かる)
// songId・video: 曲の画面から開いたとき。onLink: YouTube を開いて戻ったあとにすること(プレーヤーの作り直し)。onLeave: 離れる前に曲を止める
export function PremiumHelp({ open, onClose, premium = null, songId = null, video = null, onLink = null, onLeave = null }) {
  const now = premium ?? seenPremium()?.ok ?? null;
  const w = openedIn();
  const chrome = w === 'chrome';
  const name = chrome ? 'Chrome' : 'Safari';
  const ok = now === true;
  // Safari で同じ曲を開く住所
  const appUrl = new URL('./', location.href).href + (songId ? `#/song/${encodeURIComponent(songId)}` : '');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(appUrl);
      toast('ひきがたりの住所をコピーしました。Safari の住所の欄に貼ってください');
    } catch {
      prompt('この住所を Safari に貼ってください', appUrl);
    }
  };
  const link = () => {
    if (onLink) {
      onClose();
      onLink();
    } else linkYouTube(() => toast('戻りました。曲を流すと、Premium が届いたかが分かります', { ms: 4500 }));
  };

  if (w === 'native') return html`<${NativeHelp} open=${open} onClose=${onClose} ok=${now} onLogin=${link} />`;

  const setting = chrome
    ? html`<li>iPhone・iPad の<b>設定アプリ</b> → アプリ → <b>Chrome</b> →「<b>Web サイト越えトラッキングを許可</b>」を<b>オン</b><small>Chrome で見るほかのサイトでも、広告会社などにサイトをまたいで追われやすくなります（Safari はそのまま）。</small></li>`
    : html`<li>iPhone・iPad の<b>設定アプリ</b> → アプリ → <b>Safari</b> →「<b>サイト越えトラッキングを防ぐ</b>」を<b>オフ</b><small>Safari で見るほかのサイトでも、広告会社などにサイトをまたいで追われやすくなります。気になるときは、下の「Chrome で使う」か「YouTube のページで弾く」へ。</small></li>`;
  const icon = html`<li>${chrome ? '共有ボタン' : '下（iPad は上）の共有ボタン'} →「<b>ホーム画面に追加</b>」→「<b>Web アプリとして開く</b>」を<b>オフ</b> → 追加。次からは<b>このアイコン</b>で開く<small>オンのまま追加すると、いままでと同じ「届かないアイコン」になります。前のアイコンは、その中だけにある録音や音源が消えないよう、しばらく残しておいて大丈夫です。</small></li>`;

  const steps =
    w === 'app'
      ? html`<ol className="prem-steps prem-guide">
          ${setting}
          <li><b>Safari を一度終わらせる</b>（画面の下から上へゆっくりなぞり、Safari を上へはらう）<small>この設定は、Safari が起動したときに1回だけ読まれるためです。</small></li>
          <li>Safari の YouTube で、右上の丸が <b>Premium のアカウント</b>か見る（違えばログイン）
            <div className="row-gap"><a className="btn btn-sm" href=${'x-safari-' + YT_LOGIN}>Safari で YouTube を開く</a></div></li>
          <li>Safari でひきがたりを開いて合言葉を入れ（1回だけ）、曲を流す。下の欄に「<b>Premium</b>」と出れば成功
            <div className="row-gap"><a className="btn btn-sm btn-primary" href=${'x-safari-' + appUrl} onClick=${() => onLeave?.()}>Safari でひきがたりを開く</a><button className="btn btn-sm" onClick=${copy}>住所をコピー</button></div></li>
          ${icon}
        </ol>`
      : w === 'other'
        ? html`<ol className="prem-steps prem-guide">
            <li>この画面の中では準備できないので、まず<b>Safari</b> でひきがたりを開く
              <div className="row-gap"><a className="btn btn-sm btn-primary" href=${'x-safari-' + appUrl}>Safari でひきがたりを開く</a><button className="btn btn-sm" onClick=${copy}>住所をコピー</button></div></li>
            <li>Safari で開いたひきがたりの 設定 →「YouTube Premium（広告なし）」に、続きの手順が出ます</li>
          </ol>`
        : html`<ol className="prem-steps prem-guide">
            ${setting}
            <li><b>${name} を一度終わらせて</b>（画面の下から上へゆっくりなぞり、${name} を上へはらう）、もう一度この画面を開く<small>この設定は、${name} が起動したときに1回だけ読まれるためです。</small></li>
            <li>YouTube を開き、右上の丸が <b>Premium のアカウント</b>か見る（違えばログイン）。<b>何も無いところを1回タップ</b>して、この画面に戻る
              <div className="row-gap"><button className="btn btn-sm btn-primary" onClick=${link}>YouTube を開く</button></div></li>
            <li>曲を流す。下の欄に「<b>Premium</b>」と出れば成功</li>
            ${icon}
          </ol>
          <p className="panel-note">設定を変えたくないときは、3 と 4 だけでも、このタブを閉じるまで届くことがあります（毎回必要です）。</p>`;

  return html`<${Sheet} open=${open} onClose=${onClose} title="広告なしで流す（YouTube Premium）">
    ${ok
      ? html`<p className="prem-now">この開き方では、自分の Premium で流れています（広告なし）</p>`
      : w === 'app'
        ? html`<p className="prem-now is-bad">いまは「ホーム画面のアプリ」で開いているので、自分の Premium が届きません</p>`
        : now === false
          ? html`<p className="prem-now is-bad">この開き方では、自分の Premium がまだ届いていません</p>`
          : html`<p className="prem-now">曲を流すと、Premium が届いているかがここに出ます</p>`}

    ${ok
      ? w === 'safari' || w === 'chrome'
        ? html`<div className="panel-field">
            <div className="panel-field-label">次からも同じように開くために</div>
            <ol className="prem-steps prem-guide">${icon}</ol>
          </div>`
        : null
      : w === 'pc'
        ? html`<div className="panel-field">
            <div className="panel-field-label">準備（1回だけ）</div>
            <ol className="prem-steps prem-guide">
              <li>このブラウザの YouTube に、<b>Premium のアカウント</b>でログインする
                <div className="row-gap"><button className="btn btn-sm btn-primary" onClick=${link}>YouTube を開く</button></div></li>
              <li>それでも届かないときは、ブラウザで YouTube の Cookie を許可する<small>Chrome: 設定 → プライバシーとセキュリティ → サードパーティ Cookie →「サードパーティ Cookie の使用を許可するサイト」に [*.]youtube.com を足す</small></li>
              <li>曲を流す。下の欄に「<b>Premium</b>」と出れば成功</li>
            </ol>
          </div>`
        : html`<div className="panel-field">
            <div className="panel-field-label">準備は1回だけ。「Premium」と出れば、次からは何も押さずに広告なし</div>
            ${w === 'app'
              ? html`<p className="panel-note">iPhone・iPad の決まりで、ホーム画面のアプリの中の YouTube には、自分のログインを渡せません（何回つないでも同じでした）。<b>Safari で開くアイコン</b>に替えると渡せます。曲・お気に入り・設定はそのまま使えます。</p>`
              : null}
            ${steps}
          </div>`}

    ${!ok && IS_IOS && w !== 'other'
      ? html`<details className="prem-more">
          <summary>やっても「Premium」と出ないとき</summary>
          <ul className="prem-steps">
            <li>${name} を終わらせて開き直したか（いちばん多い見落としです）</li>
            <li>YouTube の右上の丸が、Premium に入っているアカウントか（アカウントを2つ持っていると、別のほうになっていることがあります）</li>
            <li>プライベートブラウズのタブで開いていないか</li>
            <li>設定アプリ → アプリ → Safari → 詳細 →「すべての Cookie をブロック」がオフか</li>
            <li>Premium Lite は、音楽の動画には広告が出ます</li>
          </ul>
          <div className="row-gap"><a className="btn btn-sm" href=${CHECK_PAGE} onClick=${() => onLeave?.()}>確認ページで確かめる</a></div>
        </details>`
      : null}

    ${!ok && (w === 'app' || w === 'safari')
      ? html`<details className="prem-more">
          <summary>Chrome で使う（Safari の設定は変えない）</summary>
          <ol className="prem-steps">
            <li>設定アプリ → アプリ → Chrome →「Web サイト越えトラッキングを許可」をオン（Chrome だけに効きます）</li>
            <li>Chrome を一度終わらせて開き直し、youtube.com に Premium のアカウントでログイン</li>
            <li>Chrome でひきがたりを開き、合言葉を入れて曲を流す
              <div className="row-gap"><a className="btn btn-sm" href=${appUrl.replace(/^https:/, 'googlechromes:')} onClick=${() => onLeave?.()}>Chrome でひきがたりを開く</a></div></li>
          </ol>
        </details>`
      : null}

    ${IS_IOS && w !== 'other' ? html`<${BarGuide} chrome=${chrome} app=${w === 'app'} />` : null}

    <div className="panel-field">
      <div className="panel-field-label">画面を消しても・ほかのアプリにしても流しつづける</div>
      <p className="panel-note">裏で流せるのも Premium の特典なので、下の欄に「<b>Premium</b>」と出ている開き方でだけ、止まったら自動で流し直します（設定「アプリを閉じても曲を流す」）。${IS_IOS ? html`iPhone・iPad は、画面を消すと動画をいったん必ず止める決まりなので、流し直しが間に合わないことがあります。そのときは<b>ロック画面かコントロールセンターの ▶</b> を1回押すと続きから流れます。` : ''}自分の音源（「曲」→ 音源ファイルを選ぶ）なら、どの開き方でも広告なしで、裏でも流れます。</p>
    </div>

    ${IS_IOS && w !== 'other' ? html`<${PageGuide} songId=${songId} video=${video} onClose=${onClose} onLeave=${onLeave} />` : null}
    <p className="panel-note">広告そのものをアプリで消したり飛ばしたりすることは、YouTube の決まりでできません。いまの開き方: ${deviceLabel()}</p>
  </${Sheet}>`;
}

// 専用アプリの中の案内。ログインのボタン1つだけ
function NativeHelp({ open, onClose, ok, onLogin }) {
  const [login, setLogin] = useState(null);
  React.useEffect(() => {
    if (open) askApp('status').then((r) => setLogin(!!r?.login), () => {});
  }, [open]);
  return html`<${Sheet} open=${open} onClose=${onClose} title="広告なしで流す（YouTube Premium）">
    ${ok === true
      ? html`<p className="prem-now">自分の Premium で流れています（広告なし）</p>`
      : login
        ? html`<p className=${'prem-now' + (ok === false ? ' is-bad' : '')}>${ok === false ? 'YouTube にはログイン済みですが、Premium がまだ届いていません。Premium に入っているアカウントか確かめてください' : 'YouTube にログイン済みです。曲を流すと、Premium が届いているかがここに出ます'}</p>`
        : html`<p className="prem-now is-bad">YouTube に自分のアカウントでログインすると、広告なしで流れます（1回だけ）</p>`}
    <div className="row-gap"><button className=${'btn' + (ok === true ? '' : ' btn-primary')} onClick=${onLogin}>${login ? 'YouTube のアカウントを見る' : 'YouTube にログイン'}</button></div>
    <p className="panel-note">パスワードは Google の画面に直接入れます。ひきがたりは読まず、残しません。</p>
    <p className="panel-note">画面を消すと動画がいったん止まることがあります。そのときは、ロック画面の ▶ を押すと続きから流れます。</p>
  </${Sheet}>`;
}

// Safari・Chrome で開くと出る下のバー(アドレス欄など)を小さくする方法。譜面をなぞると縮むのは slimbar.js
function BarGuide({ chrome, app }) {
  return html`<details className="prem-more">
    <summary>下のバー（アドレス欄）が邪魔なとき</summary>
    <ul className="prem-steps">
      <li>曲の画面で<b>譜面を上へなぞる</b>と、バーが縮みます。譜面を戻しても縮んだままで、縮んだバーを押すと元に戻ります</li>
      ${chrome
        ? null
        : html`<li>もっと広くするには（1回だけ）: 設定アプリ → アプリ → Safari →「タブ」を「<b>上</b>」に。アドレス欄が画面の上へ移り、なぞると下のボタンの列がしまわれます</li>
            <li>なぞらずに縮めるには: アドレス欄の左のボタン →「<b>ツールバーを非表示</b>」（見えないときは「…」の中）</li>`}
      <li>いまの iPhone では、ウェブページの側からバーを完全に消す方法がありません${app ? '。いま開いている「ホーム画面のアプリ」にはバーが出ませんが、自分の Premium が届きません' : ''}</li>
    </ul>
  </details>`;
}

// 設定を変えずに使える、もう1つの方法(YouTube のページそのものの下に譜面を出す)
function PageGuide({ songId, video, onClose, onLeave }) {
  const app = isStandalone();
  const page = songId && video?.id ? ytPageUrl(songId, video.id) : null;
  // ホーム画面のアプリの中のリンクは、Safari 本体ではなくアプリの中の小さな画面で開くので、Safari で開くようにする
  const sf = (u) => (app ? 'x-safari-' + u : u);
  const tgt = app ? undefined : '_blank';
  return html`<details className="prem-more">
    <summary>設定を変えない方法: YouTube のページで弾く</summary>
    <p className="panel-note">YouTube のページそのもの（自分のログインなので Premium が効く）の下に、ひきがたりの譜面を出します。歌詞やコードを押すと、上の動画がそこへ飛びます。準備は1回だけです。</p>
    <ol className="prem-steps">
      <li>App Store で無料のアプリ「<b>Userscripts</b>」を入れて、一度開く（<a href=${US_APP} target=${tgt} rel="noopener">App Store で開く</a>）</li>
      <li>設定アプリ → アプリ → Safari → 機能拡張 → <b>Userscripts</b> をオン（「すべての Web サイト」は「許可」）</li>
      <li>Safari で <a href=${sf(usScript())} target=${tgt} rel="noopener">台本「hikigatari-yt」</a> を開き、アドレス欄の左のボタン → <b>Userscripts</b> →「<b>Install</b>」</li>
      <li>Safari で <a href=${sf(YT_LOGIN)} target=${tgt} rel="noopener">youtube.com</a> に Premium のアカウントでログインしておく</li>
      <li>曲の画面で「YouTube のページで弾く」を押す。最初の1回だけ、下の譜面の中で合言葉を入れる</li>
    </ol>
    ${page
      ? html`<div className="row-gap"><button className="btn btn-sm" onClick=${() => { onClose(); onLeave?.(); openOnYouTube(page); }}>YouTube のページで弾く</button></div>`
      : html`<p className="panel-note">「YouTube のページで弾く」のボタンは、曲の画面の「曲」→「YouTube Premium（広告なし）」に出ます。</p>`}
    <p className="panel-note">「この Web サイトへのアクセスを許可しますか」と出たら「常に許可」。譜面の上の細い帯で、しまう・閉じるができます。</p>
  </details>`;
}

// 曲と合わせるのパネルの下: Premium の効き具合と、準備の案内への入口
export function PremiumLine({ songId = null, video = null, premium = null, onLink = null, onLeave = null }) {
  const [open, setOpen] = useState(false);
  const ok = premium ?? seenPremium()?.ok ?? null;
  const hint = ok === true ? 'この開き方では、自分の Premium で流れています' : NATIVE ? 'YouTube にログインすると、広告なしで流れます（1回だけ）' : openedIn() === 'app' ? 'ホーム画面のアプリには届きません。1回だけの準備を見る' : ok === false ? 'まだ届いていません。1回だけの準備を見る' : '動画に自分の Premium を効かせて、広告なしで流す';
  return html`<div className="menu-group">
    <button className="menu-item" onClick=${() => setOpen(true)}>
      <${Icon} name="video" />
      <span className="menu-item-text">YouTube Premium（広告なし）<small>${hint}</small></span>
    </button>
    <${PremiumHelp} open=${open} onClose=${() => setOpen(false)} premium=${premium} songId=${songId} video=${video} onLink=${onLink} onLeave=${onLeave} />
  </div>`;
}
