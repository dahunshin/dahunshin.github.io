/* 공감 하트와 방문자 수, 그리고 댓글 칩의 숫자.
   서버 주소가 없거나 서버가 답하지 않으면 아무것도 보이지 않고, 글은 그대로 읽힌다.
   댓글창을 여닫고 댓글을 쓰는 일은 comments.js가 맡는다. */
(function () {
  var script = document.currentScript;
  var api = script && script.getAttribute('data-api');
  if (!api || !window.fetch) return;

  var article = document.querySelector('article[data-path]');
  var path = article ? article.getAttribute('data-path') : null;
  var day = new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10); // 한국 시간 기준 날짜

  /* 같은 브라우저에서 하루에 한 번만 세도록 "오늘 이미 셌음"을 이 브라우저에 적어 둔다.
     적어 둘 수 없는 브라우저에서는 세지 않고 숫자만 보여 준다. */
  var store = null;
  try {
    localStorage.setItem('stats:test', '1');
    localStorage.removeItem('stats:test');
    store = localStorage;
  } catch (e) {}
  function counted(key) { return !store || store.getItem(key) === day; }

  var automated = navigator.webdriver === true;
  var countVisit = !automated && !counted('stats:visit');
  var countView = !automated && !!path && !counted('stats:view:' + path);

  /* 본문 형식을 따로 적지 않고 보내면 브라우저가 사전 확인 요청 없이 한 번에 보낸다. */
  function send(url, body) {
    return fetch(api + url, { method: 'POST', body: JSON.stringify(body) }).then(function (response) {
      if (!response.ok) throw new Error(response.status);
      return response.json();
    });
  }
  function number(n) { return Number(n || 0).toLocaleString('ko-KR'); }

  send('/hit', { path: path, view: countView, visit: countVisit }).then(function (data) {
    if (store) {
      if (countVisit) store.setItem('stats:visit', day);
      if (countView) store.setItem('stats:view:' + path, day);
    }

    var visits = document.querySelector('.visits');
    if (visits) {
      visits.querySelector('[data-today]').textContent = number(data.today);
      visits.querySelector('[data-total]').textContent = number(data.total);
      visits.hidden = false;
    }
    if (!path) return;

    var views = document.querySelector('.post-views');
    if (views) {
      views.querySelector('[data-views]').textContent = number(data.views);
      views.hidden = false;
    }
    var comments = document.querySelectorAll('.comment-count'); // 댓글 칩과 댓글창 첫 줄
    for (var i = 0; i < comments.length; i++) comments[i].textContent = number(data.comments);
    heart(data.hearts);
  }).catch(function () {});

  function heart(count) {
    var box = document.querySelector('.reactions');
    var button = box && box.querySelector('.heart');
    if (!button) return;
    var label = button.querySelector('.heart-count');
    var key = 'stats:heart:' + path;
    var on = !!store && store.getItem(key) === '1';
    var busy = false;

    function paint(shownCount, pressed) {
      button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
      button.title = pressed ? '공감 취소' : '공감하기';
      label.textContent = number(shownCount);
    }

    button.addEventListener('click', function () {
      if (busy) return;
      busy = true;
      var next = !on;
      paint(Math.max(count + (next ? 1 : -1), 0), next); // 화면부터 바꾸고 서버에 알린다
      send('/heart', { path: path, on: next }).then(function (data) {
        on = next;
        count = data.hearts;
        if (store) { if (on) store.setItem(key, '1'); else store.removeItem(key); }
        paint(count, on);
      }).catch(function () {
        paint(count, on); // 실패하면 원래대로
      }).then(function () { busy = false; });
    });

    paint(count, on);
    box.hidden = false;
  }
})();
