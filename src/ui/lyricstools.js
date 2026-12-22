// 歌詞まわりの道具
// ・歌詞を正しくする: 譜面の歌詞を、正しい歌詞(LRCLIB=Spotify・Apple Music と同じ歌詞が多い公開データ / 歌ネット など)に合わせて直す。
//   コードと小節線は同じ単語・文字の上に残す。開いたときに裏で比べて、違う行があれば曲の情報の下で知らせる
// ・歌い方メモ(洋楽の読み方): 英語の行の下に「実際に聞こえる音のカタカナ」「和訳」「コツ」(AI)と、自分の書き込み(メモ)
import React, { useEffect, useMemo, useRef, useState } from 'react';
import htm from 'htm';
import { Icon } from './icons.js';
import { Sheet, Switch, toast } from './common.js';
import { api, apiLines } from '../lib/api.js';
import { YT_FN_URL, YAKU_FN_URL } from '../config.js';
import { lib, local } from '../lib/store.js';
import { cx, baseTitle } from '../lib/util.js';
import { officialLyrics } from '../lib/lyrics.js';
import { lyricFix, applyChanges, wordDiff, lineKey, isWestern } from '../music/lyricfix.js';
import { holdPlayback, releasePlayback } from '../lib/sound.js';
const html = htm.bind(React.createElement);

function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

const plainOf = (l) => (l.segs || []).map((s) => s.t).join('').trim();

// 譜面の歌詞は洋楽か(英語などの行が半分以上)
export function sheetIsWestern(lines) {
  return isWestern(lines.filter((l) => l.type === 'lyric').map(plainOf));
}

// ---------------------------------------------------------------- 正しい歌詞と比べる

// 曲を開いたら、裏で正しい歌詞と比べる(同じ譜面では1回だけ。7日たったら比べ直す)。
// 戻り値: { n: 違う行の数, source } | null
export function useLyricsCheck(song, lines, enabled = true) {
  const [res, setRes] = useState(null);
  const text = song.sheet?.text || '';
  useEffect(() => {
    setRes(null);
    if (!enabled || !text || song.source === 'manual') return;
    let alive = true;
    const key = 'lf1:' + song.id;
    const sig = hash(text);
    const t = setTimeout(async () => {
      const c = await local.get(key);
      if (c && c.sig === sig && Date.now() - c.at < 7 * 864e5) {
        if (alive) setRes(c.n ? c : null);
        return;
      }
      try {
        const western = sheetIsWestern(lines);
        const off = await officialLyrics({ title: song.title, artist: song.artist, durationMs: song.durationMs, western });
        if (!off) {
          local.set(key, { sig, at: Date.now(), n: 0 });
          return;
        }
        const r = lyricFix(text, off.lines);
        const v = { sig, at: Date.now(), n: r.changes.length, source: off.source };
        local.set(key, v);
        if (alive) setRes(v.n ? v : null);
      } catch {}
    }, 2500);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [song.id, text, enabled]);
  return res;
}

function Diff({ before, after }) {
  const parts = wordDiff(before, after);
  return html`<span className="lf-diff">${parts.map((p, k) =>
    p.d === 0 ? p.s : p.d > 0 ? html`<ins key=${k}>${p.s}</ins>` : html`<del key=${k}>${p.s}</del>`,
  )}</span>`;
}

// 歌詞を正しくするパネル
export function LyricsFixPanel({ open, onClose, song, lines }) {
  const [state, setState] = useState({ busy: false, off: null, err: null });
  const [picked, setPicked] = useState(null);
  const [paste, setPaste] = useState('');
  const [usePaste, setUsePaste] = useState(false);
  const text = song.sheet?.text || '';
  const western = useMemo(() => sheetIsWestern(lines), [lines]);

  const load = async () => {
    setState({ busy: true, off: null, err: null });
    try {
      const off = await officialLyrics({ title: song.title, artist: song.artist, durationMs: song.durationMs, western });
      setState({ busy: false, off, err: off ? null : '正しい歌詞が見つかりませんでした。下に歌詞を貼り付けても直せます' });
    } catch (e) {
      setState({ busy: false, off: null, err: `歌詞を探せませんでした（${e.message}）` });
    }
  };
  useEffect(() => {
    if (open && !state.off && !state.busy) load();
    if (!open) {
      setPicked(null);
      setUsePaste(false);
    }
  }, [open]);

  const officialLines = usePaste ? paste.replace(/\r/g, '').split('\n') : state.off?.lines || null;
  const result = useMemo(() => (officialLines ? lyricFix(text, officialLines) : null), [text, usePaste ? paste : state.off, usePaste]);
  const changes = result?.changes || [];
  const on = picked || new Set(changes.map((c) => c.row));

  const apply = async () => {
    const use = changes.filter((c) => on.has(c.row));
    if (!use.length) return;
    const newText = applyChanges(text, use);
    const prev = song.sheet.prevText || text;
    await lib.patch(song.id, { sheet: { ...song.sheet, text: newText, prevText: prev, lyricsFixedAt: Date.now() }, edited: song.source !== 'manual' });
    local.set('lf1:' + song.id, { sig: hash(newText), at: Date.now(), n: 0 });
    onClose();
    toast(`歌詞を${use.length}行直しました（コードの位置はそのまま）`, {
      ms: 6000,
      action: {
        label: '元に戻す',
        onClick: async () => {
          const cur = lib.get(song.id);
          await lib.patch(song.id, { sheet: { ...cur.sheet, text: prev, prevText: null } });
          toast('元の歌詞に戻しました');
        },
      },
    });
  };
  const undo = async () => {
    if (!confirm('歌詞を直す前の譜面に戻しますか？')) return;
    await lib.patch(song.id, { sheet: { ...song.sheet, text: song.sheet.prevText, prevText: null } });
    onClose();
    toast('直す前の歌詞に戻しました');
  };
  const toggle = (row) => {
    const s = new Set(on);
    s.has(row) ? s.delete(row) : s.add(row);
    setPicked(s);
  };
  const src = usePaste ? '貼り付けた歌詞' : state.off?.source === 'LRCLIB' ? 'LRCLIB（Spotify・Apple Music と同じ歌詞が多い公開データ）' : state.off?.source;

  return html`<${Sheet} open=${open} onClose=${onClose} title="歌詞を正しくする" wide=${true}>
    <p className="panel-note">譜面サイトの歌詞は、ときどき聞き取りまちがい・つづりまちがいがあります。正しい歌詞と1行ずつ比べて、違うところだけ直します。<b>コードは同じ単語の上に残ります。</b></p>
    ${state.busy ? html`<p className="panel-note">正しい歌詞を探しています…</p>` : null}
    ${state.err && !usePaste ? html`<p className="panel-note is-warn">${state.err}</p>` : null}
    ${result
      ? html`<div className="lf-head">
          <span>くらべた歌詞: <b>${src}</b></span>
          <span className="muted small">歌詞の${result.total}行のうち${result.matched}行が見つかり、${changes.length}行が違います</span>
        </div>`
      : null}
    ${result && !changes.length ? html`<p className="panel-note is-ok"><${Icon} name="check" size=${16} /> 譜面の歌詞は正しい歌詞と同じです</p>` : null}
    ${changes.length
      ? html`<ul className="lf-list">
          ${changes.map(
            (c) => html`<li key=${c.row} className=${cx('lf-item', !on.has(c.row) && 'is-off')}>
              <label>
                <input type="checkbox" checked=${on.has(c.row)} onChange=${() => toggle(c.row)} />
                <span className="lf-lines">
                  <span className="lf-before">${c.before}</span>
                  <${Diff} before=${c.before} after=${c.after} />
                </span>
              </label>
            </li>`,
          )}
        </ul>
        <div className="panel-actions">
          <button className="btn btn-primary" onClick=${apply} disabled=${!on.size}>${on.size}行を直す</button>
        </div>`
      : null}
    <details className="lf-paste" open=${usePaste || !!state.err}>
      <summary>自分で歌詞を貼り付けて直す</summary>
      <p className="panel-note">Apple Music（パソコン・Web）や歌詞サイトから歌詞をコピーできたら、ここに貼り付けると、その歌詞に合わせて直します。</p>
      <textarea className="lf-textarea" rows="6" value=${paste} placeholder="歌詞をそのまま貼り付け" onInput=${(e) => setPaste(e.target.value)}></textarea>
      <div className="panel-actions">
        <button className="btn" disabled=${paste.trim().split('\n').length < 2} onClick=${() => { setPicked(null); setUsePaste(true); }}>この歌詞とくらべる</button>
        ${usePaste ? html`<button className="btn btn-ghost" onClick=${() => { setPicked(null); setUsePaste(false); }}>見つけた歌詞に戻す</button>` : null}
      </div>
    </details>
    <div className="panel-actions">
      ${song.sheet?.prevText ? html`<button className="btn btn-ghost" onClick=${undo}>直す前の歌詞に戻す</button>` : null}
      ${changes.length && !usePaste
        ? html`<button className="btn btn-ghost" onClick=${() => { lib.patchSettings(song.id, { lyricsCheckOff: true }); onClose(); toast('この曲では、歌詞の違いを知らせません（…→歌詞を正しくする からいつでも直せます）'); }}>この曲では知らせない</button>`
        : null}
    </div>
    <p className="panel-note small">※ Apple Music・Spotify の歌詞はそのまま読み出せない（権利の決まりで外のアプリに出していない）ので、同じ歌詞が集まっている LRCLIB・歌ネットを使います。</p>
  </${Sheet}>`;
}

// ---------------------------------------------------------------- 歌い方メモ(読み方・和訳・コツ・書き込み)

const PR_OPTS = { kana: true, ja: true, tip: true };
export const pronOpts = (st) => ({ ...PR_OPTS, ...(st.pron || {}) });

// AI の読み方: 譜面の英語の行(同じ行は1つに)ごとに { kana, ja, tip }。Map<lineKey, item>
export function usePron(song, lines, want) {
  const [map, setMap] = useState(null);
  const [state, setState] = useState('idle'); // idle | busy | ok | err
  const uniq = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const l of lines) {
      if (l.type !== 'lyric') continue;
      const t = plainOf(l);
      if (!/[A-Za-z]{2}/.test(t)) continue;
      const k = lineKey(t);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push({ k, t });
    }
    return out;
  }, [lines]);
  const run = async (force = false) => {
    if (!uniq.length) return;
    const ck = 'pr1:' + hash(uniq.map((u) => u.t).join('\n'));
    if (!force) {
      const c = await local.get(ck);
      if (c?.length === uniq.length) {
        setMap(new Map(uniq.map((u, i) => [u.k, c[i]])));
        setState('ok');
        return;
      }
    }
    setState('busy');
    try {
      const r = await api('pron', { title: baseTitle(song.title), artist: song.artist || '', lines: uniq.map((u) => u.t), force }, { url: YT_FN_URL, timeout: 120000 });
      const items = r.items || [];
      if (!items.some(Boolean)) throw new Error(r.error || '作れませんでした');
      local.set(ck, items);
      setMap(new Map(uniq.map((u, i) => [u.k, items[i]])));
      setState('ok');
    } catch (e) {
      setState('err');
      toast(`読み方を作れませんでした（${e.message}）`);
    }
  };
  useEffect(() => {
    setMap(null);
    setState('idle');
    if (want && uniq.length) run();
  }, [want, uniq]);
  return { map, state, count: uniq.length, retry: () => run(true) };
}

// 洋楽の和訳(曲全体の流れをふまえた対訳＋行の中の言葉の意味)。Map<lineKey, { ja, words: [{w, m}], note }>
// 読み方(usePron)とは別に作る(和訳だけ欲しいときに、カタカナを作るのを待たなくてよいように)
// ・できた行から順に出す。「読み」を作ったときの短い訳が残っていれば、できあがるまでそれを仮に出す
// ・1曲につき仕事は1つ(yakuJobs)。途中で和訳を消しても最後まで作って控えに残すので、もう一度押せばすぐ出る
// ・失敗したら自動でもう1回。それでもだめなら err(「もう一度」)。電波や画面が戻ったら自動でやり直す
const yakuJobs = new Map(); // 控えの名前 → { items, draft, state, err, subs }

function yakuJob(ck, song, uniq) {
  const old = yakuJobs.get(ck);
  if (old && old.state !== 'err') return old;
  const texts = uniq.map((u) => u.t);
  const base = { title: baseTitle(song.title), artist: song.artist || '', lines: texts };
  const job = { items: old?.items || uniq.map(() => null), draft: old?.draft || null, state: 'load', err: '', subs: old?.subs || new Set() };
  const tell = () => job.subs.forEach((f) => f());
  yakuJobs.set(ck, job);
  const enough = () => job.items.filter(Boolean).length >= uniq.length * 0.9; // 1行だけ抜けた、くらいならよしとする(抜けた行には仮の訳が出る)
  const put = (items) => items?.forEach((x, i) => { if (x?.ja) job.items[i] = x; });
  (async () => {
    const c = await local.get(ck);
    if (c?.length === uniq.length) put(c);
    if (!job.draft) {
      const p = await local.get('pr1:' + hash(texts.join('\n')));
      if (p?.length === uniq.length) job.draft = p.map((x) => x?.ja || '');
    }
    if (enough()) return;
    job.state = 'busy';
    tell();
    if (!job.draft) {
      api('yaku', { ...base, peek: true }, { url: YAKU_FN_URL, timeout: 12000 })
        .then((r) => {
          if (r.draft?.length === uniq.length) job.draft = r.draft;
          if (r.items?.length === uniq.length) put(r.items);
          tell();
        })
        .catch(() => {});
    }
    for (let n = 0; ; n++) {
      try {
        await apiLines('yaku', { ...base, stream: true }, {
          url: YAKU_FN_URL,
          onLine: (o) => {
            if (o.items) put(o.items);
            else if (o.ja && o.i >= 0 && o.i < uniq.length) job.items[o.i] = { ja: o.ja, words: o.words || [], note: o.note || '' };
            tell();
          },
        });
        if (!job.items.some(Boolean)) throw new Error('作れませんでした');
        break;
      } catch (e) {
        if (enough()) break;
        if (n >= 1 || e.code === 'unpaired' || !navigator.onLine) throw e;
        await new Promise((r) => setTimeout(r, 1500));
      }
    }
  })()
    .then(() => {
      if (enough()) local.set(ck, job.items);
      job.state = 'ok';
    })
    .catch((e) => {
      job.state = 'err';
      job.err = e.message;
    })
    .finally(tell);
  return job;
}

export function useYaku(song, lines, want) {
  const [view, setView] = useState({ map: null, state: 'idle' }); // idle | busy | ok | err
  const [n, setN] = useState(0);
  const shown = useRef(false); // 曲を開いたあとに自分で「和訳」を押したか(開いたときから出しているなら、知らせは出さない)
  const uniq = useMemo(() => {
    const seen = new Set();
    const out = [];
    for (const l of lines) {
      if (l.type !== 'lyric') continue;
      const t = plainOf(l);
      if (!/[A-Za-z]{2}/.test(t)) continue;
      const k = lineKey(t);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push({ k, t });
    }
    return out;
  }, [lines]);
  useEffect(() => {
    let tell = shown.current;
    shown.current = true;
    if (!want || !uniq.length) {
      setView({ map: null, state: 'idle' });
      return undefined;
    }
    const ck = 'yk1:' + hash(song.title + '|' + uniq.map((u) => u.t).join('\n'));
    const job = yakuJob(ck, song, uniq);
    let timer = 0;
    const show = () => {
      timer = 0;
      // まだ無い行: 仮の訳(draft)があればそれ。無ければ wait(「作っています」の印)
      const wait = job.state === 'busy' ? { ja: '', wait: true } : null;
      setView({ map: new Map(uniq.map((u, i) => [u.k, job.items[i] || (job.draft?.[i] ? { ja: job.draft[i] } : wait)])), state: job.state });
    };
    let told = false;
    const on = () => {
      if (tell && job.state === 'busy') {
        tell = false;
        toast('和訳を作っています。できた行から出ます', { ms: 4000, tag: 'yaku' });
      }
      if (job.state === 'err' && !told) {
        told = true;
        clearTimeout(timer);
        show();
        toast(`和訳を作れませんでした（${job.err}）`, { ms: 8000, tag: 'yaku', action: { label: 'もう一度', onClick: () => setN((x) => x + 1) } });
      } else if (job.state === 'ok') {
        clearTimeout(timer);
        show();
      } else if (!timer) timer = setTimeout(show, 200); // 行が続けて届くので、まとめて描く
    };
    job.subs.add(on);
    show();
    on();
    const again = () => {
      if (job.state === 'err' && navigator.onLine && document.visibilityState === 'visible') setN((x) => x + 1);
    };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      job.subs.delete(on);
      clearTimeout(timer);
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [want, uniq, n]);
  return { map: want ? view.map : null, state: want ? view.state : 'idle', count: uniq.length, retry: () => setN((x) => x + 1) };
}

// 行の下に出す「読み方・和訳・コツ・メモ」。押すとその行のメモを書く
export function PronRow({ i, ai, memo, yk, opts, onOpen }) {
  // opts.only = 'yaku': 和訳だけを出す(読み方はオフ)
  const only = opts.only === 'yaku';
  const kana = only ? '' : memo?.kana || (opts.kana && ai?.kana) || '';
  const ja = yk?.ja || (opts.ja ? ai?.ja : '') || '';
  // 作っている最中の行は、訳(読み)が入る場所を薄い線で見せておく(押したのに何も起きていないように見えないように)
  const jaWait = !ja && !!yk?.wait;
  const kanaWait = !kana && !!ai?.wait;
  const tip = only ? '' : opts.tip ? ai?.tip : '';
  const note = memo?.note || '';
  const more = !!(yk?.words?.length || yk?.note);
  if (!kana && !ja && !tip && !note && !jaWait && !kanaWait) {
    if (only) return null;
    return html`<button className="ln-pron is-empty" data-ip=${i} onClick=${(e) => { e.stopPropagation(); onOpen(i); }} aria-label="この行にメモを書く">＋メモ</button>`;
  }
  return html`<button className=${cx('ln-pron', only && 'is-yaku')} data-ip=${i} onClick=${(e) => { e.stopPropagation(); onOpen(i); }} aria-label=${only ? 'この行の和訳（押すと言葉の意味）' : 'この行の読み方・メモ（押すと書き込み）'}>
    ${kana ? html`<span className=${cx('pr-kana', memo?.kana && 'is-mine')}>${kana}</span>` : null}
    ${kanaWait ? html`<span className="pr-kana pr-wait" aria-label="読み方を作っています"></span>` : null}
    ${note ? html`<span className="pr-note">✎ ${note}</span>` : null}
    ${tip ? html`<span className="pr-tip">💡 ${tip}</span>` : null}
    ${ja ? html`<span className="pr-ja">${ja}${more ? html`<i className="pr-more" aria-hidden="true">ⓘ</i>` : null}</span>` : null}
    ${jaWait ? html`<span className="pr-ja pr-wait" aria-label="和訳を作っています"></span>` : null}
  </button>`;
}

// 英語の読み上げ(端末の声)。ゆっくりも
function speak(text, rate) {
  try {
    const ss = window.speechSynthesis;
    if (!ss) return toast('この端末は読み上げに対応していません');
    ss.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = /[ぁ-んァ-ヶ一-鿿]/.test(text) ? 'ja-JP' : 'en-US';
    u.rate = rate;
    const v = ss.getVoices().find((x) => x.lang === u.lang && /Samantha|Google US|Aria|Jenny|Natural/i.test(x.name)) || ss.getVoices().find((x) => x.lang === u.lang);
    if (v) u.voice = v;
    holdPlayback();
    u.onend = u.onerror = () => releasePlayback();
    ss.speak(u);
  } catch {
    toast('読み上げられませんでした');
  }
}

// 1行のメモを書く(自分の聞こえ方のカタカナ・ひとこと)。同じ歌詞の行(くり返しのサビ)にも同じメモが出る
export function LineNotePanel({ open, onClose, line, ai, memo, yk = null, onSave, onLoop, song }) {
  const [kana, setKana] = useState('');
  const [note, setNote] = useState('');
  const text = line ? plainOf(line) : '';
  useEffect(() => {
    if (!open) return;
    setKana(memo?.kana || '');
    setNote(memo?.note || '');
  }, [open, text]);
  const save = () => {
    onSave({ kana: kana.trim(), note: note.trim() });
    onClose();
  };
  const q = encodeURIComponent;
  return html`<${Sheet} open=${open} onClose=${onClose} title=${yk?.ja ? "この行の意味・歌い方メモ" : "この行の歌い方メモ"}>
    <p className="ln-note-line">${text}</p>
    ${yk?.ja
      ? html`<div className="ln-yaku">
          <small>和訳</small>
          <b>${yk.ja}</b>
          ${yk.words?.length
            ? html`<dl className="ln-words">${yk.words.map((w) => html`<${React.Fragment} key=${w.w}><dt>${w.w}</dt><dd>${w.m}</dd></${React.Fragment}>`)}</dl>`
            : null}
          ${yk.note ? html`<p className="ln-yaku-note">📝 ${yk.note}</p>` : null}
        </div>`
      : null}
    ${ai?.kana ? html`<div className="ln-note-ai"><small>聞こえ方（AI）</small><b>${ai.kana}</b>${ai.tip ? html`<span>💡 ${ai.tip}</span>` : null}${ai.ja && !yk?.ja ? html`<span className="muted">${ai.ja}</span>` : null}</div>` : null}
    <div className="ln-note-say">
      <button className="btn btn-sm" onClick=${() => speak(text, 0.95)}><${Icon} name="headphones" size=${16} /> 読み上げ</button>
      <button className="btn btn-sm" onClick=${() => speak(text, 0.6)}>ゆっくり</button>
      ${onLoop ? html`<button className="btn btn-sm" onClick=${() => { onLoop(); onClose(); }}><${Icon} name="repeat" size=${16} /> この行をくり返す</button>` : null}
    </div>
    <label className="field">
      <span>自分の聞こえ方（カタカナなど）</span>
      <input value=${kana} placeholder=${ai?.kana || '例: アイワナ ホージョー ハン'} onInput=${(e) => setKana(e.target.value)} />
    </label>
    <label className="field">
      <span>ひとことメモ</span>
      <input value=${note} placeholder="例: ここは息つぎしないで一気に / 裏声" onInput=${(e) => setNote(e.target.value)} />
    </label>
    <p className="panel-note small">同じ歌詞の行（くり返しのサビなど）にも同じメモが出ます。ほかの端末にも同期します。</p>
    <div className="panel-actions">
      <button className="btn btn-primary" onClick=${save}>保存</button>
      ${memo?.kana || memo?.note ? html`<button className="btn btn-ghost" onClick=${() => { onSave(null); onClose(); }}>メモを消す</button>` : null}
    </div>
    <div className="ln-note-links">
      <a className="link" target="_blank" rel="noopener" href=${`https://www.google.com/search?q=${q(`${song.title} ${song.artist || ''} カタカナ 歌詞`)}`}>ネットでカタカナ歌詞を探す</a>
      <a className="link" target="_blank" rel="noopener" href=${`https://www.youtube.com/results?search_query=${q(`${song.title} ${song.artist || ''} 歌い方 発音`)}`}>YouTube で歌い方の解説を探す</a>
    </div>
  </${Sheet}>`;
}

// 歌い方メモの設定(上の段の「読み方」ボタンを押したとき)
export function PronPanel({ open, onClose, st, setPron, yakuOn, onYaku, pron, western, song }) {
  const o = pronOpts(st);
  const set = setPron;
  const memoN = Object.keys(st.memo || {}).length;
  return html`<${Sheet} open=${open} onClose=${onClose} title=${western ? '読み方・歌い方メモ' : '歌い方メモ'}>
    <${Switch} checked=${!!o.on} onChange=${(v) => set({ on: v })} label="譜面に出す" hint=${western ? '英語の行の下に、実際に聞こえる音のカタカナとコツを出します' : '行の下に、自分で書いたメモを出します'} />
    ${western
      ? html`<${Switch} checked=${o.kana} onChange=${(v) => set({ kana: v })} label="聞こえ方のカタカナ" hint="音のつながり（get out → ゲラウ）や消える音も入れた、歌うときの読み方" />
          <${Switch} checked=${o.tip} onChange=${(v) => set({ tip: v })} label="発音のコツ" hint="つまずきやすい行だけに出ます" />
          <${Switch} checked=${yakuOn} onChange=${onYaku} label="和訳" hint="上の段と再生バーの上の「和訳」と同じです。読み方を出していなくても、訳だけ出せます" />
          <p className="panel-note">${pron.state === 'busy' ? `AI が ${pron.count} 行ぶんの読み方を作っています…（30秒ほど）` : pron.state === 'err' ? '読み方を作れませんでした。' : pron.state === 'ok' ? `${pron.count}行ぶんの読み方があります。` : ''}</p>
          ${o.on ? html`<div className="panel-actions"><button className="btn btn-sm" onClick=${pron.retry} disabled=${pron.state === 'busy'}><${Icon} name="refresh" size=${16} /> AI の読み方を作り直す</button></div>` : null}`
      : null}
    <p className="panel-note"><b>書き込み:</b> 行の下の読み方（メモが無い行は「＋メモ」）を押すと、その行に自分の聞こえ方・ひとことを書けます。いま${memoN}行にメモがあります。</p>
    <p className="panel-note small">AI の読み方は目安です。自分の耳で聞こえた音を書き込むと、そちらが優先して出ます。</p>
    <div className="ln-note-links">
      <a className="link" target="_blank" rel="noopener" href=${`https://www.google.com/search?q=${encodeURIComponent(`${song.title} ${song.artist || ''} カタカナ 歌詞`)}`}>ネットでカタカナ歌詞を探す</a>
    </div>
  </${Sheet}>`;
}
