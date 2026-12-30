// 블로그의 공감 하트와 방문자 수를 세는 작은 서버 (Cloudflare Worker + D1).
//
//   POST /hit    { path, view, visit }  → { today, total, views, hearts }
//   POST /heart  { path, on }           → { hearts }
//
// - path  : 글 주소(예: "/reading/carrot/"). 글이 아닌 쪽에서는 보내지 않는다.
// - view  : 이 글의 조회수를 하나 올릴지. visit: 오늘 방문 수를 하나 올릴지.
//   같은 브라우저에서 하루에 한 번만 true로 보내는 것은 블로그 쪽 스크립트가 맡는다.
// - 방문자의 IP 주소나 브라우저 정보는 저장하지 않는다. 저장하는 것은 숫자뿐이다.

const PATH_RE = /^\/(?:[a-z0-9][a-z0-9-]{0,80}\/){1,3}$/; // 글 주소 형태만 받는다
const MAX_POSTS = 2000;                                    // 엉뚱한 주소로 행이 끝없이 늘지 않게
const BOT_RE = /bot|crawl|spider|slurp|headless|preview|fetch|monitor|lighthouse/i;

// 날짜는 한국 시간 기준
function today() {
  return new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10);
}

function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin') || '';
  const list = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.includes(origin) ? origin : null;
}

function reply(body, status, origin) {
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
  };
  if (origin) headers['Access-Control-Allow-Origin'] = origin;
  return new Response(JSON.stringify(body), { status, headers });
}

async function readBody(request) {
  const text = await request.text();
  if (text.length > 1000) return null;
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

// 글의 행이 없으면 만든다. 행 수가 한도를 넘으면 만들지 않는다.
async function ensurePost(db, path) {
  await db
    .prepare('INSERT INTO posts (path) SELECT ?1 WHERE (SELECT COUNT(*) FROM posts) < ?2 ON CONFLICT(path) DO NOTHING')
    .bind(path, MAX_POSTS)
    .run();
}

async function hit(db, data, countable) {
  const day = today();
  const path = typeof data.path === 'string' && PATH_RE.test(data.path) ? data.path : null;

  if (countable && data.visit === true) {
    await db.batch([
      db.prepare("INSERT INTO visits (day, count) VALUES (?1, 1) ON CONFLICT(day) DO UPDATE SET count = count + 1").bind(day),
      db.prepare("INSERT INTO visits (day, count) VALUES ('total', 1) ON CONFLICT(day) DO UPDATE SET count = count + 1"),
    ]);
  }
  if (path && countable && data.view === true) {
    await ensurePost(db, path);
    await db.prepare('UPDATE posts SET views = views + 1 WHERE path = ?1').bind(path).run();
  }

  const site = await db
    .prepare("SELECT (SELECT count FROM visits WHERE day = ?1) AS today, (SELECT count FROM visits WHERE day = 'total') AS total")
    .bind(day)
    .first();
  const result = { today: site?.today ?? 0, total: site?.total ?? 0 };
  if (path) {
    const post = await db.prepare('SELECT views, hearts FROM posts WHERE path = ?1').bind(path).first();
    result.views = post?.views ?? 0;
    result.hearts = post?.hearts ?? 0;
  }
  return result;
}

async function heart(db, data) {
  const path = typeof data.path === 'string' && PATH_RE.test(data.path) ? data.path : null;
  if (!path || typeof data.on !== 'boolean') return null;
  await ensurePost(db, path);
  await db
    .prepare(data.on
      ? 'UPDATE posts SET hearts = hearts + 1 WHERE path = ?1'
      : 'UPDATE posts SET hearts = MAX(hearts - 1, 0) WHERE path = ?1')
    .bind(path)
    .run();
  const post = await db.prepare('SELECT hearts FROM posts WHERE path = ?1').bind(path).first();
  return { hearts: post?.hearts ?? 0 };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = allowedOrigin(request, env);

    if (request.method === 'OPTIONS') {
      const headers = { 'Vary': 'Origin' };
      if (origin) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
        headers['Access-Control-Allow-Headers'] = 'Content-Type';
        headers['Access-Control-Max-Age'] = '86400';
      }
      return new Response(null, { status: origin ? 204 : 403, headers });
    }
    if (request.method !== 'POST') return reply({ error: 'not found' }, 404, origin);
    // 블로그에서 온 요청만 받는다.
    if (!origin) return reply({ error: 'forbidden' }, 403, null);

    try {
      const data = await readBody(request);
      if (!data) return reply({ error: 'bad request' }, 400, origin);

      if (url.pathname === '/hit') {
        const countable = !BOT_RE.test(request.headers.get('User-Agent') || '');
        return reply(await hit(env.DB, data, countable), 200, origin);
      }
      if (url.pathname === '/heart') {
        const result = await heart(env.DB, data);
        return result ? reply(result, 200, origin) : reply({ error: 'bad request' }, 400, origin);
      }
      return reply({ error: 'not found' }, 404, origin);
    } catch (error) {
      console.error(error);
      return reply({ error: 'server error' }, 500, origin);
    }
  },
};
