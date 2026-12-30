/* 관리 쪽(/admin/). 관리용 암호를 넣으면 댓글이 달린 글의 목록이 나온다.
   글을 고르면 오른쪽에 상자가 열려(뒤는 어둡게 가린다) 그 글의 댓글 수와 댓글이 보이고,
   댓글의 내용을 고치거나 고른 댓글을 지울 수 있다.
   암호는 이 브라우저에만 기억해 두고(admin:key), 서버에는 요청할 때마다 함께 보내 확인받는다.
   암호를 기억해 둔 브라우저에서는 쓴 댓글에 "글쓴이" 표시가 붙는다. */
(function () {
  var script = document.currentScript;
  var api = script && script.getAttribute('data-api');
  var root = document.querySelector('.admin');
  if (!api || !window.fetch || !root) return;

  var login = root.querySelector('.admin-login');
  var note = root.querySelector('.admin-note');
  var main = root.querySelector('.admin-main');
  var summary = root.querySelector('.admin-summary');
  var posts = root.querySelector('.admin-posts');

  var dim = root.querySelector('.admin-dim');
  var side = root.querySelector('.admin-side');
  var total = side.querySelector('.comment-count');
  var sideTitle = side.querySelector('.admin-side-title');
  var sideLink = side.querySelector('.admin-side-link');
  var status = side.querySelector('.comment-status');
  var list = side.querySelector('.comment-list');
  var all = side.querySelector('.admin-all input');
  var remove = side.querySelector('.admin-delete');

  var store = null;
  try {
    localStorage.setItem('comments:test', '1');
    localStorage.removeItem('comments:test');
    store = localStorage;
  } catch (e) {}
  var key = store ? store.getItem('admin:key') : null;

  function send(url, body) {
    return fetch(api + url, { method: 'POST', body: JSON.stringify(body) }).then(function (response) {
      return response.json().catch(function () { return {}; }).then(function (data) {
        if (!response.ok) {
          var error = new Error(data.error || response.status);
          error.reason = data.error;
          throw error;
        }
        return data;
      });
    });
  }

  function element(tag, className, text) {
    var node = document.createElement(tag);
    node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }
  /* 쓴 시각. 한국 시간 기준으로 2026.12.30 14:05처럼 적는다. */
  function time(seconds) {
    var text = new Date(seconds * 1000 + 9 * 3600 * 1000).toISOString();
    return text.slice(0, 10).replace(/-/g, '.') + ' ' + text.slice(11, 16);
  }

  /* ---------- 글 목록 ---------- */

  /* 글 주소 → 목록의 줄. 블로그의 글은 쪽에 미리 들어 있고(숨김), 블로그에 없는 주소는 필요할 때 만든다. */
  var rows = {};
  var counts = {}; // 글 주소 → 댓글 수
  Array.prototype.forEach.call(posts.children, function (li) { rows[li.getAttribute('data-path')] = li; });

  function rowOf(path) {
    if (rows[path]) return rows[path];
    var li = document.createElement('li');
    li.setAttribute('data-path', path);
    var button = element('button', 'admin-post');
    button.type = 'button';
    button.appendChild(element('span', 'admin-post-title', path + ' (블로그에 없는 글)'));
    button.appendChild(element('span', 'admin-post-meta'));
    li.appendChild(button);
    rows[path] = li;
    return li;
  }

  var current = null; // 오른쪽 상자에 열려 있는 글의 주소

  function showPosts(found) {
    Object.keys(rows).forEach(function (path) { rows[path].hidden = true; });
    counts = {};
    found.forEach(function (post) {   // 최근에 댓글이 달린 글부터 온다
      var li = rowOf(post.path);
      counts[post.path] = post.count;
      li.querySelector('.admin-post-meta').textContent = '댓글 ' + post.count + ' · 최근 ' + time(post.latest);
      li.hidden = false;
      posts.appendChild(li);
    });
    summary.textContent = found.length ? '댓글이 달린 글 ' + found.length + '편' : '댓글이 달린 글이 없습니다.';
    if (current && rows[current].hidden) closeSide();
  }

  function refresh() {
    return send('/admin/posts', { key: key }).then(function (data) { showPosts(data.posts); });
  }

  posts.addEventListener('click', function (event) {
    var button = event.target.closest('.admin-post');
    if (!button) return;
    var path = button.parentNode.getAttribute('data-path');
    if (path === current) closeSide(); else openSide(path);
  });

  /* ---------- 오른쪽 상자: 고른 글의 댓글 ---------- */

  function closeSide() {
    var row = current && rows[current];
    if (row) row.classList.remove('is-open');
    current = null;
    side.hidden = true;
    dim.hidden = true;
    if (row && !row.hidden) row.querySelector('.admin-post').focus(); // 고르던 자리로 돌아간다
  }

  function openSide(path) {
    if (current && rows[current]) rows[current].classList.remove('is-open');
    current = path;
    rows[path].classList.add('is-open');
    sideTitle.textContent = rows[path].querySelector('.admin-post-title').textContent;
    sideLink.href = path + '#comments'; // 그 글의 댓글창을 연 채로 간다
    total.textContent = counts[path] || 0;
    dim.hidden = false;
    side.hidden = false;
    side.focus();
    load();
  }

  /* 댓글 하나. 줄 어디를 눌러도 지울 것으로 고를 수 있고, 오른쪽의 "고치기"로 내용을 고친다. */
  function card(comment) {
    var item = element('div', 'admin-item');
    var label = element('label', 'comment admin-pick' + (comment.deleted ? ' is-deleted' : ''));
    var box = document.createElement('input');
    box.type = 'checkbox';
    box.value = comment.id;
    label.appendChild(box);
    var text = element('span', 'admin-pick-text');
    if (comment.deleted) {   // 쓴 사람이 지웠지만 답글이 달려 있어 자리만 남은 댓글
      text.appendChild(element('span', 'comment-body', '지워진 댓글입니다. (쓴 사람이 지웠고, 답글이 있어 자리만 남아 있습니다)'));
    } else {
      var head = element('span', 'comment-head');
      head.appendChild(element('span', 'comment-name', comment.name));
      if (comment.owner) head.appendChild(element('span', 'comment-owner', '글쓴이'));
      var edited = comment.moderated ? ' · 관리자가 수정함' : comment.edited ? ' · 수정됨' : '';
      head.appendChild(element('span', 'comment-time', time(comment.at) + edited));
      text.appendChild(head);
      text.appendChild(element('span', 'comment-body', comment.body));
    }
    label.appendChild(text);
    item.appendChild(label);

    if (!comment.deleted) {
      var edit = element('button', 'comment-action', '고치기');
      edit.type = 'button';
      edit.addEventListener('click', function () { openEditor(item, comment); });
      item.appendChild(edit);
    }
    return item;
  }

  /* 고치기 입력란은 한 번에 하나만 연다. 같은 "고치기"를 다시 누르면 닫힌다. */
  var editor = null;
  function closeEditor() {
    if (editor) editor.remove();
    editor = null;
  }
  function openEditor(item, comment) {
    var same = editor && editor.previousElementSibling === item;
    closeEditor();
    if (same) return;

    var box = element('form', 'comment-form comment-inline-form admin-editor');
    box.noValidate = true;
    var body = document.createElement('textarea');
    body.name = 'body';
    body.rows = 4;
    body.maxLength = 1000;
    body.value = comment.body;
    body.setAttribute('aria-label', '고칠 내용');
    box.appendChild(body);
    var foot = element('div', 'comment-form-foot');
    var hint = comment.owner ? '' : '블로그에는 "관리자가 수정함"으로 표시됩니다.';
    var message = element('p', 'comment-note', hint);
    message.setAttribute('role', 'alert');
    foot.appendChild(message);
    var cancel = element('button', 'comment-cancel', '취소');
    cancel.type = 'button';
    cancel.addEventListener('click', closeEditor);
    foot.appendChild(cancel);
    var save = element('button', '', '저장');
    save.type = 'submit';
    foot.appendChild(save);
    box.appendChild(foot);

    box.addEventListener('submit', function (event) {
      event.preventDefault();
      var text = body.value.trim();
      if (!text) { message.textContent = '내용을 적어 주세요.'; body.focus(); return; }
      save.disabled = true;
      send('/admin/edit', { key: key, id: comment.id, body: text }).then(function (data) {
        var fresh = card(data.comment);   // 고른 상태는 그대로 옮긴다
        var before = item.querySelector('input');
        var after = fresh.querySelector('input');
        after.checked = before.checked;
        after.disabled = before.disabled;
        item.parentNode.replaceChild(fresh, item);
        closeEditor();
        picked();
      }).catch(function (error) {
        save.disabled = false;
        if (error.reason === 'wrong key') forget('관리용 암호가 맞지 않습니다. 다시 넣어 주세요.');
        else if (error.reason === 'too long') message.textContent = '내용은 1,000자까지 쓸 수 있습니다.';
        else if (error.reason === 'no comment') message.textContent = '이미 지워진 댓글입니다. 상자를 닫았다가 다시 열어 주세요.';
        else message.textContent = '저장하지 못했습니다. 잠시 뒤에 다시 시도해 주세요.';
      });
    });

    item.insertAdjacentElement('afterend', box);
    editor = box;
    body.focus();
  }

  function load() {
    var path = current;
    closeEditor();
    list.textContent = '';
    status.hidden = false;
    status.textContent = '댓글을 불러오는 중입니다.';
    picked();
    send('/comments', { path: path }).then(function (data) {
      if (current !== path) return; // 그사이 다른 글을 골랐다
      var threads = {};
      data.comments.forEach(function (comment) {   // 쓴 순서대로 온다. 답글은 윗댓글 아래에 들여 쓴다.
        if (comment.parent === null) {
          var thread = element('li', 'comment-thread');
          thread.appendChild(card(comment));
          thread.appendChild(element('ol', 'comment-replies'));
          threads[comment.id] = thread;
          list.appendChild(thread);
        } else if (threads[comment.parent]) {
          var li = document.createElement('li');
          li.appendChild(card(comment));
          threads[comment.parent].querySelector('.comment-replies').appendChild(li);
        }
      });
      total.textContent = data.comments.filter(function (comment) { return !comment.deleted; }).length; // 지워진 자리는 세지 않는다
      status.hidden = data.comments.length > 0;
      status.textContent = data.comments.length ? '' : '이 글에는 댓글이 없습니다.';
      picked();
    }).catch(function () {
      if (current === path) status.textContent = '댓글을 불러오지 못했습니다. 잠시 뒤에 다시 시도해 주세요.';
    });
  }

  /* 고른 상태에 맞춰 화면을 고친다. 댓글을 고르면 달린 답글도 함께 지워지므로 답글도 고른 것으로 보여 준다. */
  function picked() {
    var threads = list.querySelectorAll('.comment-thread');
    var tops = 0;
    var topsPicked = 0;
    Array.prototype.forEach.call(threads, function (thread) {
      var top = thread.querySelector('.admin-pick input'); // 묶음의 첫 줄이 윗댓글이다
      tops += 1;
      if (top.checked) topsPicked += 1;
      Array.prototype.forEach.call(thread.querySelectorAll('.comment-replies input'), function (reply) {
        if (top.checked) reply.checked = true;
        else if (reply.disabled) reply.checked = false; // 윗댓글을 고르며 함께 골라졌던 답글은 되돌린다
        reply.disabled = top.checked;
      });
    });
    var count = 0;
    Array.prototype.forEach.call(list.querySelectorAll('.admin-pick'), function (label) {
      var on = label.querySelector('input').checked;
      label.classList.toggle('is-picked', on);
      if (on) count += 1;
    });
    all.disabled = tops === 0;
    all.checked = tops > 0 && topsPicked === tops;
    all.indeterminate = count > 0 && !all.checked;
    remove.disabled = count === 0;
    remove.textContent = count ? '선택한 댓글 ' + count + '개 지우기' : '선택한 댓글 지우기';
  }

  list.addEventListener('change', picked);
  all.addEventListener('change', function () {
    Array.prototype.forEach.call(list.querySelectorAll('.admin-pick input'), function (box) {
      box.disabled = false;
      box.checked = all.checked;
    });
    picked();
  });

  remove.addEventListener('click', function () {
    var ids = Array.prototype.map.call(list.querySelectorAll('.admin-pick input:checked'), function (box) { return Number(box.value); });
    if (!ids.length) return;
    if (!window.confirm('선택한 댓글 ' + ids.length + '개를 지울까요? 지운 글은 되돌릴 수 없습니다.')) return;
    remove.disabled = true;
    send('/admin/delete', { key: key, ids: ids }).then(function () {
      return refresh();           // 글 목록의 댓글 수를 고치고, 댓글이 다 지워진 글은 목록에서 뺀다
    }).then(function () {
      if (current) load();
    }).catch(function (error) {
      if (error.reason === 'wrong key') forget('관리용 암호가 맞지 않습니다. 다시 넣어 주세요.');
      else { window.alert('지우지 못했습니다. 잠시 뒤에 다시 시도해 주세요.'); picked(); }
    });
  });

  side.querySelector('.admin-close').addEventListener('click', closeSide);
  dim.addEventListener('click', closeSide);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && current) closeSide();
  });

  /* ---------- 암호 ---------- */

  function ask(message) {
    closeSide();
    main.hidden = true;
    login.hidden = false;
    note.textContent = message || '';
  }
  function forget(message) {
    key = null;
    if (store) store.removeItem('admin:key');
    ask(message);
  }

  function open() {
    return refresh().then(function () {
      if (store) store.setItem('admin:key', key);
      login.hidden = true;
      login.elements.key.value = '';
      main.hidden = false;
    }).catch(function (error) {
      if (error.reason === 'wrong key') forget('암호가 맞지 않거나, 서버에 관리용 암호가 등록되어 있지 않습니다.');
      else ask('댓글 서버가 답하지 않습니다. 잠시 뒤에 다시 시도해 주세요.');
    });
  }

  login.addEventListener('submit', function (event) {
    event.preventDefault();
    var value = login.elements.key.value;
    if (!value) { note.textContent = '암호를 넣어 주세요.'; return; }
    key = value;
    note.textContent = '';
    open();
  });
  root.querySelector('.admin-logout').addEventListener('click', function () { forget(''); });

  if (key) open(); else ask('');
})();
