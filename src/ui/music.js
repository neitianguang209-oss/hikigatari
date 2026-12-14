// 曲と合わせる: 原曲の YouTube の動画をアプリの中で流し、譜面をその再生位置に合わせて動かす。
// 歌詞やコードを押すと、その場所の時刻へ動画を移して、そこから流す。
// ・動画は曲ごとに1回だけ読み込み、押すたびに読み直さない(再生位置を移すだけ)
// ・譜面の行 ↔ 曲の時刻は、コード進行メモ倉庫の曲データ(動画の時刻そのもの)か、時刻つき歌詞から作る(music/timing.js)
// ・動画と時刻がずれる曲は「歌に合わせる」(流しながら、いま歌っている歌詞をタップ)で直す
// ・流す音は YouTube の動画か、自分の音源ファイル(ownaudio.js。広告なし・好きなキーと速さで流せる)。
//   自分の音源があれば、そちらを先に使う(settings.musicSrc = 'yt' のときだけ YouTube)
import React, { useEffect, useMemo, useRef, useState } from 'react';
import htm from 'htm';
import { Icon } from './icons.js';
import { Sheet, Segmented, toast } from './common.js';
import { api } from '../lib/api.js';
import { YT_FN_URL } from '../config.js';
import { lib, local } from '../lib/store.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { findLyrics, krcToSynced, krcCandidates } from '../lib/lyrics.js';
import { mcToSheet } from '../music/mcsheet.js';
import { alignLines, mcDirect, mcSyncedLines, syncedLines, vocalSpans, mcSpans, tapTime, rankVideos, parseYouTubeId } from '../music/timing.js';
import { cx, baseTitle, signed, deviceLabel } from '../lib/util.js';
import { useOwnPlayer, mb, CLOUD_MAX } from './ownaudio.js';
import { holdPlayback, releasePlayback } from '../lib/sound.js';
const html = htm.bind(React.createElement);

const LEAD = 0.12; // 押した文字・コードの出だしが切れないよう、ほんの少しだけ手前から
const REACT = 0.2; // 「いまここ」と押すまでの、指の反応の遅れ
const RATES = [1, 0.75, 0.5]; // YouTube で選べる速さ(音程はそのまま)
const YT_RATES = [0.5, 0.75, 1, 1.25]; // 倍速ボタンの長押しで選べる速さ(YouTube)
const OWN_RATES = [0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1]; // 自分の音源(細かく選べる)

// 倍速ボタン: タップで 1× ⇔ 前に選んだ速さ を行き来。長押し(か右クリック)で速さを選ぶ
export function SpeedChip({ speed, setSpeed, rates, prefKey = 'lastRate', fallback = 0.75, disabled = false, label = '曲の速さ' }) {
  const [open, setOpen] = useState(false);
  const h = useRef({ timer: 0, held: false, x: 0, y: 0 }).current;
  const clear = () => {
    clearTimeout(h.timer);
    h.timer = 0;
  };
  useEffect(() => clear, []);
  const last = () => {
    const v = getPrefs()[prefKey];
    return v && v !== 1 && rates.includes(v) ? v : fallback;
  };
  const choose = (v) => {
    setOpen(false);
    if (v !== 1) setPrefs({ [prefKey]: v });
    setSpeed(v);
  };
  const show = () => {
    h.timer = 0;
    h.held = true;
    try {
      navigator.vibrate?.(8);
    } catch {}
    setOpen(true);
  };
  return html`<span className="speed-chip">
    <button
      className=${cx('chip chip-sm rec-speed', speed !== 1 && 'is-on')}
      disabled=${disabled}
      onPointerDown=${(e) => {
        h.held = false;
        clear();
        if (e.button > 0) return;
        h.x = e.clientX;
        h.y = e.clientY;
        h.timer = setTimeout(show, 450);
      }}
      onPointerMove=${(e) => h.timer && Math.abs(e.clientX - h.x) + Math.abs(e.clientY - h.y) > 10 && clear()}
      onPointerUp=${clear}
      onPointerLeave=${clear}
      onPointerCancel=${clear}
      onContextMenu=${(e) => {
        e.preventDefault();
        clear();
        if (!h.held) show();
      }}
      onClick=${() => {
        if (h.held) {
          h.held = false;
          return;
        }
        if (speed !== 1) {
          if (rates.includes(speed)) setPrefs({ [prefKey]: speed });
          setSpeed(1);
        } else setSpeed(last());
      }}
      aria-label=${`${label}（いま ${speed}×。タップで 1× と ${speed !== 1 ? speed : last()}× を切りかえ、長押しで速さを選ぶ）`}
    >${speed === 1 ? '1×' : speed + '×'}</button>
    ${open
      ? html`<${React.Fragment}>
          <div className="speed-backdrop" onClick=${() => setOpen(false)}></div>
          <div className="speed-menu" role="menu" aria-label=${label}>
            <div className="speed-menu-title">${label}（タップで 1× と行き来）</div>
            ${rates.map(
              (v) => html`<button key=${v} role="menuitemradio" aria-checked=${v === speed} className=${cx(v === speed && 'is-on')} onClick=${() => choose(v)}>${v === 1 ? '1×（そのまま）' : v + '×'}</button>`,
            )}
          </div>
        </${React.Fragment}>`
      : null}
  </span>`;
}

const mmss = (t) => (isFinite(t) && t > 0 ? `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}` : '0:00');
const thumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

// ---------------------------------------------------------------- YouTube のプレーヤー

let apiLoad = null;
function loadApi() {
  if (apiLoad) return apiLoad;
  apiLoad = new Promise((resolve, reject) => {
    if (window.YT?.Player) return resolve(window.YT);
    const prev = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prev?.();
      resolve(window.YT);
    };
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.onerror = () => {
      apiLoad = null;
      s.remove();
      reject(new Error('YouTube を読み込めませんでした'));
    };
    document.head.appendChild(s);
  });
  return apiLoad;
}

// この端末(ブラウザ・ホーム画面アプリごと)で、最後に分かった Premium の効き具合を覚えておく(設定の画面で見せる)
function notePremium(ok) {
  const prev = getPrefs().ytPremSeen;
  const where = deviceLabel();
  if (prev && prev.ok === ok && prev.where === where && Date.now() - (prev.at || 0) < 6 * 3600e3) return;
  setPrefs({ ytPremSeen: { ok, where, at: Date.now() } });
}

// videoId の動画を、host(setHost で渡された場所)に置く。動画が変わっても置き直さず、中身だけ入れ替える。
// on: { onPlay, onPause, onError(code, videoId) }(動画の側のボタンで再生・一時停止されたときも呼ばれる)
// 戻り値の api は自動スクロールの時計として使う(time は「耳に聞こえている位置」をなめらかに返す)
export function useYouTube(videoId, on = {}) {
  const [host, setHost] = useState(null);
  // premium: この動画の窓に、自分の YouTube Premium が効いているか(null = まだ分からない)
  const [ui, setUi] = useState({ ready: false, state: -1, blocked: false, error: null, premium: null });
  const cb = useRef(on);
  cb.current = on;
  const r = useRef({ p: null, ready: false, vid: null, state: -1, raw: 0, base: 0, at: 0, rate: 1, want: null, wantAt: 0, retry: false, wantPlay: false, blockT: 0, pauseT: 0, premT: 0, held: false, hiddenAt: 0, bgTries: 0 }).current;
  // アプリを閉じた(裏に回した・画面を消した)とき、端末が勝手に止めた動画は流しつづける(設定「アプリを閉じても曲を流す」)。
  // 閉じてから2秒以内に止まったものだけ(そのあとロック画面などで自分で止めたものは、そのまま止める)
  const bgAuto = () => getPrefs().bgPlay !== false && r.wantPlay && r.hiddenAt > 0 && performance.now() - r.hiddenAt < 2000;
  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'hidden') {
        r.hiddenAt = performance.now();
        r.bgTries = 0;
      } else if (getPrefs().bgPlay !== false && r.wantPlay && r.ready && r.state === 2) r.p?.playVideo?.();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onVis);
    };
  }, []);
  // 流している間だけ「再生アプリ」扱いにする(iPhone のマナーモードでも鳴る。止めたら Apple Music などの邪魔をしない扱いに戻す)
  const hold = (v) => {
    if (v === r.held) return;
    r.held = v;
    v ? holdPlayback() : releasePlayback();
  };

  // まだ流れていない(読み込んだだけ・最後まで流れた)。このとき位置を移すと再生が始まってしまうので、再生のときにまとめて移す
  const idle = () => r.state === 5 || r.state === -1 || r.state === 0;
  const api = useRef(null);
  if (!api.current) {
    api.current = {
      time() {
        const now = performance.now();
        if (r.ready && r.p?.getCurrentTime) {
          const raw = r.p.getCurrentTime() || 0;
          if (raw !== r.raw) {
            r.raw = raw;
            r.base = raw;
            r.at = now;
          }
        }
        // 頼んだ場所に着くまでは、頼んだ場所を今の位置として返す(読み込み中・広告のあいだに、譜面が曲の頭へ飛ばないように)
        if (r.want != null) {
          if (Math.abs(r.raw - r.want) < 1.2 || (r.state === 1 && now - r.wantAt > 6000)) r.want = null;
          else return r.want;
        }
        // プレーヤーが教えてくれる時刻は飛び飛びなので、流れている間は自分で進めてなめらかにする
        return r.state === 1 ? r.base + Math.min(0.6, (now - r.at) / 1000) * r.rate : r.base;
      },
      seek(t) {
        r.want = Math.max(0, t);
        r.wantAt = performance.now();
        r.retry = false;
        if (r.ready && !idle()) r.p.seekTo(r.want, true);
      },
      play() {
        r.wantPlay = true;
        hold(true);
        if (!r.ready) return;
        if (r.want != null && idle()) r.p.seekTo(r.want, true);
        r.p.playVideo();
        // iPhone は、最初の1回だけ動画そのものを押さないと始まらない。始まらなければ案内を出す
        clearTimeout(r.blockT);
        r.blockT = setTimeout(() => {
          if (r.wantPlay && r.state !== 1 && r.state !== 3) setUi((u) => ({ ...u, blocked: true }));
        }, 1800);
      },
      pause() {
        r.wantPlay = false;
        clearTimeout(r.blockT);
        hold(false);
        if (r.ready) r.p.pauseVideo?.();
        setUi((u) => (u.blocked ? { ...u, blocked: false } : u));
      },
      ended: () => r.state === 0,
      duration: () => (r.ready && r.p?.getDuration?.()) || 0,
      title: () => (r.ready && r.p?.getVideoData?.()?.title) || '',
      setRate(x) {
        r.rate = x;
        if (r.ready) r.p.setPlaybackRate?.(x);
      },
    };
  }

  const has = !!videoId;
  useEffect(() => {
    if (!host || !has) return;
    let dead = false;
    const slot = document.createElement('div');
    host.appendChild(slot);
    setUi({ ready: false, state: -1, blocked: false, error: null, premium: null });
    // Premium が効いているか: 流れ始めてから、プレーヤーが教えてくれる動画の情報の backgroundable(裏で流せる = Premium の特典)を見る。
    // ログインが届いていない窓では false(2026-12-14 にパソコンの Chrome で確認: ログインあり true / youtube-nocookie false)。
    // 読み込んだだけのときはいつも false なので、流れ始めて少し待ってから見る
    // 値がもらえないとき(true/false 以外)は「分からない」のまま。1.2秒後と5秒後に見て、一度でも true なら効いている
    const checkPremium = () => {
      clearTimeout(r.premT);
      const look = (later) => {
        r.premT = setTimeout(() => {
          if (dead || r.state !== 1) return;
          const vd = r.p?.getVideoData?.();
          if (!vd || (r.vid && vd.video_id && vd.video_id !== r.vid) || typeof vd.backgroundable !== 'boolean') return;
          const ok = vd.backgroundable;
          // 1回目が false のときは、まだ決めずにもう一度見る(すぐに「届いていない」と出さない)
          if (!ok && later) return look(0);
          setUi((u) => (u.premium === true || u.premium === ok ? u : { ...u, premium: ok }));
          notePremium(ok);
        }, later ? 1200 : 3800);
      };
      look(1);
    };
    const onState = (s) => {
      if (dead) return;
      r.state = s;
      if (s === 1) {
        checkPremium();
        clearTimeout(r.blockT);
        clearTimeout(r.pauseT);
        // 広告のあと・最初に動画を押したあとなど、頼んだ場所から始まっていなければ、もう一度そこへ
        if (r.want != null && !r.retry && Math.abs((r.p.getCurrentTime?.() || 0) - r.want) > 1.5) {
          r.retry = true;
          r.wantAt = performance.now();
          r.p.seekTo(r.want, true);
        }
        r.wantPlay = true;
        hold(true);
        setUi((u) => ({ ...u, state: 1, blocked: false, error: null }));
        cb.current.onPlay?.();
      } else if (s === 2) {
        setUi((u) => ({ ...u, state: 2 }));
        // 閉じた拍子に端末が止めた → すぐ流し直す(3回まで)
        if (bgAuto() && r.bgTries < 3) {
          r.bgTries++;
          clearTimeout(r.pauseT);
          setTimeout(() => !dead && r.wantPlay && r.p?.playVideo?.(), 250);
          return;
        }
        // 位置を移した直後に一瞬だけ「一時停止」になることがあるので、少し待って本当に止まっていたら知らせる
        clearTimeout(r.pauseT);
        r.pauseT = setTimeout(() => {
          if (dead || r.state !== 2) return;
          hold(false);
          cb.current.onPause?.();
        }, 350);
      } else {
        if (s === 0) hold(false);
        setUi((u) => (u.state === s ? u : { ...u, state: s }));
      }
    };
    loadApi()
      .then((YT) => {
        if (dead) return;
        r.vid = videoId;
        r.p = new YT.Player(slot, {
          videoId,
          // ふつうの読み込み方(この端末でログインしている自分の YouTube が効く。Premium なら広告なし・裏でも流せる)。
          // youtube-nocookie(プライバシー強化モード)はログインがいっさい届かず、Premium でも広告が出るので使わない
          host: 'https://www.youtube.com',
          width: '100%',
          height: '100%',
          playerVars: { playsinline: 1, rel: 0, fs: 0, iv_load_policy: 3, origin: location.origin },
          events: {
            onReady: () => {
              if (dead) return;
              r.ready = true;
              if (r.rate !== 1) r.p.setPlaybackRate?.(r.rate);
              setUi((u) => ({ ...u, ready: true }));
              if (r.wantPlay) api.current.play();
            },
            onStateChange: (e) => onState(e.data),
            onError: (e) => {
              if (dead) return;
              setUi((u) => ({ ...u, error: e.data || 1 }));
              cb.current.onError?.(e.data, r.vid);
            },
            onPlaybackRateChange: (e) => {
              r.rate = e.data || 1;
            },
          },
        });
      })
      .catch(() => !dead && setUi((u) => ({ ...u, error: 'load' })));
    return () => {
      dead = true;
      clearTimeout(r.blockT);
      clearTimeout(r.pauseT);
      clearTimeout(r.premT);
      hold(false);
      try {
        r.p?.destroy?.();
      } catch {}
      Object.assign(r, { p: null, ready: false, vid: null, state: -1, raw: 0, base: 0, want: null, wantPlay: false });
      host.textContent = '';
    };
  }, [host, has]);

  // 別の動画に替える(プレーヤーはそのまま)
  useEffect(() => {
    if (!r.ready || !videoId || r.vid === videoId) return;
    r.vid = videoId;
    Object.assign(r, { raw: 0, base: 0, want: null, wantPlay: false, state: 5 });
    r.p.cueVideoById?.(videoId);
    setUi((u) => ({ ...u, state: 5, blocked: false, error: null, premium: null }));
  }, [videoId, ui.ready]);

  return { setHost, ui, api: api.current };
}

// ---------------------------------------------------------------- 譜面の行と曲の時刻を結びつける

// 戻り値: { base: 'yt' | 'album', vid, src, lines, hit, act: 原曲で歌っている区間(自分の歌の録音を合わせるときの見本) } か { none: true, soft: 通信できなかった }
// lyricsFirst: 時刻つき歌詞を先に探す(自分の歌の録音を合わせるとき。動画の時刻である必要は無く、文字ごとの長さまで分かる歌詞のほうがよく合う)
async function buildTiming(song, lines, { lyricsFirst = false } = {}) {
  let soft = false;
  // この曲がコード進行メモ倉庫にもあれば、その曲データ(動画の時刻そのもの)を使う
  const fromMc = async () => {
    const mcSlug = song.source === 'mcmemo' ? song.sourceId : (song.sources || []).find((s) => s.source === 'mcmemo')?.id;
    if (!mcSlug) return null;
    try {
      const r = await api('sheet', { source: 'mcmemo', id: mcSlug, title: song.title, artist: song.artist });
      if (r?.mc?.sections?.length) {
        // 文字ごとの時刻つき歌詞は、候補の中からこの動画の時刻にいちばん合うものを使う(音源の版ごとに時刻が違う)
        let krcs = null;
        let krc = null;
        try {
          krcs = await krcCandidates({ title: song.title, artist: song.artist || '', durationMs: song.durationMs || 0 });
        } catch {}
        if (!krcs?.length) {
          try {
            krc = krcToSynced((await api('lyrics_krc', { title: song.title, artist: song.artist || '', durationMs: song.durationMs || 0 })).lines);
          } catch {}
        }
        const rows = mcToSheet(r.mc, { krc: krc?.length ? krc : null, krcs: krcs?.length ? krcs : null }).rows;
        const direct = song.source === 'mcmemo' ? mcDirect(rows, lines) : null;
        const res = direct ? { lines: direct, hit: 1 } : alignLines(lines, mcSyncedLines(rows));
        // offset: 曲データの時刻は「曲が鳴り始めたところ」が基準で、動画では曲の前に映像だけの場面があることがある(MV の冒頭のドラマなど)。
        // そのぶん(timeOffset 秒)動画の時刻は後ろにずれている。運命さがし(マカロニえんぴつ)は 16.9 秒
        if (res) return { base: 'yt', vid: r.mc.youtubeVideoId || null, offset: Number(r.mc.timeOffset) || 0, src: 'mc', lines: res.lines, hit: res.hit, act: mcSpans(rows) };
      }
    } catch {
      soft = true;
    }
    return null;
  };
  // 時刻つき歌詞(文字ごと → 行ごと)。時刻は原曲の音源のもの
  const fromLyrics = async () => {
    try {
      const f = await findLyrics({ title: song.title, artist: song.artist, durationMs: song.durationMs });
      if (f?.synced) {
        const res = alignLines(lines, syncedLines(f.synced));
        if (res) return { base: 'album', vid: null, src: f.wordTimed ? 'krc' : 'lrc', lines: res.lines, hit: res.hit, act: vocalSpans(f.synced) };
      }
    } catch {
      soft = true;
    }
    return null;
  };
  for (const from of lyricsFirst ? [fromLyrics, fromMc] : [fromMc, fromLyrics]) {
    const tm = await from();
    if (tm) return tm;
  }
  return { none: true, soft };
}

const timingSig = (song) => `${song.source}:${song.sourceId || ''}:${hash(song.sheet.text)}`;

// 譜面の行 ↔ 曲の時刻。作ったものは手元に置いておき、譜面が変わったら作り直す。
// voice: 自分の歌の録音を合わせるための時刻(時刻つき歌詞を先に探す。曲と合わせる用とは別に控える)
export async function loadTiming(song, lines, { voice = false } = {}) {
  const sig = timingSig(song);
  const key = (voice ? 'tv1:' : 'tm3:') + song.id; // tm3: 曲の頭のずれ(offset)を足した版
  let tm = await local.get(key);
  // 見つからなかった曲は3日、行ごとの時刻しか無かった曲は7日たったら、もう一度探す(歌詞のデータがあとから増えることがある)
  const age = Date.now() - (tm?.at || 0);
  if (!tm || tm.sig !== sig || (tm.none && age > 3 * 864e5) || (tm.src === 'lrc' && age > 7 * 864e5)) {
    tm = { ...(await buildTiming(song, lines, { lyricsFirst: voice })), sig, at: Date.now() };
    if (!tm.soft) local.set(key, tm);
  }
  return tm;
}

// ---------------------------------------------------------------- 曲の画面から使う

// scrollApi: useAutoScroll の戻り値を入れておく ref(このフックの時計を自動スクロールに渡すので、順番の都合で ref 経由)
// own: useOwnAudio の戻り値(自分の音源)。semis: いまのキー(自分の音源はそのキーで流す)
export function useSongMusic({ song, st, setSt, lines, bpm, totalBeats, scrollApi, own, semis = 0, voice = 'orig' }) {
  const on = !!st.ytOn;
  // 自分の音源があれば、それを流す(YouTube にしたいときは settings.musicSrc = 'yt')
  const mine = !!own?.own && st.musicSrc !== 'yt';
  const video = !mine && st.yt?.id ? st.yt : null;
  // 動画(音源)ごとの合わせ込み: pts = 「譜面の時刻 t のところは、動画では off 秒ずれている」の目印(歌に合わせるで作る)。
  // 1か所なら全体を同じだけずらし、何か所かあれば、あいだはなめらかにつなぐ(前奏や間奏の長さが違う動画・テンポの揺れる曲でも合う)
  const fixKey = mine ? 'own:' + own.own.fp : video ? video.id : null;
  const fix = (fixKey && st.ytFix?.[fixKey]) || null;
  const pts = fix?.pts || [];
  const offAt = (t) => {
    if (!pts.length) return 0;
    if (t <= pts[0].t) return pts[0].off;
    for (let k = 0; k < pts.length - 1; k++) {
      const a = pts[k];
      const b = pts[k + 1];
      if (t <= b.t) return a.off + ((t - a.t) / Math.max(0.01, b.t - a.t)) * (b.off - a.off);
    }
    return pts[pts.length - 1].off;
  };
  const [timing, setTiming] = useState(null);
  const [cands, setCands] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  // 動画の窓: small | big(画面を上下に分ける) | hidden。前に選んだ大きさを覚えておく
  const [mode, setModeState] = useState(() => (['small', 'big', 'hidden'].includes(getPrefs().ytMode) ? getPrefs().ytMode : 'small'));
  const setMode = (m) => {
    setModeState(m);
    setPrefs({ ytMode: m });
  };
  const [speed, setSpeedState] = useState(1);
  const [syncing, setSyncing] = useState(false);
  const [tip, setTip] = useState(() => !getPrefs().musicTapSeen);
  // 「Premium が届いていません」の案内は、「あとで」を押したらこの端末では3日出さない(曲を開くたびに出ないように)
  const [prefsNow] = usePrefs();
  const premHidden = Date.now() - (prefsNow.ytPremHideAt || 0) < 3 * 864e5;
  const bad = useRef(new Set()); // この端末で流せなかった動画
  const live = useRef({});

  const yt = useYouTube(on && !mine ? video?.id : null, {
    onPlay: () => {
      const s = scrollApi.current;
      if (s && !s.isPlaying()) s.start();
    },
    onPause: () => {
      const s = scrollApi.current;
      if (s?.isPlaying()) s.stop();
    },
    onError: (code, vid) => {
      scrollApi.current?.stop();
      bad.current.add(vid);
      const v = live.current.video;
      if (v?.id === vid && v.by === 'auto') {
        toast('この動画はアプリの中では流せないので、別の動画を探します');
        live.current.findVideo({ skip: vid });
      } else
        setErr(
          code === 101 || code === 150
            ? 'この動画は、アプリの中では流せませんでした（持ち主がほかのサイトでの再生を止めています）。別の動画を選んでください'
            : code === 100
              ? 'この動画は見つかりませんでした（消されたか、非公開です）。別の動画を選んでください'
              : 'この動画を流せませんでした。別の動画を選んでください',
        );
    },
  });

  // 自分の音源(流し終わったら譜面も止める)
  const mp = useOwnPlayer(on && mine ? own.rec : null, { semis, voice, onEnd: () => scrollApi.current?.stop() });
  const player = mine ? mp : yt;

  // 譜面の行 ↔ 曲の時刻。作ったものは手元に置いておき、譜面が変わったら作り直す。
  // 自分の音源は原曲(アルバム)の音なので、時刻つき歌詞(原曲の時刻)を先に探す
  const sig = useMemo(() => timingSig(song), [song.source, song.sourceId, song.sheet.text]);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    setTiming(null);
    loadTiming(song, lines, { voice: mine })
      .catch(() => ({ none: true, soft: true }))
      .then((tm) => alive && setTiming(tm));
    return () => {
      alive = false;
    };
  }, [on, song.id, sig, mine]);

  // 動画の候補を探して、並べ直す
  const loadCands = async (tm = timing) => {
    const r = await api('yt_search', { title: baseTitle(song.title), artist: song.artist || '' }, { url: YT_FN_URL });
    const ranked = rankVideos(r.items || [], {
      title: baseTitle(song.title),
      artist: song.artist || '',
      durSec: song.durationMs ? song.durationMs / 1000 : null,
      exact: tm?.base === 'album',
    }).filter((v) => v.score > -20);
    // コード進行メモ倉庫の時刻は、その動画の時刻。いちばん上に置く
    const mine = tm?.vid ? ranked.find((v) => v.id === tm.vid) || { id: tm.vid, title: song.title, channel: '', dur: 0, score: 1 } : null;
    const all = mine ? [{ ...mine, timed: true }, ...ranked.filter((v) => v.id !== mine.id)] : ranked;
    setCands(all);
    return all;
  };
  const finding = useRef(false);
  const findVideo = async ({ skip = null } = {}) => {
    if (finding.current) return;
    finding.current = true;
    setBusy(true);
    setErr(null);
    try {
      const tm = live.current.timing;
      let pick = null;
      if (tm?.vid && tm.vid !== skip && !bad.current.has(tm.vid)) {
        // コード進行メモ倉庫の動画も、検索の候補にあれば本当の題名・チャンネルを使う(確かめてもらうときに出す)
        let all = live.current.cands;
        if (!all) all = await loadCands(tm).catch(() => null);
        const hit = all?.find((v) => v.id === tm.vid && v.channel);
        pick = hit || { id: tm.vid, title: song.title, channel: '', dur: 0 };
      }
      else {
        const all = live.current.cands || (await loadCands(tm));
        pick = all.find((v) => v.id !== skip && !bad.current.has(v.id) && (v.timed || v.score > 0)) || null;
      }
      if (pick) setSt({ yt: { id: pick.id, title: pick.title || song.title, channel: pick.channel || '', dur: pick.dur || 0, by: 'auto' } });
      else {
        if (lib.get(song.id)?.settings?.yt) setSt({ yt: null });
        setErr('原曲の動画が見つかりませんでした。YouTube のリンクを貼ると、その動画で流せます');
      }
    } catch (e) {
      setErr(`動画を探せませんでした（${e.message}）`);
    } finally {
      finding.current = false;
      setBusy(false);
    }
  };
  live.current = { video, timing, cands, findVideo };

  useEffect(() => {
    if (on && !mine && timing && !video && !err) findVideo();
  }, [on, mine, timing, video?.id]);

  // リンクで選んだ動画などは、流れ始めてから長さと題名が分かる
  useEffect(() => {
    if (!on || !video || yt.ui.state !== 1) return;
    const d = Math.round(yt.api.duration());
    const title = yt.api.title();
    const patch = {};
    if (d && !video.dur) patch.dur = d;
    if (title && (!video.title || video.by === 'url') && video.title !== title) patch.title = title;
    if (Object.keys(patch).length) setSt({ yt: { ...video, ...patch } });
  }, [on, video?.id, yt.ui.state]);

  const saveFix = (patch) => {
    if (!fixKey) return;
    const all = { ...(st.ytFix || {}) };
    all[fixKey] = { ...(all[fixKey] || {}), ...patch };
    // 動画(音源)ごとの合わせ込みは、曲ごとに3つぶんまで覚える
    const keys = Object.keys(all);
    if (keys.length > 3) for (const k of keys.slice(0, keys.length - 3)) if (k !== fixKey) delete all[k];
    setSt({ ytFix: all });
  };

  // 自動スクロールの時計: 行の頭の時刻(ずれの直しを足したもの)を目印にする
  const anchors = useMemo(() => {
    if (timing?.lines) return timing.lines.map((L, i) => (L ? { line: i, t: L.t + offAt(L.t) } : null)).filter(Boolean);
    return fix?.anchors || [];
  }, [timing, fix?.pts, fix?.anchors]);
  const dur = mine ? own.own.dur || 0 : video?.dur || (song.durationMs ? song.durationMs / 1000 : 0);
  // 時刻が何も分からない曲は、譜面全体を動画の長さに割り振る(大きく外れるときは BPM どおり)
  const even = dur && totalBeats ? totalBeats / dur : 0;
  const bps = !anchors.length && even && even > (bpm / 60) * 0.6 && even < (bpm / 60) * 1.7 ? even : bpm / 60;
  const pa = player.api;
  const ready = mine ? !!own.rec : !!video;
  // 曲の頭のずれ: その動画で曲が鳴り始める時刻。譜面の時計は「曲の時刻」(= 動画の時刻 − intro)で動かす。
  // 曲の前の映像だけの場面のあいだ、譜面は1行目で待つ。自分の音源(原曲そのもの)と、ほかの動画では 0
  const intro = !mine && timing?.base === 'yt' && timing.offset && video?.id === timing.vid ? timing.offset : 0;
  const songTime = () => pa.time() - intro;
  const clock =
    on && ready
      ? { time: songTime, seekTime: (t) => pa.seek(t + intro), play: pa.play, pause: pa.pause, ended: pa.ended, duration: () => (pa.duration() || dur) - intro, anchors, bps, sync: syncing }
      : null;

  const nextT = (i) => {
    const ls = timing?.lines;
    if (!ls) return null;
    for (let j = i + 1; j < ls.length; j++) if (ls[j]) return ls[j].t;
    return null;
  };

  // 譜面を押した。hit: { i, k, pos, onChord }。beat: その場所の拍(時刻の分からない行で使う)
  // opt.lead: 押した場所の何秒前から流すか(歌い始め・サビの頭から聴くときは、少し手前から)
  const tap = (hit, beat, opt = {}) => {
    const s = scrollApi.current;
    if (!ready) {
      if (mine)
        toast(own.status === 'missing' ? 'この曲の音源は、まだこの端末にありません。下の「曲」から音源のファイルを選んでください' : '音源を準備しています。少し待ってから押してください');
      else toast(err ? '動画がまだ決まっていません。下の「曲」から動画を選んでください' : '動画を準備しています。少し待ってから押してください');
      return;
    }
    const L = timing?.lines?.[hit.i] || null;
    const t = L ? tapTime(L, lines[hit.i], hit, nextT(hit.i)) : null;
    if (syncing) {
      // 歌に合わせる: いま流れている位置が、押した歌詞の位置
      const now = songTime() - REACT * speed;
      if (timing?.lines) {
        if (t == null) {
          toast('この行は時刻が分からないので、歌詞のある行を押してください');
          return;
        }
        // 近く(10秒以内)の目印は置きかえ、前後と順番が食い違う目印は外す
        const next = pts.filter((q) => Math.abs(q.t - t) > 10 && ((q.t < t && q.t + q.off < now) || (q.t > t && q.t + q.off > now)));
        next.push({ t: Math.round(t * 100) / 100, off: Math.round((now - t) * 100) / 100 });
        next.sort((a, b) => a.t - b.t);
        saveFix({ pts: next.slice(-12) });
        setSyncing(false);
        toast(next.length > 1 ? `ここに合わせました（${next.length}か所め。あいだは自動でつなぎます）` : 'ここに合わせました。ずれてきたら、その場所でもう一度「合わせる」');
      } else {
        const i = hit.i;
        const next = (fix?.anchors || []).filter((a) => a.line !== i && ((a.line < i && a.t < now) || (a.line > i && a.t > now)));
        next.push({ line: i, t: +now.toFixed(2) });
        next.sort((a, b) => a.t - b.t);
        saveFix({ anchors: next });
        toast(`この行を ${mmss(now)} に合わせました`, { ms: 1400 });
      }
      return;
    }
    if (tip) {
      setTip(false);
      setPrefs({ musicTapSeen: true });
    }
    s?.playFrom({ beat, time: t != null ? Math.max(0, t + offAt(t) - (opt.lead ?? LEAD)) : null });
  };
  // 全体を少しだけ早く・遅く(目印が無ければ、全体をずらす目印を1つ置く)
  const nudge = (d) => {
    const r = (x) => Math.round(x * 100) / 100;
    saveFix({ pts: pts.length ? pts.map((q) => ({ t: q.t, off: r(q.off + d) })) : [{ t: 0, off: r(d) }] });
  };

  const toggle = (want = !on) => {
    scrollApi.current?.stop();
    setSyncing(false);
    setErr(null);
    setSt(want ? { ytOn: true, recOn: false } : { ytOn: false });
  };
  // 流す音を選ぶ: 'own'(自分の音源) | 'yt'(YouTube)
  const setSource = (src) => {
    if ((src === 'own') === mine) return;
    scrollApi.current?.stop();
    setSyncing(false);
    setErr(null);
    setSt({ musicSrc: src === 'yt' ? 'yt' : null, ytOn: true, recOn: false });
  };
  const pick = (v, by = 'user') => {
    scrollApi.current?.stop();
    setSyncing(false);
    setErr(null);
    setSt({ yt: { id: v.id, title: v.title || '', channel: v.channel || '', dur: v.dur || 0, by } });
  };
  // 自動で選んだ動画を「これで合っている」にする
  const okVideo = () => video && setSt({ yt: { ...video, ok: true } });
  const pickUrl = (text) => {
    const id = parseYouTubeId(text);
    if (!id) {
      toast('YouTube のリンクを読み取れませんでした', { kind: 'error' });
      return false;
    }
    pick({ id, title: '', channel: '', dur: 0 }, 'url');
    return true;
  };
  const setSpeed = (v) => {
    setSpeedState(v);
    player.api.setRate(v);
  };
  // 流す音を切りかえたら、選んでいた速さをそのまま使う
  useEffect(() => {
    if (mine && speed !== 1) mp.api.setRate(speed);
  }, [mine]);
  const startSync = () => {
    setSyncing(true);
    const s = scrollApi.current;
    if (s && !s.isPlaying()) s.start();
  };

  // 動画(音源)と時刻の出どころが食い違うとき(別の動画・長さの違う版)は、ずれているかもしれない
  const albumDur = song.durationMs ? song.durationMs / 1000 : 0;
  const srcDur = mine ? own.own.dur || 0 : video?.dur || 0;
  const mismatch =
    !!timing?.lines &&
    ready &&
    !pts.length &&
    ((timing.base === 'yt' && (mine || timing.vid !== video.id)) || (timing.base === 'album' && albumDur > 0 && srcDur > 0 && Math.abs(srcDur - albumDur) > 2.5));
  const ownStatus = !mine
    ? null
    : own.status === 'check'
      ? { kind: 'busy', text: '音源を確かめています…' }
      : own.status === 'down'
        ? { kind: 'busy', text: `音源をこの端末に持ってきています… ${Math.round(own.prog * 100)}%（はじめの1回だけ）` }
        : own.status === 'missing'
          ? { kind: 'error', text: 'この曲の音源は、まだこの端末にありません（ほかの端末から送れていません）。ここでも使うときは、ファイルを選んでください', action: 'own' }
          : own.status === 'error'
            ? { kind: 'error', text: `音源を取ってこられませんでした（${own.err}）`, action: 'retryOwn' }
            : mp.ui.error
              ? { kind: 'error', text: 'この音源のファイルを読めませんでした。別のファイルを選んでください', action: 'own' }
              : !mp.ui.ready
                ? { kind: 'busy', text: '音源を読み込んでいます…' }
                : null;
  const status = ownStatus
    ? ownStatus
    : busy
    ? { kind: 'busy', text: '原曲の動画を探しています…' }
    : err && !mine
      ? { kind: 'error', text: err, action: 'pick' }
      : !mine && yt.ui.error === 'load'
        ? { kind: 'error', text: 'YouTube を読み込めませんでした。通信を確かめてください' }
        : !ready
          ? { kind: 'busy', text: '歌詞の時刻を調べています…' }
          : syncing
            ? { kind: 'sync', text: timing?.lines ? '曲を流しながら、いま歌っている歌詞をタップ（その場所に合わせます）' : '曲を流しながら、歌い出した行をタップ（何か所か押すと、その時刻を覚えます）', action: 'syncEnd' }
            : !mine && yt.ui.blocked
              ? { kind: 'warn', text: '動画が始まらないときは、動画の ▶ を押してください（iPhone・iPad は最初の1回だけ必要です）' }
              : !mine && video?.by === 'auto' && !video.ok
                ? { kind: 'tip', text: `流す動画:「${video.title || song.title}」${video.channel ? `（${video.channel}）` : ''}`, action: 'confirm' }
              : !timing
                ? { kind: 'busy', text: '歌詞の時刻を調べています…' }
                : timing.none && !anchors.length
                  ? { kind: 'warn', text: 'この曲は歌詞の時刻が見つかりませんでした。「合わせる」を押して、歌い出した行をタップすると覚えます', action: 'sync' }
                  : mismatch
                    ? { kind: 'warn', text: `${mine ? '音源' : '動画'}と譜面がずれるときは「合わせる」を押して、いま歌っている歌詞をタップしてください`, action: 'sync' }
                    : !mine && yt.ui.premium === false && !premHidden
                      ? { kind: 'warn', text: 'この画面の YouTube に、自分の Premium が届いていないようです（広告が出ることがあります）', action: 'premium' }
                    : tip
                      ? { kind: 'tip', text: mine ? `歌詞やコードを押すと、そこから自分の音源が流れます${semis ? `（キー ${signed(semis)} の高さで）` : ''}` : '歌詞やコードを押すと、そこから曲が流れます' }
                      : null;

  return {
    on,
    video,
    mine,
    anchors, // 行の頭の時刻(ずれの直しを足したもの) [{ line, t }]
    clock,
    tap,
    toggle,
    syncing,
    dock: {
      yt,
      player,
      mine,
      onOk: okVideo,
      ownName: mine ? own.own.name : '',
      semis,
      video,
      mode: !mine && yt.ui.blocked && mode === 'hidden' ? 'small' : mode,
      setMode,
      speed,
      setSpeed,
      status,
      onSync: startSync,
      onSyncEnd: () => setSyncing(false),
      onPremHide: () => setPrefs({ ytPremHideAt: Date.now() }),
    },
    panel: {
      video,
      mine,
      own,
      setSource,
      cands,
      loadCands: () => (cands ? null : loadCands().catch((e) => setErr(`動画を探せませんでした（${e.message}）`))),
      pick,
      pickUrl,
      pts,
      nudge,
      hasTiming: !!timing?.lines,
      anchors: fix?.anchors?.length || 0,
      resetFix: () => saveFix({ pts: [], anchors: [] }),
      onSync: startSync,
      speed,
      setSpeed,
      mode,
      setMode,
      src: timing?.lines ? timing.src : null,
    },
  };
}

// ---------------------------------------------------------------- 動画の窓と、再生位置のつまみ

// 動画の窓。
//  small: 小さい窓(指で動かすと、いちばん近い四すみに寄る)
//  big:   画面を上下に分けて、譜面の上(か下)に動画。境目のつまみを上下に動かすと大きさを変えられる
//  hidden: しまう(音だけ流す)
const SPLIT_MIN = 0.18;
const SPLIT_MAX = 0.72;
function VideoBox({ yt, video, mode, setMode }) {
  const [prefs] = usePrefs();
  const setP = setPrefs;
  const box = useRef(null);
  const drag = useRef(null);
  const [dragging, setDragging] = useState(false);
  const [live, setLive] = useState(null); // 動かしている最中の位置・高さ
  const pos = prefs.ytPos === 'bottom' ? 'bottom' : 'top';
  const split = live?.split ?? prefs.ytSplit ?? 0.36;
  const corner = prefs.ytCorner || 'tr';

  // 小さい窓を指で動かす
  const onGrip = (e) => {
    if (mode !== 'small' || e.button > 0) return;
    const r = box.current.getBoundingClientRect();
    drag.current = { kind: 'move', dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height, x0: e.clientX, y0: e.clientY, moved: false };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {}
    setDragging(true);
  };
  // 大きいときの境目
  const onHandle = (e) => {
    if (e.button > 0) return;
    const r = box.current.getBoundingClientRect();
    drag.current = { kind: 'split', y0: e.clientY, h0: r.height };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {}
    e.preventDefault();
    setDragging(true);
  };
  const onMove = (e) => {
    const d = drag.current;
    if (!d) return;
    const vh = window.innerHeight || 800;
    if (d.kind === 'move') {
      if (Math.abs(e.clientX - d.x0) + Math.abs(e.clientY - d.y0) > 6) d.moved = true;
      const x = Math.max(4, Math.min(window.innerWidth - d.w - 4, e.clientX - d.dx));
      const y = Math.max(4, Math.min(vh - d.h - 4, e.clientY - d.dy));
      d.last = { x, y };
      setLive(d.last);
    } else {
      const dy = e.clientY - d.y0;
      const h = d.h0 + (pos === 'top' ? dy : -dy);
      d.last = { split: Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, h / vh)) };
      setLive(d.last);
    }
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setDragging(false);
    if (!d) return;
    const live = d.last;
    if (d.kind === 'move' && live && d.moved) {
      const cx2 = live.x + d.w / 2;
      const cy2 = live.y + d.h / 2;
      const c = (cy2 < window.innerHeight / 2 ? 't' : 'b') + (cx2 < window.innerWidth / 2 ? 'l' : 'r');
      setP({ ytCorner: c });
    } else if (d.kind === 'split' && live?.split) setP({ ytSplit: Math.round(live.split * 100) / 100 });
    setLive(null);
  };
  const style = mode === 'big' ? { '--yt-h': `${Math.round(split * 1000) / 10}dvh` } : live?.x != null ? { left: live.x + 'px', top: live.y + 'px', right: 'auto', bottom: 'auto' } : null;
  const handle = mode === 'big' && video ? html`<div className="yt-split-handle" onPointerDown=${onHandle} onPointerMove=${onMove} onPointerUp=${onUp} onPointerCancel=${onUp} role="separator" aria-label="動画の大きさ（上下に動かす）"><i></i></div>` : null;
  return html`<div
    ref=${box}
    className=${cx('yt-video', 'is-' + mode, !video && 'is-empty', 'at-' + pos, 'corner-' + corner, dragging && 'is-dragging')}
    style=${style}
  >
    ${pos === 'bottom' ? handle : null}
    <div className="yt-frame" ref=${yt.setHost}></div>
    ${video
      ? html`<div className="yt-video-bar">
          ${mode === 'small'
            ? html`<span className="yt-grip" onPointerDown=${onGrip} onPointerMove=${onMove} onPointerUp=${onUp} onPointerCancel=${onUp} aria-label="指で動かすと窓の場所を変えられます" title="ドラッグで場所を変える">⠿</span>`
            : null}
          <button onClick=${() => setMode(mode === 'big' ? 'small' : 'big')}>${mode === 'big' ? '小さく' : '大きく'}</button>
          ${mode === 'big'
            ? html`<button onClick=${() => setP({ ytPos: pos === 'top' ? 'bottom' : 'top' })} aria-label=${pos === 'top' ? '動画を譜面の下へ' : '動画を譜面の上へ'}>${pos === 'top' ? '下へ' : '上へ'}</button>`
            : null}
          <button onClick=${() => setMode('hidden')} aria-label="動画をしまう（音だけ）">しまう</button>
        </div>`
      : null}
    ${pos === 'top' ? handle : null}
  </div>`;
}

export function MusicDock({ yt, player, mine, onOk, semis, video, mode, setMode, speed, setSpeed, status, onSync, onSyncEnd, onPremHide, onPanel, onPickOwn, onRetryOwn, onKey }) {
  const [time, setTime] = useState({ t: 0, d: 0 });
  const [help, setHelp] = useState(false);
  useEffect(() => {
    const id = setInterval(() => setTime({ t: player.api.time(), d: player.api.duration() || video?.dur || 0 }), 250);
    return () => clearInterval(id);
  }, [video?.id, mine]);
  const can = mine ? player.ui.ready : !!video;
  const act =
    status?.action === 'sync'
      ? html`<button className="btn btn-sm btn-primary" onClick=${onSync}>合わせる</button>`
      : status?.action === 'syncEnd'
        ? html`<button className="btn btn-sm" onClick=${onSyncEnd}>おわる</button>`
        : status?.action === 'confirm'
          ? html`<span className="yt-confirm"><button className="btn btn-sm btn-primary" onClick=${onOk}>これでOK</button><button className="btn btn-sm" onClick=${onPanel}>ちがう</button></span>`
        : status?.action === 'pick'
          ? html`<button className="btn btn-sm btn-primary" onClick=${onPanel}>動画を選ぶ</button>`
          : status?.action === 'own'
            ? html`<button className="btn btn-sm btn-primary" onClick=${onPickOwn}>ファイルを選ぶ</button>`
            : status?.action === 'retryOwn'
              ? html`<button className="btn btn-sm btn-primary" onClick=${onRetryOwn}>もう一度</button>`
              : status?.action === 'premium'
                ? html`<span className="yt-confirm"><button className="btn btn-sm btn-primary" onClick=${() => setHelp(true)}>直し方</button><button className="btn btn-sm" onClick=${onPremHide}>あとで</button></span>`
                : null;
  return html`<${React.Fragment}>
    ${mine ? null : html`<${VideoBox} yt=${yt} video=${video} mode=${mode} setMode=${setMode} />`}
    ${mine ? null : html`<${PremiumHelp} open=${help} onClose=${() => setHelp(false)} premium=${yt.ui.premium} />`}
    <div className="rec-dock yt-dock">
      ${status ? html`<div className=${cx('yt-status', 'is-' + status.kind)} role="status"><span>${status.text}</span>${act}</div>` : null}
      <div className="rec-row">
        ${mine ? html`<span className="own-badge" title="自分の音源（広告なし）" aria-label="自分の音源で流しています"><${Icon} name="music" size=${15} /></span>` : null}
        ${!mine && yt.ui.premium
          ? html`<button className="prem-badge" onClick=${() => setHelp(true)} title="自分の YouTube Premium で流れています（広告なし）" aria-label="自分の YouTube Premium で流れています（広告なし）">Premium</button>`
          : null}
        <span className="rec-time">${mmss(time.t)}</span>
        <input type="range" className="rec-seek" min="0" max=${time.d || 0} step="0.5" value=${Math.min(time.t, time.d || 0)} disabled=${!can} onInput=${(e) => player.api.seek(Number(e.target.value))} aria-label="曲の再生位置" />
        <span className="rec-time">${mmss(time.d)}</span>
        ${mine && semis
          ? html`<button className="chip chip-sm rec-speed is-on" onClick=${onKey} aria-label=${`キー ${signed(semis)} の高さで流しています（押すとキーを変える）`}>${signed(semis)}</button>`
          : null}
        <${SpeedChip} speed=${speed} setSpeed=${setSpeed} rates=${mine ? OWN_RATES : YT_RATES} prefKey=${mine ? 'lastRateOwn' : 'lastRate'} fallback=${mine ? 0.7 : 0.75} disabled=${!can} />
        ${!mine && video && mode === 'hidden'
          ? html`<button className="icon-btn rec-mini" onClick=${() => setMode('small')} aria-label="動画を出す"><${Icon} name="video" size=${18} /></button>`
          : null}
      </div>
    </div>
  </${React.Fragment}>`;
}

// ---------------------------------------------------------------- 自分の YouTube Premium を、この画面の動画に効かせる
//
// 埋め込んだ YouTube は、その枠に youtube.com のログイン(Cookie)が届いたときだけ「自分の YouTube(Premium)」になる(2026-12-14 に調べた結果)。
//  - パソコンの Chrome: よそのサイトの Cookie を通すので、youtube.com にログインしていれば届く(実際に確かめた)
//  - iPhone・iPad の Safari のタブ: 「サイト越えトラッキングを防ぐ」をオフ＋Safari で youtube.com にログインすれば届く見込み
//  - iPhone・iPad のホーム画面アプリ: Safari とログインの置き場が別で、設定をオフにしても届かないという報告が多い(実機で要確認)
// youtube.com への普通のリンクは iPhone では YouTube アプリが横取りする(さっき YouTube アプリへ飛んだ原因)。?noapp=1 を付けるとブラウザのまま開く

const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isStandalone = () => window.matchMedia?.('(display-mode: standalone)').matches || !!navigator.standalone;
const YT_LOGIN = 'https://www.youtube.com/?noapp=1';
const CHECK_PAGE = './premium.html';

// premium: true(効いている) | false(届いていない) | null(まだ分からない。曲を流すと分かる)
export function PremiumHelp({ open, onClose, premium = null }) {
  const where = deviceLabel();
  const seen = getPrefs().ytPremSeen;
  const now = premium ?? (seen && seen.where === where ? seen.ok : null);
  const ios = isIOS();
  const app = isStandalone();
  const appUrl = new URL('./', location.href).href;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(appUrl);
      toast('ひきがたりの住所をコピーしました。Safari の住所の欄に貼ってください');
    } catch {
      prompt('この住所を Safari に貼ってください', appUrl);
    }
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="YouTube Premium（広告なし）">
    ${now === true
      ? html`<p className="prem-now">この画面の YouTube は、自分の Premium で流れています（広告なし）</p>`
      : now === false
        ? html`<p className="prem-now is-bad">この画面の YouTube に、自分の Premium が届いていないようです（広告が出ることがあります）</p>`
        : html`<p className="prem-now">曲を流すと、Premium が届いているかがここに出ます</p>`}
    <p className="panel-note">いまの開き方: <b>${where}</b></p>
    <p className="panel-lead">譜面の上の動画は、YouTube を<b>この画面に埋め込んで</b>います。埋め込んだ YouTube に、自分の YouTube のログイン（Premium）が届けば広告は出ません。歌詞やコードを押すとその場所へ飛ぶ使い方は、そのままです。</p>
    ${ios && app
      ? html`<div className="panel-field">
          <div className="panel-field-label">ホーム画面のアプリで使っているとき</div>
          <p className="panel-note">iPhone・iPad では、ホーム画面のアプリは Safari とログインの置き場が別で、埋め込んだ YouTube にログインが届かないことが多いです。<b>いちばん確実なのは、Safari のタブでひきがたりを使う方法</b>です。</p>
          <ol className="prem-steps">
            <li>設定アプリ → <b>アプリ</b> → <b>Safari</b> → 「<b>サイト越えトラッキングを防ぐ</b>」をオフ</li>
            <li>下の「Safari で開く」で、ひきがたりを Safari で開く（開かなければ「住所をコピー」して Safari に貼る）</li>
            <li>Safari のひきがたりで<b>合言葉</b>を入れる（ホーム画面のアプリとは保存場所が別なので、最初の1回だけ。曲や設定はそのまま戻ります）</li>
            <li>Safari で youtube.com に Premium のアカウントでログインしておく（ひきがたりの「設定 → YouTube Premium → くわしく」の「YouTube にログイン」から）</li>
            <li>曲を流して、下の欄に「<b>Premium</b>」と出れば完了</li>
          </ol>
          <div className="row-gap">
            <a className="btn btn-primary" href=${'x-safari-' + appUrl}>Safari で開く</a>
            <button className="btn" onClick=${copy}>住所をコピー</button>
          </div>
          <p className="panel-note">ホーム画面から Safari のタブで開くアイコンも作れます（iOS 26 から）: Safari でひきがたりを開く → 共有 → 「ホーム画面に追加」→ 「<b>Web アプリとして開く</b>」をオフ → 追加。</p>
          <p className="panel-note">ホーム画面のアプリのまま試すなら: 1 の設定をオフにしたうえで <a href=${YT_LOGIN} target="_blank" rel="noopener">YouTube にログイン</a> を押してログインし、開いた画面を閉じてから曲を流してください。「Premium」と出れば、このまま使えます。</p>
        </div>`
      : ios
        ? html`<div className="panel-field">
            <div className="panel-field-label">iPhone・iPad の Safari でのやり方</div>
            <ol className="prem-steps">
              <li>設定アプリ → <b>アプリ</b> → <b>Safari</b> → 「<b>サイト越えトラッキングを防ぐ</b>」をオフ</li>
              <li>下の「YouTube にログイン」で、Premium のアカウントでログインする（Safari のまま開きます。右上が自分のアカウントになっていれば、もう済んでいます）</li>
              <li>このタブに戻って読み込み直し、曲を流す。下の欄に「<b>Premium</b>」と出れば完了</li>
            </ol>
            <div className="row-gap"><a className="btn btn-primary" href=${YT_LOGIN} target="_blank" rel="noopener">YouTube にログイン</a></div>
            <p className="panel-note">ホーム画面から このタブの開き方でひきがたりを開くには（iOS 26 から）: 共有 → 「ホーム画面に追加」→ 「<b>Web アプリとして開く</b>」をオフ → 追加。</p>
          </div>`
        : html`<div className="panel-field">
            <div className="panel-field-label">この端末でのやり方</div>
            <ol className="prem-steps">
              <li>このブラウザで <a href=${YT_LOGIN} target="_blank" rel="noopener">youtube.com</a> を開き、Premium のアカウントでログインしておく</li>
              <li>この画面に戻って、曲を流す。下の欄に「<b>Premium</b>」と出れば完了</li>
            </ol>
            <p className="panel-note">それでも届かないときは、ブラウザで youtube.com の Cookie を許可してください（Chrome: 設定 → プライバシーとセキュリティ → サードパーティ Cookie → 「サードパーティ Cookie の使用を許可するサイト」に [*.]youtube.com を足す）。</p>
          </div>`}
    <div className="row-gap"><a className="btn" href=${CHECK_PAGE}>確認ページで確かめる</a></div>
    <p className="panel-note">確認ページは合言葉なしで、いまの開き方のまま調べられます（流している曲は止まります。「ひきがたりに戻る」で元の画面へ）。</p>
    <p className="panel-note">${ios ? '「サイト越えトラッキングを防ぐ」をオフにすると、ほかのサイトでも広告会社にサイトをまたいで追われやすくなります。' : ''}設定を変えたくないときは、自分の音源（「曲」→ 音源ファイルを選ぶ）なら広告なしで、歌詞を押して飛ぶのも同じように使えます。広告そのものをアプリで消したり飛ばしたりすることは、YouTube の決まりでできません。Premium Lite の場合、音楽の動画には広告が出ます。</p>
  </${Sheet}>`;
}

// ---------------------------------------------------------------- 設定のパネル

// 自分の音源の置き場所
function ownWhere(own) {
  const o = own.own;
  if (o.path) return 'この端末とクラウド（ほかの端末でも流せます）';
  if (own.up?.prog != null) return `ほかの端末でも使えるよう、クラウドに送っています… ${Math.round(own.up.prog * 100)}%`;
  if (own.up?.err) return 'この端末だけ（クラウドに送れませんでした）';
  if (o.size > CLOUD_MAX) return 'この端末だけ（40MBより大きいので、クラウドには置けません）';
  if (own.status === 'missing') return 'ほかの端末にだけあります';
  return 'この端末だけ';
}

// 曲と合わせるのパネルの下: Premium の効き具合と直し方への入口
function PremiumLine() {
  const [open, setOpen] = useState(false);
  const seen = getPrefs().ytPremSeen;
  const ok = seen && seen.where === deviceLabel() ? seen.ok : null;
  return html`<div className="menu-group">
    <button className="menu-item" onClick=${() => setOpen(true)}>
      <${Icon} name="video" />
      <span className="menu-item-text">YouTube Premium（広告なし）<small>${ok === true ? 'この端末では、自分の Premium で流れています' : ok === false ? 'この端末では届いていないようです。直し方を見る' : '動画に自分の Premium を効かせて、広告なしで流す'}</small></span>
    </button>
    <${PremiumHelp} open=${open} onClose=${() => setOpen(false)} />
  </div>`;
}

export function MusicPanel({ open, onClose, video, mine, own, setSource, onPickOwn, cands, loadCands, pick, pickUrl, pts, nudge, hasTiming, anchors, resetFix, onSync, speed, setSpeed, mode, setMode, src, onOff, onApple }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    if (open && !mine) loadCands();
  }, [open, mine]);
  const list = (cands || []).slice(0, 8);
  const off = pts.length === 1 ? pts[0].off : 0;
  const fixed = pts.length > 0 || anchors > 0;
  const offTxt = pts.length > 1 ? `${pts.length}か所で合わせています` : Math.abs(off) < 0.05 ? '' : `${off > 0 ? '譜面を遅く' : '譜面を早く'} ${Math.abs(off).toFixed(1)}秒`;
  const o = own?.own || null;
  const removeOwn = () => {
    if (!confirm('この曲の音源を外しますか？（この端末とクラウドから消えます。元のファイルはそのままです）')) return;
    own.remove();
  };
  return html`<${Sheet} open=${open} onClose=${onClose} title="曲と合わせる">
    <p className="panel-lead">原曲を流しながら弾きます。<b>歌詞やコードを押すと、そこから曲が流れ</b>、譜面もいっしょに進みます。コードの押さえ方は、コードを<b>長押し</b>で見られます。</p>

    <div className="panel-field">
      <div className="panel-field-label">流す音</div>
      ${o
        ? html`<${Segmented}
            label="流す音"
            value=${mine ? 'own' : 'yt'}
            onChange=${setSource}
            options=${[
              { value: 'own', label: '自分の音源（広告なし）' },
              { value: 'yt', label: 'YouTube' },
            ]}
          />`
        : null}
      ${o && mine
        ? html`<div className="own-now">
              <span className="own-icon"><${Icon} name="music" size=${20} /></span>
              <span className="own-text">
                <b>${o.name.replace(/\.[^.]+$/, '')}</b>
                <small>${[o.dur ? mmss(o.dur) : '', o.size ? mb(o.size) : ''].filter(Boolean).join(' ・ ')}</small>
                <small>${ownWhere(own)}</small>
              </span>
            </div>
            <div className="row-gap">
              <button className="btn btn-sm" onClick=${onPickOwn}>別のファイルにする</button>
              ${own.up?.err && o.size <= CLOUD_MAX ? html`<button className="btn btn-sm" onClick=${own.retryUpload}>クラウドにもう一度送る</button>` : null}
              <button className="btn btn-sm btn-ghost" onClick=${removeOwn}>外す</button>
            </div>
            <p className="panel-note">キーを変えると、その高さで流れます（上の「キー」）。ゆっくりにしても音程は変わりません。広告は入りません。</p>`
        : !o
          ? html`<div className="own-cta">
              <b>広告なしで、1曲まるごと好きなキーで</b>
              <p>自分で持っている原曲のファイル（買った曲・CD から取り込んだ曲など）を入れると、広告なしで流せます。キーを変えればその高さで、ゆっくりにしても音程はそのままです。iPhone・iPad・パソコンのどれで入れても、ほかの端末でもそのまま流せます。</p>
              <button className="btn btn-primary" onClick=${onPickOwn}><${Icon} name="upload" size=${18} />音源ファイルを選ぶ</button>
              <small>Apple Music で聴いている曲は保護されていて使えません。iTunes Store で買った曲は、パソコンの Apple Music アプリ（または iTunes）でダウンロードすると、ファイルとして選べます。</small>
            </div>`
          : null}
    </div>

    <div className="panel-field">
      <div className="panel-field-label">曲と譜面がずれるとき<b className=${cx('speed-now', fixed && 'is-on')}>${hasTiming ? offTxt : anchors ? `${anchors}か所で合わせています` : ''}</b></div>
      <div className="row-gap">
        <button className="btn btn-primary" disabled=${mine ? !own?.rec : !video} onClick=${() => { onClose(); onSync(); }}>歌に合わせる</button>
        ${hasTiming
          ? html`<${React.Fragment}>
              <button className="btn" onClick=${() => nudge(-0.1)} aria-label="譜面を0.1秒早く">早く</button>
              <button className="btn" onClick=${() => nudge(0.1)} aria-label="譜面を0.1秒遅く">遅く</button>
            </${React.Fragment}>`
          : null}
        ${fixed ? html`<button className="btn btn-ghost" onClick=${resetFix}>元に戻す</button>` : null}
      </div>
      <p className="panel-note">
        「歌に合わせる」を押すと曲が流れるので、<b>いま歌っている歌詞をタップ</b>してください。${hasTiming ? '1回で全体が合います。曲の後ろのほうでまたずれてきたら、そこでもう一度（あいだは自動でつなぎます）。少しだけ直すときは「早く」「遅く」（0.1秒ずつ）。' : '歌い出しやサビの頭など何か所か押すと、あいだは自動でつなぎます。'}
        ${src === 'mc' ? 'この曲は、コードの鳴る時刻までデータがあるので、押したコードの瞬間から流れます。' : src === 'krc' ? 'この曲は、歌詞の1文字ずつの時刻があるので、押した文字から流れます。' : src === 'lrc' ? 'この曲は、歌詞の行ごとの時刻で合わせています（行の途中は見積もり）。' : ''}
      </p>
    </div>

    <div className="panel-field">
      <div className="panel-field-label">曲の速さ（音程はそのまま）</div>
      <${Segmented} label="曲の速さ" value=${speed} onChange=${(v) => { if (v !== 1) setPrefs({ [mine ? 'lastRateOwn' : 'lastRate']: v }); setSpeed(v); }} options=${(RATES.includes(speed) ? RATES : [...RATES, speed]).map((v) => ({ value: v, label: v === 1 ? 'そのまま' : `${v}×` }))} />
    </div>
    ${mine
      ? null
      : html`<${React.Fragment}>
          <div className="panel-field">
            <div className="panel-field-label">動画の窓</div>
            <${Segmented} label="動画の窓" value=${mode} onChange=${setMode} options=${[{ value: 'small', label: '小さく' }, { value: 'big', label: '大きく' }, { value: 'hidden', label: 'しまう（音だけ）' }]} />
          </div>
          ${video
            ? html`<div className="yt-now">
                <img src=${thumb(video.id)} alt="" width="96" height="54" />
                <span><b>${video.title || '（題名は流すと出ます）'}</b><small>${[video.channel, video.dur ? mmss(video.dur) : ''].filter(Boolean).join(' ・ ')}</small></span>
              </div>`
            : null}
          <div className="menu-group">
            <div className="menu-title">別の動画にする</div>
            ${!cands ? html`<p className="panel-note">動画を探しています…</p>` : null}
            ${list.map(
              (v) => html`<button key=${v.id} className=${cx('menu-item yt-cand', video?.id === v.id && 'is-on')} onClick=${() => video?.id !== v.id && pick(v)}>
                <img src=${thumb(v.id)} alt="" width="64" height="36" loading="lazy" />
                <span className="menu-item-text">${v.title}<small>${[v.channel, v.dur ? mmss(v.dur) : '', v.timed ? 'コードの時刻つき' : ''].filter(Boolean).join(' ・ ')}</small></span>
                ${video?.id === v.id ? html`<${Icon} name="check" />` : null}
              </button>`,
            )}
            <form className="yt-url" onSubmit=${(e) => { e.preventDefault(); if (pickUrl(url)) setUrl(''); }}>
              <input type="url" inputMode="url" placeholder="YouTube のリンクを貼る" value=${url} onInput=${(e) => setUrl(e.target.value)} aria-label="YouTube のリンク" />
              <button className="btn" type="submit" disabled=${!url.trim()}>この動画にする</button>
            </form>
          </div>
        </${React.Fragment}>`}

    <div className="menu-group">
      <button className="menu-item" onClick=${() => { onClose(); onApple(); }}><${Icon} name="headphones" /><span className="menu-item-text">Apple Music で原曲を開く<small>Music アプリで聴くとき（譜面とは連動しません）</small></span></button>
      <button className="menu-item" onClick=${() => { onClose(); onOff(); }}><${Icon} name="metronome" /><span className="menu-item-text">曲と合わせるのをやめる（BPMで流す）</span></button>
    </div>
    ${mine
      ? null
      : html`<${PremiumLine} />`}
  </${Sheet}>`;
}
