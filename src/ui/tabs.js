// 下のタブ(ホーム・みつける・チューナー)。曲の画面・入力の画面では出さない
import React, { useState } from 'react';
import htm from 'htm';
import { Icon } from './icons.js';
import { TunerSheet, prepareTuner } from './tuner.js';
import { go } from '../lib/router.js';
import { cx } from '../lib/util.js';
const html = htm.bind(React.createElement);

const FIND = ['/find', '/list', '/artist'];
export const hasTabs = (path) => ['/', '', '/search', ...FIND].includes(path);

export function TabBar({ path }) {
  const [tuner, setTuner] = useState(false);
  const home = path === '/' || path === '';
  const find = FIND.includes(path);
  // いる画面のタブをもう一度押したら、いちばん上へ
  const to = (p, here) => (here ? window.scrollTo({ top: 0, behavior: 'smooth' }) : go(p));
  return html`<${React.Fragment}>
    <nav className="tabbar" aria-label="画面の切り替え">
      <div className="tabbar-in">
        <button className=${cx('tab', home && 'is-on')} aria-current=${home ? 'page' : null} onClick=${() => to('/', home)}><${Icon} name="home" size=${23} /><span>ホーム</span></button>
        <button className=${cx('tab', find && 'is-on')} aria-current=${find ? 'page' : null} onClick=${() => to('/find', path === '/find')}><${Icon} name="compass" size=${23} /><span>みつける</span></button>
        <button className="tab" onClick=${() => { prepareTuner(); setTuner(true); }}><${Icon} name="tuner" size=${23} /><span>チューナー</span></button>
      </div>
    </nav>
    <${TunerSheet} open=${tuner} onClose=${() => setTuner(false)} />
  </${React.Fragment}>`;
}
