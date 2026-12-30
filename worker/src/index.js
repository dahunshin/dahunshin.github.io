// 블로그의 공감 하트, 방문자 수, 댓글을 맡는 작은 서버 (Cloudflare Worker + D1).
//
//   POST /hit             { path, view, visit }     → { today, total, views, hearts, comments }
//   POST /heart           { path, on }              → { hearts }
//   POST /comments        { path }                  → { comments: [{ id, parent, name, body, owner, at, edited, moderated, deleted }] }
//   POST /comment         { path, name, password, body, parent, key } → { comment }
//   POST /comment/edit    { id, password, body }    → { comment }
//   POST /comment/delete  { id, password }          → { deleted }
//   POST /admin/posts     { key }                   → { posts: [{ path, count, latest }] }   댓글이 달린 글, 최근 댓글 순
//   POST /admin/edit      { key, id, body }         → { comment }   내용을 고친다.
//   POST /admin/delete    { key, ids }              → { deleted }   지운 수. 달린 답글도 함께 지운다.
//
// - path  : 글 주소(예: "/reading/carrot/"). 글이 아닌 쪽에서는 보내지 않는다.
// - view  : 이 글의 조회수를 하나 올릴지. visit: 오늘 방문 수를 하나 올릴지.
//   같은 브라우저에서 하루에 한 번만 true로 보내는 것은 블로그 쪽 스크립트가 맡는다.
// - parent: 답글이면 그 댓글의 id. 답글은 한 단계만 둔다(답글에 단 답글은 같은 윗댓글 아래에 이어진다).
// - key   : 관리용 암호. 서버에 비밀 값 ADMIN_KEY로 등록해 둔 것과 같아야 한다.
//   댓글을 쓸 때 함께 보내면 "글쓴이" 표시가 붙는다. 보통의 방문자는 보내지 않는다.
// - password: 댓글을 쓸 때 정하는 비밀번호. 쓴 사람이 나중에 그 댓글을 고치거나 지울 때 다시 넣는다.
//   비밀번호 자체는 저장하지 않는다(아래 "댓글 비밀번호" 참고).
// - 댓글은 쓰는 즉시 공개된다. 저장하는 것은 이름·내용·쓴 시각과, 비밀번호를 한쪽으로만 바꾼 값뿐이다.
// - 방문자의 IP 주소나 브라우저 정보는 저장하지 않는다.

const PATH_RE = /^\/(?:[a-z0-9][a-z0-9-]{0,80}\/){1,3}$/; // 글 주소 형태만 받는다
const MAX_POSTS = 2000;                                    // 엉뚱한 주소로 행이 끝없이 늘지 않게
const BOT_RE = /bot|crawl|spider|slurp|headless|preview|fetch|monitor|lighthouse/i;

const NAME_MAX = 20;            // 이름 글자 수
const BODY_MAX = 1000;          // 댓글 글자 수
const COMMENTS_PER_POST = 200;  // 한 글에 달 수 있는 댓글 수 (답글 포함)
const COMMENTS_PER_HOUR = 30;   // 블로그 전체에서 한 시간에 받는 댓글 수. 도배를 막는다.
const ADMIN_POSTS = 500;        // 관리 쪽에 보여 줄 글 수
const ADMIN_KEY_MIN = 16;       // 이보다 짧은 관리용 암호는 받지 않는다
const PASSWORD_MIN = 4;         // 댓글 비밀번호 글자 수
const PASSWORD_MAX = 64;
const PASSWORD_TRIES = 5;       // 댓글 비밀번호를 잇달아 이만큼 틀리면
const PASSWORD_LOCK = 3600;     // 이만큼(초) 그 댓글을 잠근다. 비밀번호를 하나씩 넣어 보는 것을 막는다.

// 댓글을 블로그에 내보낼 때 읽는 칸. 비밀번호에 관한 칸은 넣지 않는다.
const COLUMNS = 'id, parent_id, name, body, owner, created_at, edited_at, edited_by_admin, deleted';

// 요청을 받아들일 수 없을 때 던진다. 블로그에는 { error: 이유 }로 전해진다.
class Refused extends Error {
  constructor(status, reason) {
    super(reason);
    this.status = status;
  }
}

function seconds() {
  return Math.floor(Date.now() / 1000);
}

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
  if (Number(request.headers.get('Content-Length')) > 16000) return null;
  const text = await request.text();
  if (text.length > 4000) return null;
  try {
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

function postPath(data) {
  return typeof data.path === 'string' && PATH_RE.test(data.path) ? data.path : null;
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
  const path = postPath(data);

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
    const post = await db
      .prepare('SELECT (SELECT views FROM posts WHERE path = ?1) AS views, (SELECT hearts FROM posts WHERE path = ?1) AS hearts, (SELECT COUNT(*) FROM comments WHERE path = ?1 AND deleted = 0) AS comments')
      .bind(path)
      .first();
    result.views = post?.views ?? 0;
    result.hearts = post?.hearts ?? 0;
    result.comments = post?.comments ?? 0;
  }
  return result;
}

async function heart(db, data) {
  const path = postPath(data);
  if (!path || typeof data.on !== 'boolean') throw new Refused(400, 'bad request');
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

// ---------- 댓글 ----------

// 댓글은 받은 글자 그대로 저장하고, 블로그는 그것을 글자로만 보여 준다(HTML로 해석하지 않는다).
// 여기서는 보이지 않는 제어 문자와 글자 방향을 뒤집는 문자만 걷어 낸다.
const HIDDEN_RE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ufeff]/g;

function cleanName(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFC').replace(HIDDEN_RE, '').replace(/\s+/g, ' ').trim();
}

function cleanBody(value) {
  if (typeof value !== 'string') return '';
  return value
    .normalize('NFC')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(HIDDEN_RE, '')
    .replace(/[^\S\n]+\n/g, '\n')   // 줄 끝의 공백
    .replace(/\n{3,}/g, '\n\n')     // 빈 줄은 하나까지
    .trim();
}

function letters(text) {
  return Array.from(text).length;
}

// 블로그 주인으로 보일 수 있는 이름인지. 띄어쓰기·대소문자·보이지 않는 문자를 무시하고 견준다.
function reservedName(env, name) {
  const plain = (text) => text.normalize('NFKC').replace(/[\s\p{Cf}]/gu, '').toLowerCase();
  const reserved = (env.RESERVED_NAMES || '').split(',').map(plain).filter(Boolean);
  return reserved.includes(plain(name));
}

// 관리용 암호가 맞는지. 서버에 암호가 등록되어 있지 않으면 누구도 통과하지 못한다.
async function isAdmin(env, key) {
  const secret = env.ADMIN_KEY;
  if (typeof secret !== 'string' || secret.length < ADMIN_KEY_MIN) return false;
  if (typeof key !== 'string' || !key || key.length > 200) return false;
  const encoder = new TextEncoder();
  const [given, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(key)),
    crypto.subtle.digest('SHA-256', encoder.encode(secret)),
  ]);
  return crypto.subtle.timingSafeEqual(given, expected); // 걸린 시간으로 암호를 짐작할 수 없게 견준다
}

// ---------- 댓글 비밀번호 ----------
//
// 비밀번호는 그대로 저장하지 않는다. 댓글마다 다른 소금과, 서버만 아는 비밀 값(COMMENT_SECRET)을 섞어
// 한쪽으로만 바꾼 값(HMAC-SHA256)을 저장한다. 저장소의 내용만으로는 비밀번호를 알아낼 수 없다.
// (비밀번호 저장에 흔히 쓰는 "일부러 느린" 계산은 무료 요금제의 요청당 계산 시간 10ms 안에 들지 않아 쓰지 않는다.)
// COMMENT_SECRET이 서버에 등록되어 있지 않으면 댓글을 받지 않는다.

function validPassword(value) {
  if (typeof value !== 'string') return false;
  const size = letters(value.normalize('NFC'));
  return size >= PASSWORD_MIN && size <= PASSWORD_MAX;
}

function base64(bytes) {
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}

async function seal(env, salt, password) {
  const secret = env.COMMENT_SECRET;
  if (typeof secret !== 'string' || secret.length < 16) throw new Refused(503, 'not ready');
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mark = await crypto.subtle.sign('HMAC', key, encoder.encode(salt + ':' + password.normalize('NFC')));
  return salt + ':' + base64(mark);
}

function sealNew(env, password) {
  return seal(env, base64(crypto.getRandomValues(new Uint8Array(12))), password);
}

// 비밀번호가 맞으면 그 댓글의 행을 돌려주고, 아니면 거절한다.
async function unlock(db, env, id, password) {
  if (!Number.isInteger(id) || id < 1 || !validPassword(password)) throw new Refused(400, 'bad request');
  await seal(env, '', password); // 서버가 준비되지 않았으면 여기서 거절된다
  const now = seconds();

  // 견주기 전에 틀린 횟수부터 올린다. 요청을 한꺼번에 여러 개 보내도 정해진 횟수만 넣어 볼 수 있다.
  const row = await db
    .prepare('UPDATE comments SET fails = fails + 1 WHERE id = ?1 AND deleted = 0 AND secret IS NOT NULL AND locked_until <= ?2 RETURNING id, path, parent_id, secret, fails')
    .bind(id, now)
    .first();
  if (!row) {
    const there = await db.prepare('SELECT id FROM comments WHERE id = ?1 AND deleted = 0 AND secret IS NOT NULL').bind(id).first();
    throw there ? new Refused(429, 'locked') : new Refused(404, 'no comment');
  }

  const encoder = new TextEncoder();
  const given = encoder.encode(await seal(env, row.secret.split(':')[0], password));
  const kept = encoder.encode(row.secret);
  if (given.length === kept.length && crypto.subtle.timingSafeEqual(given, kept)) {
    await db.prepare('UPDATE comments SET fails = 0 WHERE id = ?1').bind(id).run();
    return row;
  }
  if (row.fails >= PASSWORD_TRIES) {
    await db.prepare('UPDATE comments SET fails = 0, locked_until = ?2 WHERE id = ?1').bind(id, now + PASSWORD_LOCK).run();
    throw new Refused(429, 'locked');
  }
  throw new Refused(403, 'wrong password');
}

// ---------- 댓글 읽기와 쓰기 ----------

function shape(row) {
  return {
    id: row.id, parent: row.parent_id ?? null, name: row.name, body: row.body, owner: row.owner === 1,
    at: row.created_at, edited: row.edited_at !== null, deleted: row.deleted === 1,
    // 방문자의 댓글을 마지막으로 고친 사람이 관리자이면 블로그에 "관리자가 수정함"으로 보인다.
    moderated: row.edited_by_admin === 1 && row.owner !== 1,
  };
}

async function listComments(db, data) {
  const path = postPath(data);
  if (!path) throw new Refused(400, 'bad request');
  const { results } = await db
    .prepare('SELECT ' + COLUMNS + ' FROM comments WHERE path = ?1 ORDER BY id LIMIT ?2')
    .bind(path, COMMENTS_PER_POST)
    .all();
  return { comments: results.map(shape) };
}

async function addComment(db, env, data) {
  const path = postPath(data);
  if (!path) throw new Refused(400, 'bad request');

  const owner = data.key !== undefined && data.key !== null && data.key !== '';
  if (owner && !(await isAdmin(env, data.key))) throw new Refused(403, 'wrong key');

  const name = cleanName(data.name);
  const body = cleanBody(data.body);
  if (!name || !body) throw new Refused(400, 'empty');
  if (letters(name) > NAME_MAX || letters(body) > BODY_MAX) throw new Refused(400, 'too long');
  if (!validPassword(data.password)) throw new Refused(400, 'bad password');
  if (!owner && reservedName(env, name)) throw new Refused(400, 'reserved name');
  const secret = await sealNew(env, data.password);

  const now = seconds();
  if (!owner) {
    const recent = await db.prepare('SELECT COUNT(*) AS n FROM comments WHERE created_at > ?1').bind(now - 3600).first();
    if (recent.n >= COMMENTS_PER_HOUR) throw new Refused(429, 'too many');
  }
  const here = await db.prepare('SELECT COUNT(*) AS n FROM comments WHERE path = ?1').bind(path).first();
  if (here.n >= COMMENTS_PER_POST) throw new Refused(409, 'full');

  let parent = null;
  if (data.parent !== undefined && data.parent !== null) {
    if (!Number.isInteger(data.parent) || data.parent < 1) throw new Refused(400, 'bad request');
    const above = await db.prepare('SELECT path, parent_id FROM comments WHERE id = ?1').bind(data.parent).first();
    if (!above || above.path !== path) throw new Refused(404, 'no parent'); // 그사이 지워진 댓글
    parent = above.parent_id ?? data.parent; // 답글에 단 답글은 같은 윗댓글 아래에 잇는다
  }

  const row = await db
    .prepare('INSERT INTO comments (path, parent_id, name, body, owner, secret, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING ' + COLUMNS)
    .bind(path, parent, name, body, owner ? 1 : 0, secret, now)
    .first();
  return { comment: shape(row) };
}

// 쓴 사람이 비밀번호를 넣고 자기 댓글의 내용을 고친다.
async function editComment(db, env, data) {
  const body = cleanBody(data.body);
  if (!body) throw new Refused(400, 'empty');
  if (letters(body) > BODY_MAX) throw new Refused(400, 'too long');
  await unlock(db, env, data.id, data.password);
  const row = await db
    .prepare('UPDATE comments SET body = ?2, edited_at = ?3, edited_by_admin = 0 WHERE id = ?1 RETURNING ' + COLUMNS)
    .bind(data.id, body, seconds())
    .first();
  return { comment: shape(row) };
}

// 답글이 모두 없어진 "지워진 댓글" 자리는 치운다.
async function sweep(db) {
  await db.prepare('DELETE FROM comments WHERE deleted = 1 AND id NOT IN (SELECT parent_id FROM comments WHERE parent_id IS NOT NULL)').run();
}

// 쓴 사람이 비밀번호를 넣고 자기 댓글을 지운다.
// 답글이 달린 댓글은 남의 답글까지 지워지지 않도록 내용만 비우고 "지워진 댓글" 자리를 남긴다.
async function removeComment(db, env, data) {
  const row = await unlock(db, env, data.id, data.password);
  const replies = row.parent_id === null
    ? (await db.prepare('SELECT COUNT(*) AS n FROM comments WHERE parent_id = ?1').bind(row.id).first()).n
    : 0;
  if (replies > 0) {
    await db.prepare("UPDATE comments SET deleted = 1, name = '', body = '', owner = 0, secret = NULL WHERE id = ?1").bind(row.id).run();
  } else {
    await db.prepare('DELETE FROM comments WHERE id = ?1').bind(row.id).run();
    await sweep(db);
  }
  return { deleted: true };
}

// ---------- 관리 ----------

// 댓글이 달린 글과 글마다의 댓글 수(답글 포함), 가장 최근 댓글의 시각
async function adminPosts(db) {
  const { results } = await db
    .prepare('SELECT path, SUM(deleted = 0) AS count, MAX(created_at) AS latest FROM comments GROUP BY path ORDER BY latest DESC LIMIT ?1')
    .bind(ADMIN_POSTS)
    .all();
  return { posts: results };
}

// 관리 쪽에서 댓글의 내용을 고친다. 비밀번호는 필요 없고, 쓴 사람의 비밀번호도 그대로 남는다.
async function adminEdit(db, data) {
  if (!Number.isInteger(data.id) || data.id < 1) throw new Refused(400, 'bad request');
  const body = cleanBody(data.body);
  if (!body) throw new Refused(400, 'empty');
  if (letters(body) > BODY_MAX) throw new Refused(400, 'too long');
  const row = await db
    .prepare('UPDATE comments SET body = ?2, edited_at = ?3, edited_by_admin = 1 WHERE id = ?1 AND deleted = 0 RETURNING ' + COLUMNS)
    .bind(data.id, body, seconds())
    .first();
  if (!row) throw new Refused(404, 'no comment');
  return { comment: shape(row) };
}

// 고른 댓글을 한 번에 지운다. 댓글을 지우면 달린 답글도 함께 지워진다.
async function adminDelete(db, data) {
  const ids = data.ids;
  const valid = Array.isArray(ids) && ids.length >= 1 && ids.length <= COMMENTS_PER_POST && ids.every((id) => Number.isInteger(id) && id > 0);
  if (!valid) throw new Refused(400, 'bad request');
  const result = await db
    .prepare('DELETE FROM comments WHERE id IN (SELECT value FROM json_each(?1)) OR parent_id IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(ids))
    .run();
  await sweep(db);
  return { deleted: result.meta.changes };
}

// ---------- 요청 받기 ----------

async function route(pathname, data, request, env) {
  const db = env.DB;
  if (pathname === '/hit') {
    const countable = !BOT_RE.test(request.headers.get('User-Agent') || '');
    return hit(db, data, countable);
  }
  if (pathname === '/heart') return heart(db, data);
  if (pathname === '/comments') return listComments(db, data);
  if (pathname === '/comment') return addComment(db, env, data);
  if (pathname === '/comment/edit') return editComment(db, env, data);
  if (pathname === '/comment/delete') return removeComment(db, env, data);

  if (pathname.startsWith('/admin/')) {
    if (!(await isAdmin(env, data.key))) throw new Refused(403, 'wrong key');
    if (pathname === '/admin/posts') return adminPosts(db);
    if (pathname === '/admin/edit') return adminEdit(db, data);
    if (pathname === '/admin/delete') return adminDelete(db, data);
  }
  throw new Refused(404, 'not found');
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
      if (!data) throw new Refused(400, 'bad request');
      return reply(await route(url.pathname, data, request, env), 200, origin);
    } catch (error) {
      if (error instanceof Refused) return reply({ error: error.message }, error.status, origin);
      console.error(error);
      return reply({ error: 'server error' }, 500, origin);
    }
  },
};
