// ひきがたり Edge Function(和訳): 洋楽の歌詞の和訳(曲全体の流れをふまえた対訳)と、行の中の言葉の意味を返す。
// 本体と同じ端末の鍵で守る。結果は hikigatari_sheet_cache に置く(同じ曲・同じ歌詞なら AI を呼ばない)。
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
const TEXT_MODELS = ['gemini-2.5-flash', 'gemini-2.0-flash', 'gemini-flash-latest'];

async function geminiSetup() {
  const { data } = await db.from('asayomi_secret').select('k,v').in('k', ['gemini_key', 'gemini_models']);
  const get = (k: string) => (data || []).find((r: { k: string }) => r.k === k)?.v || '';
  let models = TEXT_MODELS;
  try {
    const m = JSON.parse(get('gemini_models') || '{}');
    if (Array.isArray(m.text) && m.text.length) models = [...new Set([...m.text.slice(0, 3), ...TEXT_MODELS])];
  } catch {
    // 決まった順で
  }
  return { key: Deno.env.get('GEMINI_API_KEY') || get('gemini_key'), models };
}

// 曲全体を毎回いっしょに渡す(行だけ訳すと、代名詞・くり返し・比喩の意味がずれるため)
const YAKU_SYSTEM = [
  'あなたは洋楽の歌詞の対訳者です。CD の歌詞カードや音楽配信サービスに載る「和訳(対訳)」と同じ品質で訳してください。',
  '渡すのは、ある曲の歌詞の全体と、そのうち訳してほしい行(番号つき)です。',
  '行ごとに次を作ってください。',
  'ja: その行の和訳。曲全体の物語・語り手・相手(you が誰か)・時制をふまえ、日本語の歌詞として自然に読める訳。直訳調(「〜するところの」「彼は」の連発)にしない。スラング・慣用句・比喩は意味をくんで訳す。くり返しの行は同じ訳にそろえる。1行は長くても40字ほど。',
  'words: その行で、日本人が意味をつかみにくい単語・熟語・スラング(最大4つ)。[{"w":"英語のまま","m":"この歌での意味(短く)"}]。中学英語で分かる語は入れない。無ければ []。',
  'note: 言葉遊び・文化的な背景・二重の意味など、知ると歌詞が分かる補足を1文(あれば)。無ければ空文字。',
  '答えは JSON の配列だけ: [{"i":0,"ja":"…","words":[],"note":""}, …]。頼まれたすべての行に答える。',
].join('\n');

type Item = { ja: string; words: { w: string; m: string }[]; note: string };

async function yakuChunk(all: string[], from: number, n: number, title: string, artist: string, key: string, models: string[]) {
  const text = `曲: ${title}${artist ? ` / ${artist}` : ''}\n=== 歌詞の全体 ===\n${all.join('\n')}\n=== 訳してほしい行 ===\n` + all.slice(from, from + n).map((l, k) => `${from + k}: ${l}`).join('\n');
  for (const model of models) {
    const gc: Record<string, unknown> = { temperature: 0.3, maxOutputTokens: 12000, responseMimeType: 'application/json' };
    // 訳の質を上げるため、2.5-flash は少しだけ考えさせる
    if (/2\.5-flash/.test(model)) gc.thinkingConfig = { thinkingBudget: 1024 };
    const r = await fetch(`${GEMINI}models/${model}:generateContent`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ systemInstruction: { parts: [{ text: YAKU_SYSTEM }] }, contents: [{ role: 'user', parts: [{ text }] }], generationConfig: gc }),
      signal: AbortSignal.timeout(90000),
    }).catch(() => null);
    if (!r) continue;
    if (!r.ok) {
      if (r.status === 401 || r.status === 403) throw new Error('AI のキーが使えません');
      continue;
    }
    // deno-lint-ignore no-explicit-any
    const j: any = await r.json().catch(() => ({}));
    // deno-lint-ignore no-explicit-any
    const raw = (j?.candidates?.[0]?.content?.parts || []).filter((p: any) => p.text && !p.thought).map((p: any) => p.text).join('');
    try {
      const arr = JSON.parse(raw.replace(/^```(?:json)?|```$/g, '').trim());
      if (!Array.isArray(arr)) continue;
      return arr
        // deno-lint-ignore no-explicit-any
        .map((o: any) => ({
          i: Number(o.i),
          ja: String(o.ja || '').slice(0, 160),
          // deno-lint-ignore no-explicit-any
          words: (Array.isArray(o.words) ? o.words : []).slice(0, 4).map((w: any) => ({ w: String(w?.w || '').slice(0, 40), m: String(w?.m || '').slice(0, 80) })).filter((w: { w: string; m: string }) => w.w && w.m),
          note: String(o.note || '').slice(0, 160),
        }))
        .filter((o: { i: number }) => o.i >= from && o.i < from + n);
    } catch {
      // 次のモデルで
    }
  }
  return [];
}

async function yakuMake(lines: string[], title: string, artist: string) {
  const { key, models } = await geminiSetup();
  if (!key) throw new Error('AI のキーがありません');
  const CH = 40;
  const parts = [];
  for (let s = 0; s < lines.length; s += CH) parts.push(yakuChunk(lines, s, Math.min(CH, lines.length - s), title, artist, key, models));
  const got = (await Promise.all(parts)).flat();
  const out: (Item | null)[] = lines.map(() => null);
  for (const g of got) if (Number.isInteger(g.i) && !out[g.i] && g.ja) out[g.i] = { ja: g.ja, words: g.words, note: g.note };
  return out;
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
    const items = await yakuMake(lines, title, artist);
    if (items.filter(Boolean).length >= lines.length * 0.8) await db.from('hikigatari_sheet_cache').upsert({ key: ck, data: items, fetched_at: new Date().toISOString() });
    return json({ items });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 502);
  }
});
