// ひきがたり Edge Function(探す): 曲名の読みがな(五十音順に並べる用)と、いまの人気曲・新しい譜面の一覧を返す。
// 本体と同じ端末の鍵で守る(verify_jwt は使わない)。結果は hikigatari_sheet_cache に置く。歌詞やコードは扱わない。
// 読みがなは AI(Gemini)に作ってもらう。キーは和訳(hikigatari-yaku)と同じものを借りる。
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
  const { data } = await db.from('hikigatari_devices').select('id').eq('key_hash', await sha256('hk:' + key)).maybeSingle();
  return data;
}

async function cacheGet(key: string) {
  const { data } = await db.from('hikigatari_sheet_cache').select('data,fetched_at').eq('key', key).maybeSingle();
  return data ? { data: data.data, age: Date.now() - new Date(data.fetched_at).getTime() } : null;
}
const cachePut = (key: string, data: unknown) =>
  db.from('hikigatari_sheet_cache').upsert({ key, data, fetched_at: new Date().toISOString() });

// ---------------------------------------------------------------- 曲名の読みがな

const GEMINI = 'https://generativelanguage.googleapis.com/v1beta/';
const MODELS = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-flash-latest'];

const YOMI_SYSTEM = [
  'あなたは日本のカラオケの曲目リストを作る人です。曲名の読みがなを、カラオケの五十音順リストに載っている読み方で答えてください。',
  'その曲の実際の読み方(歌手が決めた読み)を知っていれば、それを使います。知らなければ、いちばん自然な読み方にします。',
  '読みは全部ひらがな。英語や数字の部分も、読むとおりのひらがなにします。記号と空白は入れません。',
  '答えは JSON の配列だけ。渡した番号ごとに: [{"i":0,"y":"あおとなつ"}, …]',
].join('\n');

const hira = (s: string) =>
  s.normalize('NFKC').replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60)).replace(/[^ぁ-ゖー]/g, '');

async function askYomi(titles: string[], artist: string) {
  const { data } = await db.from('asayomi_secret').select('v').eq('k', 'gemini_key').maybeSingle();
  const key = Deno.env.get('GEMINI_API_KEY') || data?.v;
  if (!key) return {};
  const text = `歌手: ${artist || '(いろいろ)'}\n${titles.map((t, i) => `${i}: ${t}`).join('\n')}`;
  for (const model of MODELS) {
    try {
      const gc: Record<string, unknown> = { maxOutputTokens: 12000, responseMimeType: 'application/json', thinkingConfig: { thinkingLevel: 'LOW' } };
      const call = () =>
        fetch(`${GEMINI}models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
          body: JSON.stringify({ systemInstruction: { parts: [{ text: YOMI_SYSTEM }] }, contents: [{ role: 'user', parts: [{ text }] }], generationConfig: gc }),
          signal: AbortSignal.timeout(20000),
        });
      let r = await call();
      if (r.status === 400) {
        delete gc.thinkingConfig;
        r = await call();
      }
      if (!r.ok) {
        console.log('yomi:', model, r.status);
        continue;
      }
      const j = await r.json();
      // deno-lint-ignore no-explicit-any
      const out = (j.candidates?.[0]?.content?.parts || []).map((p: any) => p.text || '').join('');
      const list = JSON.parse(out.slice(out.indexOf('['), out.lastIndexOf(']') + 1));
      const got: Record<string, string> = {};
      for (const o of list) {
        const t = titles[Number(o?.i)];
        const y = hira(String(o?.y || '')).slice(0, 60);
        if (t && y) got[t] = y;
      }
      if (Object.keys(got).length) return got;
    } catch (e) {
      console.log('yomi:', model, e instanceof Error ? e.message.slice(0, 120) : String(e));
    }
  }
  return {};
}

// deno-lint-ignore no-explicit-any
async function yomi(body: any) {
  const artist = String(body.artist || '').normalize('NFKC').trim().slice(0, 80);
  const titles = [...new Set((Array.isArray(body.titles) ? body.titles : []).map((t: unknown) => String(t || '').slice(0, 80)).filter(Boolean))].slice(0, 260) as string[];
  if (!titles.length) return { yomi: {} };
  const ck = 'yomi1:' + artist.toLowerCase().replace(/\s+/g, '');
  const had: Record<string, string> = (await cacheGet(ck))?.data || {};
  const miss = titles.filter((t) => !had[t]);
  let all = had;
  if (miss.length) {
    // 多いときは分けて同時に頼む(1つの返事が長くなると待たせるため)
    const parts: string[][] = [];
    for (let i = 0; i < miss.length; i += 70) parts.push(miss.slice(i, i + 70));
    const got = Object.assign({}, ...(await Promise.all(parts.map((p) => askYomi(p, artist)))));
    all = { ...had, ...got };
    if (Object.keys(got).length) await cachePut(ck, all);
  }
  return { yomi: Object.fromEntries(titles.filter((t) => all[t]).map((t) => [t, all[t]])) };
}

// ---------------------------------------------------------------- いまの人気曲・新しい譜面(U-FRET)

const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';
const RANK_TTL = 12 * 3600e3;
type Row = { id: string; title: string; artist: string; easy: boolean };

const unesc = (s: string): string => {
  const f = (x: string) =>
    x.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
      .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return f(f(s)).trim();
};

async function ufretRows(path: string): Promise<Row[]> {
  const r = await fetch('https://www.ufret.jp/' + path, {
    headers: { 'User-Agent': UA, 'Accept-Language': 'ja', 'X-Requested-With': 'XMLHttpRequest' },
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) return [];
  let t = await r.text();
  if (t.startsWith('{')) t = JSON.parse(t).data || '';
  const out: Row[] = [];
  const re = /class="c-list__item\s*(normal|beginner)?[^"]*"[\s\S]*?data-song-id="(\d+)"\s*data-song-name="([^"]*)"\s*data-artist-name="([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) out.push({ id: m[2], title: unesc(m[3]), artist: unesc(m[4]), easy: m[1] === 'beginner' });
  return out;
}

async function rank(type: string) {
  const ck = 'rank1:' + type;
  const had = await cacheGet(ck);
  if (had && had.age < RANK_TTL) return { rows: had.data, at: Date.now() - had.age };
  const paths = type === 'new' ? ['new.php'] : [1, 2, 3, 4, 5].map((p) => `api/rank_pagination.php?page=${p}&type=weekly`);
  const rows = (await Promise.all(paths.map((p) => ufretRows(p).catch(() => [] as Row[])))).flat().slice(0, 260);
  // 読めなかったときは、前に読めた一覧を出す
  if (rows.length < 15) return had ? { rows: had.data, at: Date.now() - had.age } : { rows: [], at: 0 };
  await cachePut(ck, rows);
  return { rows, at: Date.now() };
}

// ---------------------------------------------------------------- 入口

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
  try {
    const body = await req.json().catch(() => ({}));
    if (!(await authDevice(req))) return json({ error: 'この端末はつながっていません', code: 'unpaired' }, 401);
    if (body.action === 'yomi') return json(await yomi(body));
    if (body.action === 'rank') return json(await rank(body.type === 'new' ? 'new' : 'week'));
    return json({ error: 'bad action' }, 400);
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});
