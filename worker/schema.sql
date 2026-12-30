-- 글마다의 조회수와 공감 수
CREATE TABLE IF NOT EXISTS posts (
  path   TEXT PRIMARY KEY,
  views  INTEGER NOT NULL DEFAULT 0,
  hearts INTEGER NOT NULL DEFAULT 0
);

-- 날짜별 방문 수. day가 'total'인 행은 전체 합계다.
CREATE TABLE IF NOT EXISTS visits (
  day   TEXT PRIMARY KEY,
  count INTEGER NOT NULL DEFAULT 0
);

-- 댓글. 이름·내용·쓴 시각과, 비밀번호를 한쪽으로만 바꾼 값을 저장한다. 비밀번호 자체는 저장하지 않는다.
CREATE TABLE IF NOT EXISTS comments (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  path         TEXT    NOT NULL,
  parent_id    INTEGER,                     -- 답글이면 윗댓글의 id, 댓글이면 비어 있다
  name         TEXT    NOT NULL,
  body         TEXT    NOT NULL,
  owner        INTEGER NOT NULL DEFAULT 0,  -- 1이면 블로그 주인이 쓴 댓글
  secret       TEXT,                        -- 댓글 비밀번호를 소금·서버의 비밀 값과 섞어 한쪽으로만 바꾼 값
  fails        INTEGER NOT NULL DEFAULT 0,  -- 비밀번호를 잇달아 틀린 횟수
  locked_until INTEGER NOT NULL DEFAULT 0,  -- 이 시각까지는 비밀번호를 받지 않는다
  deleted      INTEGER NOT NULL DEFAULT 0,  -- 1이면 쓴 사람이 지웠지만 답글이 달려 있어 자리만 남긴 댓글
  created_at   INTEGER NOT NULL,            -- 쓴 시각 (1970년 1월 1일부터의 초)
  edited_at    INTEGER,                     -- 고친 시각. 고친 적이 없으면 비어 있다
  edited_by_admin INTEGER NOT NULL DEFAULT 0 -- 1이면 마지막으로 고친 사람이 관리자
);
CREATE INDEX IF NOT EXISTS comments_by_path ON comments (path, id);
CREATE INDEX IF NOT EXISTS comments_by_time ON comments (created_at);
