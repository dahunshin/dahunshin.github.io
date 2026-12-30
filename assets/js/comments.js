/* 댓글. 글 아래의 댓글 칩을 누르면 댓글창이 펼쳐지고, 다시 누르면 접힌다.
   댓글창의 첫 줄은 댓글 수, 그 아래에 댓글이 나오고, 답글은 그 댓글 아래에 들여 써서 보여 준다.
   댓글은 처음 펼칠 때 서버에서 받아 온다. 받은 글은 글자로만 보여 준다(HTML로 해석하지 않는다).
   댓글을 쓸 때 비밀번호를 정하고, 쓴 사람은 그 비밀번호로 자기 댓글을 고치거나 지울 수 있다.
   관리 쪽(/admin/)에서 암호를 넣어 둔 브라우저에서는 쓴 댓글에 "글쓴이" 표시가 붙는다. */
(function () {
  var script = document.currentScript;
  var api = script && script.getAttribute('data-api');
  var article = document.querySelector('article[data-path]');
  var toggle = document.querySelector('.comment-toggle');
  var panel = document.getElementById('comments');
  if (!api || !window.fetch || !article || !toggle || !panel) return;

  var path = article.getAttribute('data-path');
  var list = panel.querySelector('.comment-list');
  var status = panel.querySelector('.comment-status');
  var form = panel.querySelector('.comment-form');

  var store = null;
  try {
    localStorage.setItem('comments:test', '1');
    localStorage.removeItem('comments:test');
    store = localStorage;
  } catch (e) {}
  var adminKey = store ? store.getItem('admin:key') : null;

  var REASONS = {
    'empty': '이름과 내용을 모두 적어 주세요.',
    'too long': '이름은 20자, 내용은 1,000자까지 쓸 수 있습니다.',
    'bad password': '비밀번호는 4자 이상 64자 이하로 정해 주세요.',
    'reserved name': '쓸 수 없는 이름입니다. 다른 이름을 적어 주세요.',
    'too many': '지금은 댓글이 몰려 잠시 받지 않습니다. 조금 뒤에 다시 시도해 주세요.',
    'full': '이 글에는 댓글을 더 달 수 없습니다.',
    'no parent': '답글을 달려던 댓글이 지워졌습니다. 쪽을 새로 고쳐 주세요.',
    'no comment': '이미 지워진 댓글입니다. 쪽을 새로 고쳐 주세요.',
    'wrong password': '비밀번호가 맞지 않습니다.',
    'locked': '비밀번호를 여러 번 틀려 이 댓글이 잠겼습니다. 한 시간 뒤에 다시 시도해 주세요.',
    'not ready': '지금은 댓글을 받을 수 없습니다.',
    'wrong key': '관리용 암호가 맞지 않습니다. 관리 쪽에서 암호를 다시 넣어 주세요.'
  };
  /* 입력란마다 보낼 곳, 단추의 글자, 입력란 아래에 적어 둘 안내 */
  var KINDS = {
    write: { url: '/comment', button: '등록', hint: '비밀번호는 이 댓글을 고치거나 지울 때 씁니다.' },
    edit: { url: '/comment/edit', button: '고치기', hint: '댓글을 쓸 때 정한 비밀번호를 넣어 주세요.' },
    remove: { url: '/comment/delete', button: '지우기', hint: '댓글을 쓸 때 정한 비밀번호를 넣으면 지워집니다. 되돌릴 수 없습니다.' }
  };

  /* 본문 형식을 따로 적지 않고 보내면 브라우저가 사전 확인 요청 없이 한 번에 보낸다. */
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
  function button(className, text) {
    var node = element('button', className, text);
    node.type = 'button';
    return node;
  }
  /* 쓴 날짜. 한국 시간 기준으로 글머리의 날짜와 같은 모양(2026.12.30)으로 적는다. */
  function date(seconds) {
    return new Date(seconds * 1000 + 9 * 3600 * 1000).toISOString().slice(0, 10).replace(/-/g, '.');
  }

  /* 화면의 댓글 수에 맞춰 칩과 첫 줄의 숫자, "아직 댓글이 없습니다"를 고친다. 지워진 자리는 세지 않는다. */
  function shown() {
    var count = list.querySelectorAll('.comment:not(.is-deleted)').length;
    var counters = document.querySelectorAll('.comment-count');
    for (var i = 0; i < counters.length; i++) counters[i].textContent = count.toLocaleString('ko-KR');
    list.hidden = list.children.length === 0;
    status.textContent = count === 0 ? '아직 댓글이 없습니다.' : '';
    status.hidden = count !== 0;
  }

  /* ---------- 입력란 ---------- */

  /* 입력란 하나를 서버에 잇는다.
     kind: write(새 댓글·답글), edit(고치기), remove(지우기).
     target: 답글이면 윗댓글의 id, 고치기·지우기면 그 댓글의 id. done은 서버의 답을 받는다. */
  function wire(box, kind, target, done) {
    var name = box.elements.name;
    var password = box.elements.password;
    var body = box.elements.body;
    var note = box.querySelector('.comment-note');
    var submit = box.querySelector('button[type="submit"]');
    var sending = false;

    function hint() { note.textContent = KINDS[kind].hint + (kind === 'write' && adminKey ? ' 글쓴이 표시가 붙습니다.' : ''); }
    function missing(field, message) { note.textContent = message; field.focus(); }

    box.addEventListener('submit', function (event) {
      event.preventDefault();
      if (sending) return;
      var message = { password: password.value };
      if (name) {
        message.name = name.value.trim();
        if (!message.name) return missing(name, '이름을 적어 주세요.');
      }
      if (Array.from(message.password).length < 4) {
        return missing(password, kind === 'write' ? '비밀번호를 4자 이상 적어 주세요.' : '댓글을 쓸 때 정한 비밀번호를 넣어 주세요.');
      }
      if (body) {
        message.body = body.value.trim();
        if (!message.body) return missing(body, '내용을 적어 주세요.');
      }
      if (kind === 'write') {
        message.path = path;
        if (target) message.parent = target;
        if (adminKey) message.key = adminKey;
      } else {
        message.id = target;
      }

      sending = true;
      submit.disabled = true;
      note.textContent = '';
      send(KINDS[kind].url, message).then(function (data) {
        if (name) {
          if (store) store.setItem('comments:name', message.name); // 다음에 쓸 때 이름을 다시 적지 않게
          if (!form.elements.name.value) form.elements.name.value = message.name;
        }
        password.value = '';
        if (body) body.value = '';
        hint();
        done(data);
      }).catch(function (error) {
        note.textContent = REASONS[error.reason] || '보내지 못했습니다. 잠시 뒤에 다시 시도해 주세요.';
      }).then(function () {
        sending = false;
        submit.disabled = false;
      });
    });

    submit.textContent = KINDS[kind].button;
    var saved = name && store && store.getItem('comments:name');
    if (saved) name.value = saved;
    hint();
  }

  /* 댓글 아래에 여는 입력란(답글달기·고치기·지우기)은 한 번에 하나만 연다. 같은 단추를 다시 누르면 닫힌다. */
  var opened = null;
  function closeBox() {
    if (opened) opened.box.remove();
    opened = null;
  }
  /* 맨 아래의 입력란을 본떠 새 입력란을 만든다. fields에 없는 칸은 뺀다.
     이미 열려 있던 것을 다시 누른 것이면 닫기만 하고 null을 돌려준다. */
  function openBox(key, fields) {
    var same = opened && opened.key === key;
    closeBox();
    if (same) return null;

    var box = form.cloneNode(true);
    box.classList.add('comment-inline-form');
    ['name', 'password', 'body'].forEach(function (field) {
      if (fields.indexOf(field) < 0) box.elements[field].remove();
      else if (field !== 'name') box.elements[field].value = '';
    });
    var who = box.querySelector('.comment-form-who');
    if (!who.children.length) who.remove();
    var submit = box.querySelector('button[type="submit"]');
    submit.disabled = false; // 본뜬 입력란이 보내는 중이었더라도 새 입력란은 바로 쓸 수 있게
    var cancel = button('comment-cancel', '취소');
    cancel.addEventListener('click', closeBox);
    submit.parentNode.insertBefore(cancel, submit);
    opened = { box: box, key: key };
    return box;
  }

  /* ---------- 댓글 한 개 ---------- */

  /* thread: 댓글과 그 답글을 묶은 줄, top: 그 묶음의 윗댓글 */
  function card(comment, thread, top) {
    if (comment.deleted) {   // 쓴 사람이 지웠지만 답글이 달려 있어 자리만 남은 댓글
      var gone = element('div', 'comment is-deleted');
      gone.appendChild(element('p', 'comment-body', '지워진 댓글입니다.'));
      return gone;
    }

    var box = element('div', 'comment');
    var head = element('div', 'comment-head');
    head.appendChild(element('span', 'comment-name', comment.name));
    if (comment.owner) head.appendChild(element('span', 'comment-owner', '글쓴이'));
    var time = element('time', 'comment-time', date(comment.at) + (comment.moderated ? ' · 관리자가 수정함' : comment.edited ? ' · 수정됨' : ''));
    time.dateTime = new Date(comment.at * 1000).toISOString();
    head.appendChild(time);
    box.appendChild(head);
    box.appendChild(element('p', 'comment-body', comment.body));

    var actions = element('div', 'comment-actions');
    var reply = button('comment-action', '답글달기');
    reply.addEventListener('click', function () {
      var input = openBox('reply:' + comment.id, ['name', 'password', 'body']);
      if (!input) return;
      input.classList.add('comment-reply-form');
      input.elements.body.placeholder = '답글을 남겨 주세요.';
      input.elements.body.setAttribute('aria-label', '답글');
      /* 답글에 다는 답글은 같은 윗댓글 아래에 이어지므로, 누구에게 하는 말인지 이름을 앞에 적어 둔다. */
      if (comment.id !== top.id) input.elements.body.value = '@' + comment.name + ' ';
      wire(input, 'write', top.id, function (data) {
        var li = document.createElement('li');
        li.appendChild(card(data.comment, thread, top));
        thread.querySelector('.comment-replies').appendChild(li);
        closeBox();
        shown();
      });
      thread.appendChild(input);
      (input.elements.name.value ? input.elements.password : input.elements.name).focus();
    });
    actions.appendChild(reply);

    var edit = button('comment-action', '고치기');
    edit.addEventListener('click', function () {
      var input = openBox('edit:' + comment.id, ['password', 'body']);
      if (!input) return;
      input.elements.body.value = comment.body;
      input.elements.body.placeholder = '';
      input.elements.body.setAttribute('aria-label', '고칠 내용');
      wire(input, 'edit', comment.id, function (data) {
        var isTop = comment.id === top.id;
        box.parentNode.replaceChild(card(data.comment, thread, isTop ? data.comment : top), box);
        closeBox();
      });
      box.insertAdjacentElement('afterend', input);
      input.elements.body.focus();
    });
    actions.appendChild(edit);

    var remove = button('comment-action', '지우기');
    remove.addEventListener('click', function () {
      var input = openBox('remove:' + comment.id, ['password']);
      if (!input) return;
      wire(input, 'remove', comment.id, function () {
        closeBox();
        reload(); // 답글이 달린 댓글은 "지워진 댓글" 자리가 남으므로 목록을 다시 받는다
      });
      box.insertAdjacentElement('afterend', input);
      input.elements.password.focus();
    });
    actions.appendChild(remove);

    box.appendChild(actions);
    return box;
  }

  /* 댓글 하나와 그 답글을 묶은 줄 */
  function threadOf(top) {
    var thread = element('li', 'comment-thread');
    thread.appendChild(card(top, thread, top));
    thread.appendChild(element('ol', 'comment-replies'));
    return thread;
  }

  /* ---------- 목록 ---------- */

  var loaded = false;
  var loading = false;
  function load() {
    if (loaded || loading) return;
    loading = true;
    status.hidden = false;
    status.textContent = '댓글을 불러오는 중입니다.';
    send('/comments', { path: path }).then(function (data) {
      loaded = true;
      closeBox();
      list.textContent = '';
      var threads = {};
      var tops = {};
      data.comments.forEach(function (comment) {   // 쓴 순서대로 온다
        if (comment.parent === null) {
          tops[comment.id] = comment;
          threads[comment.id] = threadOf(comment);
          list.appendChild(threads[comment.id]);
        } else if (threads[comment.parent]) {
          var thread = threads[comment.parent];
          var li = document.createElement('li');
          li.appendChild(card(comment, thread, tops[comment.parent]));
          thread.querySelector('.comment-replies').appendChild(li);
        }
      });
      shown();
      form.hidden = false;
    }).catch(function () {
      status.hidden = false;
      status.textContent = '댓글을 불러오지 못했습니다. 잠시 뒤에 다시 열어 주세요.';
    }).then(function () { loading = false; });
  }
  function reload() {
    loaded = false;
    load();
  }

  function open(show) {
    panel.hidden = !show;
    toggle.setAttribute('aria-expanded', show ? 'true' : 'false');
    toggle.title = show ? '댓글 닫기' : '댓글 보기';
    if (show) load();
  }
  toggle.addEventListener('click', function () { open(panel.hidden); });

  wire(form, 'write', null, function (data) {
    list.appendChild(threadOf(data.comment));
    shown();
  });

  /* 주소가 #comments로 끝나면(관리 쪽의 링크) 댓글창을 연 채로 보여 준다. */
  if (location.hash === '#comments') {
    open(true);
    panel.scrollIntoView();
  } else {
    open(false);
  }
})();
