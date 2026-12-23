# テーマ別リスト(src/data/themes.js)を作る。
#   python build-themes.py <作業フォルダ> fetch   … U-FRET の特集・ランキングを読む(raw.json)
#   python build-themes.py <作業フォルダ> art     … 曲ごとのジャケットを iTunes から集める(art.json。途中から続きができる)
#   python build-themes.py <作業フォルダ> build   … themes.txt と合わせて src/data/themes.js を書き出す
# 曲名・アーティスト名・譜面の番号・ジャケットの場所だけを持つ(歌詞やコードは入れない)
import concurrent.futures as cf, html, json, os, re, sys, time, unicodedata, urllib.parse, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
WORK, STEP = sys.argv[1], sys.argv[2]
UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
P = lambda n: os.path.join(WORK, n)


def get(u, tries=3):
    for i in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(u, headers={'User-Agent': UA, 'X-Requested-With': 'XMLHttpRequest'}), timeout=20).read().decode('utf-8', 'replace')
        except Exception as e:
            code = getattr(e, 'code', 0)
            if code in (403, 429):
                raise
            time.sleep(1 + i)
    return ''


def hira(s):
    return ''.join(chr(ord(c) - 0x60) if 'ァ' <= c <= 'ヶ' else c for c in s)


def norm(s):
    s = unicodedata.normalize('NFKC', s or '').lower()
    return hira(re.sub(r'[\s・,.、。!?\'"’“”\-‐―~〜_()\[\]【】「」『』/:;&+*×]', '', s))


def base(t):
    s = unicodedata.normalize('NFKC', t or '')
    for _ in range(5):
        n = re.sub(r'\s*[(\[【「『〔][^()\[\]【】「」『』〔〕]*[)\]】」』〕]\s*', ' ', s)
        if n == s:
            break
        s = n
    s = re.sub(r'\s+[(\[【].*$', '', s)
    s = re.sub(r'\s+-\s+.*$', '', s)
    s = re.sub(r'\s+(feat\.?|ft\.|featuring)\s*\S.*$', '', s, flags=re.I)
    s = re.sub(r'\s+', ' ', s).strip()
    return s or (t or '').strip()


# U-FRET での書き方が Apple Music とちがう人
ALIAS = {
    'エド・シーラン': 'Ed Sheeran', 'ブルーノ・マーズ': 'Bruno Mars', '荒井由実(松任谷由実)': '荒井由実', 'ザ・タイマーズ': 'THE TIMERS',
    'アース・ウィンド・アンド・ファイアー': 'Earth, Wind & Fire', 'オードリー・ヘプバーン': 'Audrey Hepburn', 'ビング・クロスビー': 'Bing Crosby',
    'DAOKO×米津玄師': 'DAOKO', '浦島太郎(桐谷健太)': '桐谷健太', 'ハチワレ(CV:田中誠人)': 'ハチワレ', '桜高軽音部': '放課後ティータイム',
    '涼宮ハルヒ(平野綾)': '平野綾', 'ランカ・リー＝中島愛': '中島愛', '藤岡藤巻と大橋のぞみ': '大橋のぞみ', 'GReeeeN': 'GRe4N BOYZ',
    '小枝理子＆小笠原秋': '小枝理子', 'NANA starring MIKA NAKASHIMA': 'NANA starring MIKA NAKASHIMA', '井上陽水・安全地帯': '井上陽水',
}


def names(a):
    out = [a]
    if a in ALIAS:
        out.append(ALIAS[a])
    m = re.match(r'(.+?)\s*(?:feat\.?|ft\.|with )', a)
    if m:
        out.append(m.group(1).strip())
    m = re.search(r'feat\.?\s*(.+)$', a)
    if m:
        out.append(m.group(1).strip())
    m = re.search(r'\((.+)\)', a)
    if m:
        out += [m.group(1), a[: m.start()].strip()]
    return [x for x in dict.fromkeys(out) if x]


def same(a, b):
    y = norm(b)
    return any((x := norm(n)) and y and (x == y or x in y or y in x) for n in names(a))


R = re.compile(r'class="c-list__item\s*(normal|beginner)?[^"]*"[\s\S]*?data-song-id="(\d+)"\s*data-song-name="([^"]*)"\s*data-artist-name="([^"]*)"')


def items(t):
    if t.startswith('{'):
        t = json.loads(t).get('data') or ''
    return [[i, html.unescape(html.unescape(a)).strip(), html.unescape(html.unescape(b)).strip(), k == 'beginner'] for k, i, a, b in R.findall(t)]


def tag(name):
    q = urllib.parse.quote(name)
    out = items(get('https://www.ufret.jp/pickup.php?tag=' + q))
    for p in range(2, 6):
        x = items(get(f'https://www.ufret.jp/api/pickup_pagination.php?page={p}&tag={q}'))
        if not x:
            break
        out += x
    return out


def pages(api, typ):
    out = []
    for p in range(1, 6):
        out += items(get(f'https://www.ufret.jp/api/{api}?page={p}&type={typ}'))
    return out


def read_themes():
    th, cur = {}, None
    for l in open(os.path.join(HERE, 'themes.txt'), encoding='utf-8'):
        l = l.strip()
        if l.startswith('## '):
            cur = th.setdefault(l[3:].strip(), [])
        elif l and not l.startswith('#') and cur is not None:
            cur.append(l)
    return th


key = lambda t, a: norm(base(t)) + '|' + norm(a)

if STEP == 'fetch':
    th = read_themes()
    jobs = {'@tag ' + n: (tag, n) for n in ['定番', '冬', 'クリスマス', '卒業', '春', '夏', '応援', '弾き語り', '結婚式', '家族', '洋楽', 'ジブリ', 'アニメ', 'ボカロ', 'ドラマ', '映画']}
    jobs['@list rank-week'] = (lambda _: pages('rank_pagination.php', 'weekly'), 0)
    jobs['@list rank-all'] = (lambda _: pages('rank_pagination.php', 'historical'), 0)
    jobs['@list beginner'] = (lambda _: pages('beginner_pagination.php', 'rank'), 0)
    with cf.ThreadPoolExecutor(4) as ex:
        raw = dict(zip(jobs, ex.map(lambda k: jobs[k][0](jobs[k][1]), jobs)))
    have = {key(a, b) for v in raw.values() for _, a, b, _ in v}
    miss = [l.split('|') for v in th.values() for l in v if l[0] not in '@-' and key(*l.split('|')) not in have]
    miss = list(dict.fromkeys(map(tuple, miss)))

    def find(m):
        r = items(get('https://www.ufret.jp/search.php?key=' + urllib.parse.quote(m[0])))
        return [x for x in r if norm(base(x[1])) == norm(base(m[0])) and same(m[1], x[2])], [f'{x[1]}|{x[2]}' for x in r[:5]]

    with cf.ThreadPoolExecutor(3) as ex:
        for m, (hit, near) in zip(miss, ex.map(find, miss)):
            raw['@find ' + '|'.join(m)] = hit
            print('探した', '|'.join(m), '→', hit[:2] or f'見つからない(近いもの {near})')
    json.dump(raw, open(P('raw.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    print({k: len(v) for k, v in raw.items() if not k.startswith('@find')})

if STEP in ('art', 'build'):
    raw = json.load(open(P('raw.json'), encoding='utf-8'))
    pool = {}  # key → {t, a, uf, easy}
    for v in raw.values():
        for i, t, a, easy in v:
            s = pool.setdefault(key(t, a), {'t': base(t), 'a': a, 'uf': None, 'easy': None})
            s['easy' if easy else 'uf'] = s['easy' if easy else 'uf'] or int(i)
    out, lost = {}, []
    for name, rows in read_themes().items():
        ks, drop = [], {key(*l[1:].split('|')) for l in rows if l[0] == '-'}
        for l in rows:
            if l[0] == '@':
                ks += [key(t, a) for _, t, a, _ in raw[l]]
            elif l[0] != '-':
                k = key(*l.split('|'))
                if k not in pool:
                    t, a = l.split('|')
                    k = next((q for q, s in pool.items() if norm(s['t']) == norm(base(t)) and same(a, s['a'])), None)
                if k:
                    ks.append(k)
                else:
                    lost.append(name + ': ' + l)
        out[name] = [k for k in dict.fromkeys(ks) if k not in drop]
    used = list(dict.fromkeys(k for v in out.values() for k in v))
    art = json.load(open(P('art.json'), encoding='utf-8')) if os.path.exists(P('art.json')) else {}

if STEP == 'art':
    # アーティストごとにまとめて引く(200曲まで1回で来る)→ 見つからない曲だけ1曲ずつ
    limit = float(sys.argv[3]) if len(sys.argv) > 3 else 50
    t0 = time.time()

    def itunes(params, en=False):
        # 洋楽はアメリカの店で引く(日本の店だと「レット・イット・ビー」「ビートルズ」で返ってきて合わない)
        store = 'country=us' if en else 'country=jp&lang=ja_jp'
        for w in (0, 12, 25):
            time.sleep(w)
            try:
                return json.loads(get('https://itunes.apple.com/search?entity=song&' + store + '&' + urllib.parse.urlencode(params)) or '{}').get('results', [])
            except Exception as e:
                print('待つ', getattr(e, 'code', e))
        return None

    def take(k, r, us):
        s = pool[k]
        best = None
        for x in r:
            if norm(base(x.get('trackName', ''))) != norm(s['t']) or not same(s['a'], x.get('artistName', '')) or not x.get('artworkUrl100'):
                continue
            plain = norm(x['trackName']) == norm(s['t'])
            rank = (not plain, x.get('releaseDate', '9'))
            if best is None or rank < best[0]:
                best = (rank, [x['artworkUrl100'], 0 if us else x['trackId'], x.get('trackTimeMillis') or 0])
        if best:
            art[k] = best[1]
        return bool(best)

    todo = [k for k in used if k not in art]
    by = {}
    for k in todo:
        by.setdefault(pool[k]['a'], []).append(k)
    done_a = set(art.get('_artists', []))
    n = 0
    for a, ks in sorted(by.items(), key=lambda x: -len(x[1])):
        if time.time() - t0 > limit:
            break
        en = lambda k: (ALIAS.get(a, a) + pool[k]['t']).isascii()
        if a not in done_a and len(ks) > 1:
            r = itunes({'term': names(a)[1] if len(names(a)) > 1 and a in ALIAS else a, 'attribute': 'artistTerm', 'limit': 200}, all(map(en, ks)))
            n += 1
            if r is None:
                break
            for k in ks:
                take(k, r, all(map(en, ks)))
            done_a.add(a)
            time.sleep(1.2)
        for k in ks:
            if k in art or time.time() - t0 > limit:
                continue
            r = itunes({'term': pool[k]['t'] + ' ' + (ALIAS.get(a) or names(a)[-1 if 'feat' in a else 0]), 'limit': 25}, en(k))
            n += 1
            if r is None:
                break
            if not take(k, r, en(k)):
                art[k] = None
            time.sleep(1.2)
    art['_artists'] = sorted(done_a)
    json.dump(art, open(P('art.json'), 'w', encoding='utf-8'), ensure_ascii=False)
    left = sum(k not in art for k in used)
    print(f'{n}回 {time.time() - t0:.0f}秒 / 全{len(used)}曲 ジャケットあり{sum(bool(art.get(k)) for k in used)} なし{sum(k in art and not art[k] for k in used)} 残り{left}')

if STEP == 'build':
    idx = {k: i for i, k in enumerate(used)}
    pre = 'https://is1-ssl.mzstatic.com/image/thumb/'
    songs = []
    for k in used:
        s, x = pool[k], art.get(k)
        row = [s['t'], s['a'], s['uf'] or 0, s['easy'] or 0]
        if x:
            row += [x[0].replace(pre, '~').replace('/100x100bb.jpg', '^'), x[1], x[2]]
        songs.append(row)
    dst = os.path.join(HERE, '..', 'src', 'data', 'themes.js')
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    with open(dst, 'w', encoding='utf-8', newline='\n') as f:
        f.write('// tools/build-themes.py が書き出したもの(直すときは tools/themes.txt を直して作り直す)\n')
        f.write('// 曲: [曲名, アーティスト, U-FRET の番号, 初心者ver の番号, ジャケット, Apple Music の番号, 長さ(ミリ秒)]\n')
        f.write(f"export const MADE = '{time.strftime('%Y-%m-%d')}';\n")
        f.write('export const SONGS = [\n' + ''.join(json.dumps(r, ensure_ascii=False, separators=(',', ':')) + ',\n' for r in songs) + '];\n')
        f.write('export const LISTS = {\n' + ''.join(f"  {json.dumps(n)}: {json.dumps([idx[k] for k in v], separators=(',', ':'))},\n" for n, v in out.items()) + '};\n')
    print({n: len(v) for n, v in out.items()}, len(songs), '曲', os.path.getsize(dst), 'バイト')
    print('見つからなかった曲:', lost)
