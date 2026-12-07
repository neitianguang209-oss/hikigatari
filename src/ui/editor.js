// 譜面の追加・編集(貼り付けにも対応)
import React, { useEffect, useMemo, useRef, useState } from 'react';
import htm from 'htm';
import { Icon } from './icons.js';
import { Segmented, toast } from './common.js';
import { SheetPreview } from './song.js';
import { parseSheet, normalizePasted, chordStats } from '../music/sheet.js';
import { lib } from '../lib/store.js';
import { go, back } from '../lib/router.js';
import { songIdFor, baseTitle } from '../lib/util.js';
const html = htm.bind(React.createElement);

const KEYS = ['C', 'C#', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

const SAMPLE = `[C]あの日[G]見た[Am]空の[Em]色を
[F]今でも[C]覚えて[Dm7]いる[G7]

C       G        Am
コードの行の下に歌詞の行を書いてもOK`;

// 書きかけの控え(この端末だけ)。保存しないで画面を離れても、次に開いたときに戻せるように
const draftKey = (id) => 'hk.draft:' + (id || 'new');
function loadDraft(id) {
  try {
    return JSON.parse(localStorage.getItem(draftKey(id)) || 'null');
  } catch {
    return null;
  }
}
function saveDraft(id, d) {
  try {
    if (d) localStorage.setItem(draftKey(id), JSON.stringify(d));
    else localStorage.removeItem(draftKey(id));
  } catch {}
}

// キーの中でよく使うコード(I ii iii IV V vi と V7)。短調は i iv v VI VII と V7
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const PC = { C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4, F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11 };
function diatonic(key) {
  const m = /^([A-G][#b]?)(m?)$/.exec(key || 'C');
  if (!m) return [];
  const r = PC[m[1]];
  const n = (k) => NAMES[(r + k) % 12];
  return m[2]
    ? [n(0) + 'm', n(5) + 'm', n(7) + 'm', n(8), n(10), n(3), n(7) + '7']
    : [n(0), n(2) + 'm', n(4) + 'm', n(5), n(7), n(9) + 'm', n(7) + '7'];
}

export function Editor({ id, params = {} }) {
  const existing = id ? lib.get(id) : null;
  // 書きかけが残っていれば、そこから(保存した譜面より新しいときだけ)
  const draft = useMemo(() => {
    const d = loadDraft(id);
    return d && (!existing || (d.at || 0) > (existing.updatedAt || 0)) ? d : null;
  }, []);
  const [title, setTitle] = useState(draft?.title ?? (existing?.title || params.title || ''));
  const [artist, setArtist] = useState(draft?.artist ?? (existing?.artist || params.artist || ''));
  const [keyText, setKeyText] = useState(draft?.keyText ?? (existing?.sheet?.keyAuto ? '' : existing?.sheet?.key || '')); // 自動で入れたキーは欄に出さない
  const [bpm, setBpm] = useState(draft?.bpm ?? (existing?.sheet?.bpm ? String(existing.sheet.bpm) : ''));
  const [text, setText] = useState(draft?.text ?? (existing?.sheet?.text || ''));
  const [view, setView] = useState('edit');
  const taRef = useRef(null);
  const [extra, setExtra] = useState([]); // 自分で足したコード

  useEffect(() => {
    if (draft) toast('書きかけを戻しました', { action: { label: '捨てる', onClick: () => { saveDraft(id, null); location.reload(); } } });
  }, []);
  // 打つたびに控える(少し待ってから)
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const t = setTimeout(() => saveDraft(id, { title, artist, keyText, bpm, text, at: Date.now() }), 400);
    return () => clearTimeout(t);
  }, [title, artist, keyText, bpm, text]);

  const normalized = useMemo(() => normalizePasted(text), [text]);
  const parsed = useMemo(() => parseSheet(normalized), [normalized]);
  const stats = useMemo(() => chordStats(parsed.lines), [parsed]);
  const nChords = stats.order.length;

  // コードのボタン: いま使っているコード → キーのよく使うコード → 自分で足したコード
  const palette = useMemo(() => {
    const out = [];
    for (const c of [...stats.order, ...diatonic(keyText || parsed.meta.key || 'C'), ...extra]) if (c && !out.includes(c) && out.length < 18) out.push(c);
    return out;
  }, [stats, keyText, parsed.meta.key, extra]);

  // 文字を打っているところに入れる(キーボードを閉じないよう、ボタンは押した瞬間に入れる)
  const insert = (s, { line = false } = {}) => {
    const ta = taRef.current;
    if (!ta) return setText((t) => t + s);
    const a = ta.selectionStart ?? text.length;
    const b = ta.selectionEnd ?? a;
    let ins = s;
    if (line) {
      const before = text.slice(0, a);
      ins = (before && !before.endsWith('\n') ? '\n' : '') + s + '\n';
    }
    const next = text.slice(0, a) + ins + text.slice(b);
    setText(next);
    requestAnimationFrame(() => {
      ta.focus();
      ta.setSelectionRange(a + ins.length, a + ins.length);
    });
  };
  const keep = (e) => e.preventDefault(); // 押してもキーボードを閉じない
  const addOwn = () => {
    const v = (prompt('足すコードの名前（例: Fadd9、G/B）') || '').trim().replace(/[\[\]]/g, '');
    if (!v) return;
    setExtra((x) => [...x, v]);
    insert(`[${v}]`);
  };

  const save = async () => {
    if (!title.trim()) return toast('曲名を入れてください', { kind: 'error' });
    if (!nChords) return toast('コードが1つも見つかりません。[C] のように書くか、コードの行を歌詞の上に置いてください', { kind: 'error', ms: 4200 });
    const sheet = {
      text: normalized,
      key: keyText || null,
      bpm: Number(bpm) || parsed.meta.bpm || null,
      beatsPerBar: parsed.meta.beatsPerBar || 4,
      fetchedAt: existing?.sheet?.fetchedAt || null,
    };
    let targetId = existing?.id;
    if (existing) {
      await lib.patch(existing.id, { title: title.trim(), artist: artist.trim(), sheet, edited: existing.source !== 'manual' });
    } else {
      targetId = songIdFor(title, artist);
      const cur = lib.get(targetId);
      if (cur && !cur.deleted) {
        await lib.patch(targetId, { sheet, edited: cur.source !== 'manual' });
      } else {
        await lib.put({
          id: targetId,
          title: baseTitle(title.trim()),
          artist: artist.trim(),
          source: 'manual',
          sourceId: null,
          sourceUrl: null,
          sources: [],
          sheet,
          fav: true,
          favAt: Date.now(),
          settings: {},
          createdAt: Date.now(),
        });
      }
    }
    saveDraft(id, null);
    toast('保存しました');
    go('/song/' + targetId, { replace: true });
  };

  return html`<div className="page editor">
    <header className="page-top">
      <button className="icon-btn" onClick=${() => back('/')} aria-label="戻る"><${Icon} name="back" /></button>
      <h1>${existing ? '譜面を直す' : '譜面を追加'}</h1>
      <button className="btn btn-primary btn-sm" onClick=${save}>保存</button>
    </header>

    <div className="form-grid">
      <label className="field"><span>曲名</span><input value=${title} onInput=${(e) => setTitle(e.target.value)} placeholder="例: マリーゴールド" /></label>
      <label className="field"><span>アーティスト</span><input value=${artist} onInput=${(e) => setArtist(e.target.value)} placeholder="例: あいみょん" /></label>
      <label className="field field-sm">
        <span>原曲キー</span>
        <select value=${keyText} onChange=${(e) => setKeyText(e.target.value)}>
          <option value="">自動で判定</option>
          ${KEYS.map((k) => html`<option key=${k} value=${k}>${k}</option>`)}
          ${KEYS.map((k) => html`<option key=${k + 'm'} value=${k + 'm'}>${k}m</option>`)}
        </select>
      </label>
      <label className="field field-sm"><span>BPM</span><input inputMode="numeric" value=${bpm} onInput=${(e) => setBpm(e.target.value.replace(/\D/g, ''))} placeholder="わかれば" /></label>
    </div>

    <div className="editor-switch">
      <${Segmented} size="sm" label="表示" value=${view} onChange=${setView} options=${[{ value: 'edit', label: '入力' }, { value: 'preview', label: `プレビュー（コード${nChords}種）` }]} />
    </div>

    <div className=${'editor-panes view-' + view}>
      <div className="editor-input">
        <div className="chord-pad" role="toolbar" aria-label="コードを入れる">
          ${palette.map((c) => html`<button key=${c} type="button" className="chip chip-sm" onPointerDown=${keep} onClick=${() => insert(`[${c}]`)}>${c}</button>`)}
          <button type="button" className="chip chip-sm" onPointerDown=${keep} onClick=${addOwn} aria-label="ほかのコードを足す">＋</button>
          <button type="button" className="chip chip-sm" onPointerDown=${keep} onClick=${() => insert('[|]')} aria-label="小節線">｜</button>
          ${['Aメロ', 'Bメロ', 'サビ'].map((l) => html`<button key=${l} type="button" className="chip chip-sm" onPointerDown=${keep} onClick=${() => insert(`{c:${l}}`, { line: true })}>${l}</button>`)}
        </div>
        <textarea
          ref=${taRef}
          className="sheet-textarea"
          value=${text}
          onInput=${(e) => setText(e.target.value)}
          placeholder=${SAMPLE}
          spellCheck=${false}
          aria-label="譜面"
        ></textarea>
        <details className="help">
          <summary>書き方</summary>
          <ul>
            <li><code>[C]歌詞[G]歌詞</code> のように、コードを [ ] で囲んで歌詞の中に入れる</li>
            <li>または、コードだけの行のすぐ下に歌詞の行を書く（位置を合わせて自動で変換します）</li>
            <li><code>{c:サビ}</code> や <code>【Aメロ】</code> の行は見出しになります</li>
            <li><code>[|]</code> を入れると小節線になり、自動スクロールが小節どおりに進みます</li>
            <li>U-FRETなどのページからコピーして貼り付けても、たいてい読み取れます</li>
          </ul>
        </details>
      </div>
      <div className="editor-preview">
        ${nChords ? html`<${SheetPreview} lines=${parsed.lines} />` : html`<p className="muted center">コードを入れるとここに表示されます</p>`}
      </div>
    </div>
  </div>`;
}
