// みつける: テーマ別リスト(季節・ランキング・弾き語りの定番・気分・時代…)と、その中の曲の一覧
import React, { useEffect, useMemo, useState } from 'react';
import htm from 'htm';
import { Icon, StarIcon } from './icons.js';
import { Artwork, Spinner, Empty, toast } from './common.js';
import { ArtistFace } from './artist.js';
import { useLibrary } from '../lib/store.js';
import { go, back } from '../lib/router.js';
import { cx, norm, formatAgo } from '../lib/util.js';
import { THEMES, GROUPS, themesIn, seasonNow, loadThemes, themeData, listSongs, listCount, liveList } from '../lib/themes.js';
import { openItem, savedOf, itemId } from '../lib/open.js';
import { artistLink } from '../lib/artists.js';
import { useScrollMemory } from '../lib/scrollmem.js';
const html = htm.bind(React.createElement);

export function useThemes() {
  const [d, setD] = useState(themeData);
  useEffect(() => {
    if (d) return;
    let on = true;
    loadThemes().then((x) => on && setD(x)).catch(() => {});
    return () => {
      on = false;
    };
  }, []);
  return d;
}

// 札の絵: その一覧の最初のほうの、ちがうジャケットを3枚
function covers(id) {
  const seen = new Set();
  const out = [];
  for (const s of listSongs(id === 'new' ? 'week' : id)) {
    if (!s.artwork || seen.has(s.artwork)) continue;
    seen.add(s.artwork);
    out.push(s);
    if (out.length === (id === 'new' ? 6 : 3)) break;
  }
  return id === 'new' ? out.slice(3) : out;
}

export function ThemeCard({ id }) {
  const t = THEMES[id];
  const c = covers(id);
  return html`<button className="theme-card" onClick=${() => go('/list?id=' + id)}>
    <span className="theme-covers" aria-hidden="true">${[0, 1, 2].map((i) => (c[i] ? html`<${Artwork} key=${i} song=${c[i]} size=${64} />` : html`<i key=${i}></i>`))}</span>
    <span className="theme-name">${t.name}</span>
    <span className="theme-sub">${t.live ? 'まいにち更新' : listCount(id) ? `${listCount(id)}曲` : ' '}</span>
  </button>`;
}

// ホームの検索欄の下に出す、横に流れる札
export function ThemeRow() {
  const d = useThemes();
  if (!d) return html`<div className="theme-row-wrap is-wait" aria-hidden="true"></div>`;
  const ids = [...new Set([...seasonNow(), 'week', 'oudou', 'easy', 'all', 'love', 'new'])];
  return html`<section className="theme-row-wrap" aria-label="テーマで探す">
    <div className="section-head"><h2><${Icon} name="compass" size=${17} className="icon-muted" /> テーマで探す</h2><button className="link-btn" onClick=${() => go('/find')}>ぜんぶ見る</button></div>
    <div className="theme-row">${ids.map((id) => html`<${ThemeCard} key=${id} id=${id} />`)}</div>
  </section>`;
}

export function Discover({ SearchBox }) {
  const d = useThemes();
  useScrollMemory('/find', !!d);
  return html`<div className="page find-page">
    <header className="home-top"><h1 className="find-title">みつける</h1></header>
    <${SearchBox} onSubmit=${(q) => go('/search?q=' + encodeURIComponent(q))} />
    ${!d
      ? html`<${Spinner} />`
      : html`<${React.Fragment}>
          ${GROUPS.map(
            ([g, name], i) => html`<${React.Fragment} key=${g}>
              <section className="home-section">
                <div className="section-head"><h2>${name}</h2></div>
                <div className="theme-grid">${themesIn(g).map((id) => html`<${ThemeCard} key=${id} id=${id} />`)}</div>
              </section>
              ${i === 1
                ? html`<section className="home-section">
                    <div className="section-head"><h2>アーティスト</h2></div>
                    <div className="face-row">${d.artists.slice(0, 24).map((a) => html`<button key=${a.name} className="face" onClick=${() => go(artistLink(a))}><${ArtistFace} a=${a} size=${64} /><span>${a.name}</span></button>`)}</div>
                  </section>`
                : null}
            </${React.Fragment}>`,
          )}
        </${React.Fragment}>`}
  </div>`;
}

// ---------------------------------------------------------------- 1つのテーマの曲の一覧

export function ThemeList({ params }) {
  const id = params.id;
  const t = THEMES[id];
  const d = useThemes();
  useLibrary();
  const [live, setLive] = useState(null); // { songs, at } | 'fail'
  const [filter, setFilter] = useState('');
  const [opening, setOpening] = useState(null);
  useEffect(() => {
    if (!t?.live) return;
    let on = true;
    liveList(id).then((r) => on && setLive(r || 'fail')).catch(() => on && setLive('fail'));
    return () => {
      on = false;
    };
  }, [id]);
  const waiting = !d || (t?.live && !live);
  const songs = useMemo(() => {
    if (!d || !t) return [];
    if (live?.songs) return live.songs;
    const l = listSongs(id);
    // やさしく弾ける: 初心者向けの譜面を先に開く
    return t.easy ? l.map((s) => ({ ...s, uf: [...s.uf].sort((a, b) => Number(!!b.easy) - Number(!!a.easy)) })) : l;
  }, [d, live, id]);
  useScrollMemory('/list?' + id, !waiting);
  const w = norm(filter);
  const shown = w ? songs.filter((s) => norm(s.title).includes(w) || norm(s.artist).includes(w)) : songs;

  if (!t)
    return html`<div className="page page-center"><p>この一覧は見つかりませんでした。</p><button className="btn" onClick=${() => go('/find', { replace: true })}>みつける へ</button></div>`;
  const open = async (s) => {
    if (opening) return;
    setOpening(itemId(s));
    try {
      await openItem(s, { list: shown, label: t.name });
    } catch (e) {
      toast(e.message, { kind: 'error' });
    } finally {
      setOpening(null);
    }
  };
  return html`<div className="page list-page">
    <header className="page-top">
      <button className="icon-btn" onClick=${() => back('/find')} aria-label="戻る"><${Icon} name="back" /></button>
      <h1>${t.name}</h1>
      <span className="page-top-spacer"></span>
    </header>
    ${waiting
      ? html`<${Spinner} label=${t.live ? 'いまの一覧を読んでいます…' : ''} />`
      : !songs.length
        ? html`<${Empty} icon="cloudOff" title="一覧を出せませんでした">つながる場所で、もう一度開いてみてください。</${Empty}>`
        : html`<p className="list-note">${t.note}<br />${songs.length}曲${t.live ? (live?.songs ? ` ・ ${formatAgo(live.at)}に更新` : ` ・ ${d.made.replaceAll('-', '/')} の一覧`) : ''}</p>
            ${songs.length >= 30 ? html`<input className="fav-filter" type="search" placeholder="曲名・アーティストで絞り込む" value=${filter} onInput=${(e) => setFilter(e.target.value)} aria-label="曲名・アーティストで絞り込む" />` : null}
            ${shown.length
              ? html`<ul className="song-list artist-songs">
                  ${shown.map((s) => html`<${ItemRow} key=${itemId(s)} s=${s} rank=${t.ranked && !w ? songs.indexOf(s) + 1 : 0} busy=${opening === itemId(s)} disabled=${!!opening} onOpen=${() => open(s)} />`)}
                </ul>`
              : html`<p className="muted small">「${filter}」に合う曲はありません</p>`}`}
  </div>`;
}

function ItemRow({ s, rank, busy, disabled, onOpen }) {
  const saved = savedOf(s);
  return html`<li className="song-row">
    <button className=${cx('song-row-main', busy && 'is-busy')} onClick=${onOpen} disabled=${disabled && !busy} aria-busy=${busy}>
      ${rank ? html`<span className=${cx('rank-no', rank <= 3 && 'is-top')}>${rank}</span>` : null}
      <${Artwork} song=${saved?.artwork ? saved : s} size=${46} />
      <span className="song-row-text">
        <span className="song-row-title">${s.title}${saved?.fav ? html` <${StarIcon} on=${true} size=${13} />` : null}</span>
        <span className="song-row-sub"><span className="song-row-who">${s.artist}</span>${saved?.sheet ? html`<span className="saved-tag">保存済み</span>` : null}</span>
      </span>
      ${busy ? html`<span className="spinner spinner-sm" aria-label="開いています"></span>` : html`<${Icon} name="chevron" size=${18} className="row-chevron" />`}
    </button>
  </li>`;
}
