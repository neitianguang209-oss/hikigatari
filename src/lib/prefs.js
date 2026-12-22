// 端末ごとの設定(localStorage)
import { useEffect, useState } from 'react';

const KEY = 'hk.prefs';
const PREFS_VERSION = 5;

export const DEFAULT_PREFS = {
  instrument: 'guitar', // guitar | piano
  easy: false, // ギター: かんたんモード(オフ = 教本どおりの押さえ方。はじめて開く曲に使う)
  inlineDiagrams: true, // ギター: 歌詞の上に押さえ方の図
  inlineStaff: true, // ピアノ: 歌詞の上に五線譜の図
  voicingPick: {}, // ギター: 「いつもこの形」で選んだ押さえ方(コード名 → フレット)
  maxCapo: 7,
  noteStyle: 'solfege', // solfege(ドレミ) | letter(CDE)
  theme: 'auto', // auto | light | dark
  fontScale: 1,
  barsPerLine: 0, // 小節線の無い譜面で、歌詞1行を何小節とみなすか(0 = コード数と歌詞の長さから自動)
  countIn: true,
  click: false, // メトロノーム(クリック音)。標準は鳴らさない。曲ごとに下のバーで入れられる
  voice: 'orig', // キーを変えて聴くときの声: orig(歌手の声のまま) | male(男性っぽく) | female(女性っぽく)
  mediaKeepDays: 30, // 自分の音源・録音を、使わなくなってから何日で自動で消すか(0 = 消さない)
  clickVolume: 1, // クリック音の大きさ(0.6 / 1 / 1.5)
  showBars: true,
  showCurrent: false, // 流しているあいだ、今の行に色を付ける(標準はオフ。BPM の時計と実際の歌がずれて見えるため)
  tapToStart: true, // 譜面の歌詞・コード(や行の横の空いたところ)を押すと、そこから流す。コードの押さえ方は長押し
  chordHoldSeen: false, // 「コードの押さえ方は長押し」の案内を出したか
  musicTapSeen: false, // 曲と合わせる: 「歌詞を押すとそこから流れる」の案内を出したか
  appleCardDismissed: false,
  homeSort: 'recent', // recent | added | title
  ytPos: 'top', // 動画を大きくしたとき: 譜面の上(top) か 下(bottom) に並べる
  ytSplit: 0.36, // 大きくしたときの動画の高さ(画面の割合)
  ytCorner: 'tr', // 小さい窓の場所: tr 右上 | tl 左上 | br 右下 | bl 左下
  pronSeen: false,
  bgPlay: true, // アプリを閉じても(裏に回しても)原曲を流しつづける
  lastRate: 0.75, // 倍速ボタン: タップで 1× と行き来する速さ(YouTube)
  lastRateOwn: 0.7, // 同じ(自分の音源)
  lastRateRec: 0.8, // 同じ(自分の録音)
  ytGuideHideAt: 0, // Premium の準備の案内で「あとで」を押した時刻(2週間は出さない)
  full: true, // iPhone・iPad の Safari で、画面を押したら全画面にしてバーを消す(仕組みのある端末だけ。fullscreen.js)
  fullHint: 0, // 「バーを消しました」を出した回数(1回だけ)
  fullSwipeHint: 0, // 「下へ速くなぞるとバーが戻る」を出した回数(2回まで)
  slimHint: 0, // 「譜面を上へなぞると、下のバーが縮みます」を出した回数(2回まで)
  mixAudio: false, // ほかのアプリの音・録音(ボイスメモなど)を止めない。原曲は「ほかの音と混ぜる」扱いで流す(マナーモードでは鳴らない)
  ytPremSeen: null, // 原曲の動画に自分の YouTube Premium が届いていたか(この端末で最後に分かったもの) { ok, where, at }
};

let state = load();
const subs = new Set();


function load() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) || '{}');
    // v2: 「歌詞1行の長さ」の標準を 2小節 → 自動 に変えたので、古い保存値は捨てる
    if (!saved.v || saved.v < 2) delete saved.barsPerLine;
    // v3: 「かんたんコード」(標準オン)を「かんたんモード」(標準オフ)に作り替えたので、古い値は捨てる
    delete saved.simple;
    delete saved.tapToTurn; // 「何も無いところを押して画面を送る」は「タップしたところから流す」に変えた
    // v4: 「今の行に色を付ける」の標準をオフにしたので、古い保存値は捨てる
    if (!saved.v || saved.v < 4) delete saved.showCurrent;
    // v5: メトロノームは標準で鳴らさない(ユーザーの希望。前にオンにしていた端末も、いったんオフに戻す)
    if (!saved.v || saved.v < 5) delete saved.click;
    // v1.45: 「広告なしで流しますか」と毎回聞くのはやめた(使わなくなった控えを捨てる)
    for (const k of ['ytLinkAsk', 'ytAskedAt', 'ytLinkedAt', 'ytPremHideAt']) delete saved[k];
    return { ...DEFAULT_PREFS, ...saved, v: PREFS_VERSION };
  } catch {
    return { ...DEFAULT_PREFS, v: PREFS_VERSION };
  }
}

// ほかのページ(premium.html の確認ページ・別のタブ)が書きかえた設定を読み直す。
// 確認ページから「戻る」で戻ったとき(前の画面がそのままよみがえる)に、古い設定で上書きしないように
function reload() {
  state = load();
  applyTheme();
  subs.forEach((f) => f(state));
}
try {
  window.addEventListener('storage', (e) => e.key === KEY && reload());
  window.addEventListener('pageshow', (e) => e.persisted && reload());
} catch {}

export function getPrefs() {
  return state;
}

export function setPrefs(patch) {
  state = { ...state, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {}
  applyTheme();
  subs.forEach((f) => f(state));
}

export function usePrefs() {
  const [p, setP] = useState(state);
  useEffect(() => {
    subs.add(setP);
    return () => subs.delete(setP);
  }, []);
  return [p, setPrefs];
}

export function applyTheme() {
  const t = state.theme;
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
  else delete document.documentElement.dataset.theme;
  const dark = t === 'dark' || (t === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#121316' : '#FBF8F3');
}
