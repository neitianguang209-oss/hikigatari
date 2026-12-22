// ひきがたり Edge Function(和訳): 洋楽の歌詞の和訳(曲全体の流れをふまえた対訳)と、行の中の言葉の意味を返す。
// 本体と同じ端末の鍵で守る。stream:true なら、できた行から順に返す(1行に1つの JSON)。peek:true なら AI に頼まず、いまある訳だけ返す。
// 結果は hikigatari_sheet_cache に置く(同じ曲・同じ歌詞なら AI を呼ばない)。
// Apple Music などの公式の和訳は外のアプリからは読めないので、それに近い質の訳を AI(Gemini)に作ってもらう。
// キーは同じ Supabase の中にある、あさよみ用の Gemini のキー(asayomi_secret.gemini_key)を借りる。
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
  auth: { persistSession: false },
});

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'content-type, x-hk-key, authorization, apikey, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Max-Age': '86400',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json; charset=utf-8' },
  });
}

async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function authDevice(req: Request) {
  const key = req.headers.get('x-hk-key');
  if (!key || key.length < 20) return null;
  const h = await sha256('hk:' + key);
  const { data } = await db.from('hikigatari_devices').select('id').eq('key_hash', h).maybeSingle();
  return data;
}

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/';
// 軽くて速いモデルから頼む(2026-12-22 に自作の歌詞で比べた: Flash-Lite は最初の行が数秒で届き、訳の質も足りる。
// 大きい Flash は混んでいて 503 か、返事まで40秒以上。2.5 Flash はもう使えない=404)
const FAST_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite'];

async function geminiSetup() {
  const { data } = await db.from('asayomi_secret').select('k,v').in('k', ['gemini_key', 'gemini_models']);
  const get = (k: string) => (data || []).find((r: { k: string }) => r.k === k)?.v || '';
  let text: string[] = ['gemini-3.6-flash', 'gemini-flash-latest'];
  try {
    const m = JSON.parse(get('gemini_models') || '{}');
    if (Array.isArray(m.text) && m.text.length) text = m.text.filter((x: string) => !FAST_MODELS.includes(x)).slice(0, 3);
  } catch {
    // 決まった順で
  }
  // 混雑の 503 はすぐ直ることが多いので、軽いモデルを2周してから大きいモデルへ
  return { key: Deno.env.get('GEMINI_API_KEY') || get('gemini_key'), models: [...FAST_MODELS, ...FAST_MODELS, ...text] };
}

// 曲全体を毎回いっしょに渡す(行だけ訳すと、代名詞・くり返し・比喩の意味がずれるため)
const YAKU_SYSTEM = [
  'あなたは洋楽の歌詞の対訳者です。CD の歌詞カードや音楽配信サービスに載る「和訳(対訳)」と同じ品質で訳してください。',
  '渡すのは、ある曲の歌詞の全体と、そのうち訳してほしい行(番号つき)です。',
  '行ごとに次を作ってください。',
  'ja: その行の和訳。曲全体の物語・語り手・相手(you が誰か)・時制をふまえ、日本語の歌詞として自然に読める訳。直訳調(「〜するところの」「彼は」の連発)にしない。スラング・慣用句・比喩は意味をくんで訳す。くり返しの行は同じ訳にそろえる。語り手の一人称と相手の呼び方(僕と君、私とあなた など)は、歌手や歌の内容に合うものを1つ決めて、曲の最後まで変えない。かけ声だけの行(Oh、Yeah など)は空にせず、意味も足さず「オー、オー」「イェー」のように書く。1行は長くても40字ほど。',
  'words: その行で、日本人が意味をつかみにくい単語・熟語・スラング(最大4つ)。[{"w":"英語のまま","m":"この歌での意味(短く)"}]。中学英語で分かる語は入れない。無ければ []。',
  'note: 言葉遊び・文化的な背景・二重の意味など、知ると歌詞が分かる補足を1文(あれば)。無ければ空文字。',
  '答えは1行に1つの JSON だけ(配列で囲まない・コードの囲みや前置きも書かない)。頼まれたすべての行を、番号の順に: {"i":0,"ja":"…","words":[],"note":""}',
].join('\n');

type Item = { ja: string; words: { w: string; m: string }[]; note: string };

type Got = Item & { i: number };

// deno-lint-ignore no-explicit-any
function cleanItem(o: any): Got | null {
  const i = Number(o?.i);
  const ja = String(o?.ja || '').slice(0, 160);
  if (!Number.isInteger(i) || !ja) return null;
  return {
    i,
    ja,
    // deno-lint-ignore no-explicit-any
    words: (Array.isArray(o.words) ? o.words : []).slice(0, 4).map((w: any) => ({ w: String(w?.w || '').slice(0, 40), m: String(w?.m || '').slice(0, 80) })).filter((w: { w: string; m: string }) => w.w && w.m),
    note: String(o.note || '').slice(0, 160),
  };
}

type Ask = { all: string[]; idx: number[]; done: Got[]; title: string; artist: string; key: string };

// 1つのモデルに頼み、できた行から順に onItem へ渡す(全部できるのを待たない)
async function askModel(model: string, q: Ask, signal: AbortSignal, onItem: (g: Got) => void) {
  const text =
    `曲: ${q.title}${q.artist ? ` / ${q.artist}` : ''}\n=== 歌詞の全体 ===\n${q.all.join('\n')}\n` +
    (q.done.length ? `=== もう訳した行(呼び方・調子をこれにそろえる) ===\n${q.done.slice(-8).map((g) => `${q.all[g.i]} → ${g.ja}`).join('\n')}\n` : '') +
    `=== 訳してほしい行 ===\n${q.idx.map((i) => `${i}: ${q.all[i]}`).join('\n')}`;
  // 考える量: 何も書かないと長く考えてから答えるモデルがあるので、短くする
  const gc: Record<string, unknown> = { maxOutputTokens: 16000, thinkingConfig: { thinkingLevel: 'LOW' } };
  const call = () =>
    fetch(`${GEMINI}models/${model}:streamGenerateContent?alt=sse`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': q.key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: YAKU_SYSTEM }] }, contents: [{ role: 'user', parts: [{ text }] }], generationConfig: gc }),
      signal,
    });
  let r = await call();
  if (r.status === 400) {
    // 考える量の設定を受け付けないモデル
    delete gc.thinkingConfig;
    r = await call();
  }
  if (!r.ok || !r.body) throw new Error(`${model} ${r.status}`);
  const rd = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  let out = '';
  const take = (line: string) => {
    // 配列で囲んできたときのために、前後の [ ] , は取る。読めない行は飛ばす(あとで抜けた行として頼み直す)
    const s = line.trim().replace(/^\[|\]$/g, '').replace(/,$/, '').trim();
    if (!s.startsWith('{')) return;
    try {
      const g = cleanItem(JSON.parse(s));
      if (g) onItem(g);
    } catch {
      // 書きまちがいの行
    }
  };
  while (true) {
    const { value, done } = await rd.read();
    if (done) break;
    buf += value;
    let k;
    while ((k = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, k).trim();
      buf = buf.slice(k + 1);
      if (!line.startsWith('data:')) continue;
      // deno-lint-ignore no-explicit-any
      let j: any;
      try {
        j = JSON.parse(line.slice(5));
      } catch {
        continue;
      }
      for (const p of j?.candidates?.[0]?.content?.parts || []) if (p.text && !p.thought) out += p.text;
      let n;
      while ((n = out.indexOf('\n')) >= 0) {
        take(out.slice(0, n));
        out = out.slice(n + 1);
      }
    }
  }
  take(out);
}

const FIRST_MS = 5000; // 最初の行がこれだけ来なければ、待ったまま次のモデルにも頼む(先に書き始めたほうを使う)
const STALL_MS = 9000; // 書き始めたのに止まったら、残りの行を次のモデルに頼む
const LIMIT_MS = 55000;

// 曲の和訳を作る。できた行から emit へ。戻り値 = うまくいかなかった理由(記録用)
function yakuMake(lines: string[], title: string, artist: string, key: string, models: string[], emit: (g: Got) => void): Promise<string[]> {
  const done: Got[] = [];
  const left = new Set(lines.map((_, i) => i));
  const why: string[] = [];
  type Run = { ctrl: AbortController; model: string; at: number };
  const runs = new Set<Run>();
  let leader: Run | null = null;
  let next = 0;
  let lastStart = 0;
  let ended = 0; // 最後まで書き終えた回数(2回頼んでも抜ける行は、あきらめる)
  const t0 = Date.now();
  return new Promise((resolve) => {
    let over = false;
    const finish = () => {
      if (over) return;
      over = true;
      clearInterval(tick);
      for (const r of runs) r.ctrl.abort();
      resolve(why);
    };
    const start = () => {
      if (over) return;
      if (next >= models.length) {
        if (!runs.size) finish();
        return;
      }
      const run: Run = { ctrl: new AbortController(), model: models[next++], at: Date.now() };
      runs.add(run);
      lastStart = run.at;
      askModel(run.model, { all: lines, idx: [...left], done, title, artist, key }, run.ctrl.signal, (g) => {
        if (over || (leader && leader !== run)) return;
        if (!leader) {
          leader = run;
          for (const r of runs) if (r !== run) r.ctrl.abort();
        }
        run.at = Date.now();
        if (!left.delete(g.i)) return;
        done.push(g);
        emit(g);
        if (!left.size) finish();
      })
        .then(
          () => {
            if (!left.size) return;
            if (leader === run) {
              why.push(`${run.model} 残り${left.size}行`);
              if (++ended >= 2) finish();
            } else if (!leader) why.push(`${run.model} empty`);
          },
          (e) => {
            if (!run.ctrl.signal.aborted) why.push(e instanceof Error ? e.message : String(e));
          },
        )
        .finally(() => {
          runs.delete(run);
          if (leader === run) leader = null;
          // すぐ断られたとき(混雑)は、ひと呼吸おいてから次へ
          setTimeout(() => {
            if (!over && !leader && !runs.size) start();
          }, 600);
        });
    };
    const tick = setInterval(() => {
      const now = Date.now();
      if (now - t0 > LIMIT_MS) {
        why.push('時間切れ');
        finish();
      } else if (leader) {
        if (now - leader.at > STALL_MS) {
          why.push(`${leader.model} 途中で止まった`);
          const r = leader;
          leader = null;
          r.ctrl.abort();
          start();
        }
      } else if (now - lastStart > FIRST_MS && next < models.length) start();
    }, 500);
    start();
  });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    // deno-lint-ignore no-explicit-any
    const body: any = await req.json().catch(() => ({}));
    const dev = await authDevice(req);
    if (!dev) return json({ error: 'この端末はつながっていません', code: 'unpaired' }, 401);
    if (body.action !== 'yaku') return json({ error: 'unknown action' }, 400);
    const title = String(body.title || '').slice(0, 120).trim();
    const artist = String(body.artist || '').slice(0, 120).trim();
    // deno-lint-ignore no-explicit-any
    const lines: string[] = (Array.isArray(body.lines) ? body.lines : []).slice(0, 160).map((l: any) => String(l || '').slice(0, 200));
    if (!lines.length) return json({ items: [] });
    const ck = `yaku1:${(await sha256(`${artist}|${title}|` + lines.join('\n'))).slice(0, 40)}`;
    if (!body.force) {
      const { data } = await db.from('hikigatari_sheet_cache').select('data').eq('key', ck).maybeSingle();
      if (data?.data?.length === lines.length) return json({ items: data.data, cached: true });
    }
    // peek: AI には頼まず、いま出せる訳だけをすぐ返す(「読み」を作ったときの短い訳があれば、それを仮に出せる)
    if (body.peek) {
      const { data } = await db.from('hikigatari_sheet_cache').select('data').eq('key', `pron1:${(await sha256(lines.join('\n'))).slice(0, 40)}`).maybeSingle();
      const d = data?.data;
      return json({ items: [], draft: Array.isArray(d) && d.length === lines.length ? d.map((x: { ja?: string } | null) => x?.ja || '') : null });
    }
    const { key, models } = await geminiSetup();
    if (!key) throw new Error('AI のキーがありません');
    const items: (Item | null)[] = lines.map(() => null);
    let send: (o: unknown) => void = () => {};
    const work = (async () => {
      const why = await yakuMake(lines, title, artist, key, models, (g) => {
        items[g.i] = { ja: g.ja, words: g.words, note: g.note };
        send(g);
      });
      if (why.length) console.log('yaku:', why.join(' | ').slice(0, 400));
      const n = items.filter(Boolean).length;
      if (n >= lines.length * 0.9) await db.from('hikigatari_sheet_cache').upsert({ key: ck, data: items, fetched_at: new Date().toISOString() });
      return n ? '' : /429|503/.test(why.join(' ')) ? 'AI が混み合っています' : 'AI から訳が返ってきませんでした';
    })();
    if (!body.stream) {
      const err = await work;
      return err ? json({ error: err, code: 'ai' }, 503) : json({ items });
    }
    // stream: できた行から1行ずつ返す(1行に1つの JSON。最後に done か error)
    const enc = new TextEncoder();
    const out = new ReadableStream({
      start(c) {
        const put = (s: string) => {
          try {
            c.enqueue(enc.encode(s));
          } catch {
            // 画面を閉じた(訳は最後まで作って、控えに残す)
          }
        };
        put('\n');
        send = (o) => put(JSON.stringify(o) + '\n');
        const beat = setInterval(() => put('\n'), 4000);
        work
          .then((err) => send(err ? { error: err, code: 'ai' } : { done: true }), (e) => send({ error: e instanceof Error ? e.message : String(e) }))
          .finally(() => {
            clearInterval(beat);
            try {
              c.close();
            } catch {
              // もう閉じている
            }
          });
      },
    });
    // deno-lint-ignore no-explicit-any
    (globalThis as any).EdgeRuntime?.waitUntil?.(work.catch(() => {}));
    return new Response(out, { headers: { ...CORS, 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' } });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});
