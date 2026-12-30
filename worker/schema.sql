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
