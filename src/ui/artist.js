// アーティストの曲一覧(人気順・五十音順・新しい順)。人気の並びと発売日は Apple、譜面の印はサーバー(U-FRET など)から。
// 曲をタップすると、その曲の譜面を開く
import React, { useEffect, useMemo, useRef, useState } from 'react';
import htm from 'htm';
import { Icon, StarIcon } from './icons.js';
import { Artwork, Spinner, Empty, Segmented, toast } from './common.js';
import { useLibrary } from '../lib/store.js';
import { apiRetry } from '../lib/api.js';
import { go, back } from '../lib/router.js';
import { cx, norm, baseTitle, sameArtist, sourceName, artworkUrl, tileColor } from '../lib/util.js';
import { openItem } from '../lib/open.js';
import { artistIdOf, artistSongsOf, artistLink, mergeSongs, sortKana, fetchYomi, yomiMissing } from '../lib/artists.js';
import { englishNamesFor } from '../lib/readings.js';
import { useScrollMemory } from '../lib/scrollmem.js';
const html = htm.bind(React.createElement);

const SORTS = [
  { value: 'pop', label: '人気順' },
  { value: 'kana', label: '五十音順' },
  { value: 'new', label: '新しい順' },
];

export function ArtistFace({ a, size = 48 }) {
  const [broken, setBroken] = useState(false);
  const ok = a.artwork && !broken;
  return html`<span className="artist-hit-art" style=${{ width: size, height: size, fontSize: size * 0.42, ...(ok ? {} : { background: tileColor(a.name) }) }}>
    ${ok ? html`<img src=${artworkUrl(a.artwork, size > 60 ? 200 : 120)} alt="" width=${size} height=${size} loading="lazy" onError=${() => setBroken(true)} />` : a.name.trim().slice(0, 1)}
  </span>`;
}

// アーティストの候補。big: 並べ方のボタンつき(検索の先頭に出す人)
export function ArtistHit({ a, big = false }) {
  return html`<div className=${cx('artist-hit', big && 'is-big')}>
    <button className="artist-hit-main" onClick=${() => go(artistLink(a))}>
      <${ArtistFace} key=${a.artwork || ''} a=${a} size=${big ? 58 : 46} />
      <span className="artist-hit-text">
        <span className="artist-hit-name">${a.name}</span>
        <span className="artist-hit-sub">アーティスト${a.count ? ` ・ ${a.count}曲` : ''}</span>
      </span>
      <span className="artist-hit-go">曲一覧<${Icon} name="chevron" size=${16} /></span>
    </button>
    ${big ? html`<div className="artist-hit-sorts">${SORTS.map((o) => html`<button key=${o.value} className="chip chip-sm" onClick=${() => go(artistLink(a, o.value))}>${o.label}</button>`)}</div>` : null}
  </div>`;
}

// ---------------------------------------------------------------- 一覧の画面

const cache = new Map(); // 名前 → { name, server, apple, done }

export function ArtistPage({ params }) {
  const name = (params.name || '').trim();
  const L = useLibrary();
  const [st, setSt] = useState(() => cache.get(name) || { server: null, apple: null, done: false });
  const [sort, setSort] = useState(params.sort || 'pop');
  const [filter, setFilter] = useState('');
  const [opening, setOpening] = useState(null);
  const [tries, setTries] = useState(0);
  const [yomiN, setYomiN] = useState(0); // 読みがなが届いた回数
  const [yomiBusy, setYomiBusy] = useState(false);

  useEffect(() => {
    if (!name || cache.get(name)?.done) return;
    let alive = true;
    const cur = { server: null, apple: null, done: false, error: null, name: null };
    const put = (p) => {
      Object.assign(cur, p);
      if (alive) setSt({ ...cur });
    };
    put({});
    const apple = (async () => {
      const id = params.ap || (await artistIdOf(name));
      if (!id) return null;
      const r = await artistSongsOf(id);
      put({ apple: r.songs });
      return r;
    })().catch(() => null);
    (async () => {
      // 「エド・シーラン」のようなカタカナの名前は、譜面のサイトでの書き方(Ed Sheeran)で探す
      const en = englishNamesFor(name)[0];
      let r = null;
      let error = null;
      try {
        r = await apiRetry('artist', { name: en || name, unId: params.un || '' });
      } catch (e) {
        error = e.message;
      }
      const ap = await apple;
      if (!r?.withChords && !en && ap?.enName && !sameArtist(ap.enName, name) && !/[ぁ-ん一-龠]/.test(name)) {
        const r2 = await apiRetry('artist', { name: ap.enName }, { tries: 1 }).catch(() => null);
        if (r2?.withChords) r = r2;
      }
      put({ server: r?.songs || [], as: r?.songs?.length ? r.name : name, done: true, error: r ? null : error });
      if (cur.server.length || cur.apple?.length) cache.set(name, { ...cur });
      if (error) cache.delete(name);
    })();
    return () => {
      alive = false;
    };
  }, [name, tries]);

  const artist = name;
  const as = st.as || name; // 譜面のサイトでの書き方(曲を探すとき・保存するときはこちら)
  const songs = useMemo(
    () => (st.server || st.apple ? mergeSongs(st.server, st.apple).map((s) => ({ ...s, artist: as })) : []),
    [st.server, st.apple, as],
  );
  const ready = songs.length > 0;
  useScrollMemory('/artist?' + name, ready);

  // 五十音順に並べるための読みがな(漢字の曲名だけ。一度調べたら端末に覚える)。選ぶ前に用意しておく
  useEffect(() => {
    if (!st.done || !yomiMissing(songs, as).length) return;
    let alive = true;
    setYomiBusy(true);
    fetchYomi(songs, as)
      .catch(() => {})
      .finally(() => {
        if (!alive) return;
        setYomiBusy(false);
        setYomiN((n) => n + 1);
      });
    return () => {
      alive = false;
    };
  }, [st.done, songs]);

  // このアーティストの、保存している曲(曲名 → 曲)
  const all = L.all();
  const mine = useMemo(() => {
    const m = new Map();
    for (const s of all) if (s.artist && (sameArtist(s.artist, as) || sameArtist(s.artist, name))) m.set(norm(baseTitle(s.title)), s);
    return m;
  }, [all, as, name]);

  const shown = useMemo(() => {
    const w = norm(filter);
    const list = w ? songs.filter((s) => norm(s.title).includes(w)) : songs;
    if (sort === 'kana') return sortKana(list, as);
    if (sort === 'new')
      return [...list]
        .sort((a, b) => (b.released || '').localeCompare(a.released || ''))
        .map((s) => ({ ...s, head: s.released ? `${s.released.slice(0, 4)}年` : '発売日が分からない曲' }));
    return list;
  }, [songs, filter, sort, yomiN, as]);
  const heads = sort === 'kana' ? [...new Set(shown.map((s) => s.head))] : [];
  const headRefs = useRef({});

  const pick = (v) => {
    setSort(v);
    window.scrollTo(0, 0);
    // 曲を開いて戻ってきたときも、同じ並びで出す
    go(artistLink({ name, unId: params.un, apId: params.ap }, v === 'pop' ? '' : v), { replace: true });
  };
  const open = async (s) => {
    if (opening) return;
    const saved = mine.get(s.k);
    if (saved?.sheet) {
      setOpening(null);
    } else setOpening(s.k);
    try {
      await openItem(s, { list: shown, label: artist });
    } catch (e) {
      toast(e.message, { kind: 'error' });
    } finally {
      setOpening(null);
    }
  };

  const chords = songs.filter((s) => s.uf?.length || s.more?.length).length;
  return html`<div className="page artist-page">
    <header className="page-top">
      <button className="icon-btn" onClick=${() => back('/')} aria-label="戻る"><${Icon} name="back" /></button>
      <h1>${artist}</h1>
      <span className="page-top-spacer"></span>
    </header>

    ${!ready && !st.done
      ? html`<div className="search-loading">
          <${Spinner} label="曲の一覧を集めています…" />
          <ul className="song-list skeleton">${[0, 1, 2, 3, 4].map((i) => html`<li key=${i} className="song-row"><span className="sk-art"></span><span className="sk-lines"><i></i><i></i></span></li>`)}</ul>
        </div>`
      : !ready
        ? html`<${Empty} icon=${st.error ? 'cloudOff' : 'search'} title=${st.error ? '曲の一覧を出せませんでした' : '曲が見つかりませんでした'}>
            ${st.error}
            <span className="row-gap center" style=${{ marginTop: 12 }}>
              ${st.error ? html`<button className="btn btn-sm btn-primary" onClick=${() => setTries((n) => n + 1)}>もう一度</button>` : null}
              <button className="btn btn-sm" onClick=${() => go('/search?q=' + encodeURIComponent(artist))}>「${artist}」で検索</button>
            </span>
          </${Empty}>`
        : html`<div className="artist-tools">
              <${Segmented} label="並べ替え" value=${sort} onChange=${pick} options=${SORTS} />
              <p className="artist-count">${songs.length}曲${st.done ? (chords ? ` ・ 譜面の印つき ${chords}曲` : '') : ' ・ 譜面の印を集めています…'}</p>
            </div>
            ${songs.length >= 12
              ? html`<input className="fav-filter" type="search" placeholder="曲名で絞り込む" value=${filter} onInput=${(e) => setFilter(e.target.value)} aria-label="曲名で絞り込む" />`
              : null}
            ${heads.length > 2
              ? html`<div className="kana-jump" role="group" aria-label="頭文字へ移動">
                  ${heads.map((h) => html`<button key=${h} onClick=${() => headRefs.current[h]?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>${h}</button>`)}
                  ${yomiBusy ? html`<span className="spinner spinner-sm" aria-label="読みがなをそろえています"></span>` : null}
                </div>`
              : null}
            ${shown.length
              ? html`<ul className="song-list artist-songs">
                  ${shown.map((s, i) => {
                    const saved = mine.get(s.k);
                    const busy = opening === s.k;
                    const head = s.head && s.head !== shown[i - 1]?.head ? s.head : null;
                    return html`<${React.Fragment} key=${s.k}>
                      ${head ? html`<li className="list-head" ref=${(el) => (headRefs.current[head] = el)}>${head}</li>` : null}
                      <li className="song-row">
                        <button className=${cx('song-row-main', busy && 'is-busy')} onClick=${() => open(s)} disabled=${!!opening && !busy} aria-busy=${busy}>
                          <${Artwork} song=${s} size=${44} />
                          <span className="song-row-text">
                            <span className="song-row-title">${s.title}${saved?.fav ? html` <${StarIcon} on=${true} size=${13} />` : null}</span>
                            <span className="song-row-sub">
                              ${s.released ? html`<span>${sort === 'new' ? s.released.slice(5).replace('-', '/').replace(/^0/, '').replace('/0', '/') : s.released.slice(0, 4) + '年'}</span>` : null}
                              ${s.uf?.length ? html`<span className="src-badge src-ufret">U-FRET</span>` : null}
                              ${[...new Set((s.more || []).map((m) => m.source))].map((k) => html`<span key=${k} className=${'src-badge src-' + k}>${sourceName(k)}</span>`)}
                              ${saved ? html`<span className="saved-tag">保存済み</span>` : null}
                            </span>
                          </span>
                          ${busy ? html`<span className="spinner spinner-sm" aria-label="開いています"></span>` : html`<${Icon} name="chevron" size=${18} className="row-chevron" />`}
                        </button>
                      </li>
                    </${React.Fragment}>`;
                  })}
                </ul>`
              : html`<p className="muted small">「${filter}」に合う曲はありません</p>`}
            <p className="muted small artist-foot">印が無い曲も、開くと ChordWiki・J-Total・歌ネットなどの譜面を探します。</p>`}
  </div>`;
}
