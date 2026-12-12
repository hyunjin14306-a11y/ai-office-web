/* AI 비서실 대시보드 — GitHub Pages 정적 웹앱 */
(function () {
  'use strict';

  var DEFAULTS = { GOOGLE_CLIENT_ID: '', RELAY_URL: '', POLL_OFFICE_MS: 25000, POLL_ROOM_MS: 28000 };
  var CFG = Object.assign({}, DEFAULTS, window.AI_OFFICE_CONFIG || {});
  var KEY = {
    session: 'aioffice_session',
    tab: 'aioffice_tab',
    turns: 'aioffice_meeting_turns',
    mode: 'aioffice_mode',
    target: 'aioffice_target',
    roomTarget: 'aioffice_room_target'
  };
  var FLOW = ['뮤즈 기획', '피클 검토', '뮤즈 보완', '피클 실행', '뮤즈 정리', '피클 마무리', '뮤즈 점검', '피클 마감'];
  var AGENT = {
    pickle: { name: '피클 AI', emoji: '🥒', cls: 'mint' },
    muse: { name: '메타 뮤즈', emoji: '🎭', cls: 'lavender' }
  };

  var state = {
    session: null,
    tab: 'office',
    target: 'pickle',
    roomTarget: 'muse',
    mode: 'single',
    turns: 4,
    items: [],
    hidden: new Set(),
    lastCleared: [],
    sending: false,
    timers: { officeInterval: null, roomInterval: null, officeOnce: null, roomOnce: null },
    lastRoomCount: 0
  };

  function $(id) { return document.getElementById(id); }
  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function baseUrl() { return (CFG.RELAY_URL || '').replace(/\/+$/, ''); }

  function ApiError(message, status) {
    this.message = message;
    this.status = status || 0;
  }
  ApiError.prototype = Object.create(Error.prototype);

  // ---------------------------------------------------------------- 세션/API
  function readSession() {
    try {
      var raw = sessionStorage.getItem(KEY.session);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      return parsed && (parsed.token || parsed.access_token) ? parsed : null;
    } catch (err) {
      return null;
    }
  }

  function saveSession(data) {
    var session = { token: data.token || data.access_token, email: data.email || '', expires_at: data.expires_at || 0 };
    state.session = session;
    try { sessionStorage.setItem(KEY.session, JSON.stringify(session)); } catch (err) { /* 무시 */ }
    return session;
  }

  function clearSession() {
    state.session = null;
    try {
      sessionStorage.removeItem(KEY.session);
      sessionStorage.removeItem(KEY.tab);
    } catch (err) { /* 무시 */ }
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (err) { /* 무시 */ }
    }
  }

  function setConn(status) {
    var node = $('conn');
    if (!node) return;
    node.classList.remove('online', 'offline');
    if (status === 'online') { node.classList.add('online'); node.querySelector('span').textContent = '연결됨'; }
    else if (status === 'offline') { node.classList.add('offline'); node.querySelector('span').textContent = '연결 끊김'; }
    else { node.querySelector('span').textContent = '연결 중'; }
  }

  function toast(message) {
    var node = $('toast');
    node.textContent = message;
    node.classList.remove('hidden');
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () { node.classList.add('hidden'); }, 3200);
  }

  async function api(path, options) {
    var opts = options || {};
    var headers = { Accept: 'application/json' };
    if (opts.body !== undefined && opts.body !== null) headers['Content-Type'] = 'application/json';
    if (opts.auth !== false && state.session && state.session.token) {
      headers.Authorization = 'Bearer ' + state.session.token;
    }
    var response;
    try {
      response = await fetch(baseUrl() + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body !== undefined && opts.body !== null ? JSON.stringify(opts.body) : undefined,
        cache: 'no-store'
      });
    } catch (err) {
      setConn('offline');
      throw new ApiError('릴레이에 연결하지 못했어요. 잠시 후 다시 시도해 주세요.', 0);
    }

    var data = null;
    try { data = await response.json(); } catch (err) { data = null; }

    if (response.status === 401 && opts.handle401 !== false) {
      logout('세션이 만료됐어요. 다시 로그인해 주세요.');
      throw new ApiError('로그인이 만료됐어요.', 401);
    }
    if (!response.ok) {
      var message = (data && (data.message || data.code)) || '요청을 처리하지 못했어요. (' + response.status + ')';
      if (response.status === 429) message = '요청이 너무 많아요. ' + (response.headers.get('Retry-After') || '잠시') + '초 뒤에 다시 시도해 주세요.';
      throw new ApiError(message, response.status);
    }
    setConn('online');
    return data || {};
  }

  // ---------------------------------------------------------------- 로그인
  function showLoginError(message) {
    $('login-error').textContent = message || '';
  }

  function showConfigNote(message) {
    var node = $('login-config');
    node.textContent = message;
    node.classList.remove('hidden');
  }

  function showFallback() {
    $('fallback-login').classList.remove('hidden');
  }

  function initLogin() {
    var clientId = (CFG.GOOGLE_CLIENT_ID || '').trim();
    var relay = (CFG.RELAY_URL || '').trim();

    if (!relay) {
      showConfigNote('config.js의 RELAY_URL에 Render 릴레이 주소를 넣어 주세요.');
    }
    if (!clientId) {
      showConfigNote('config.js의 GOOGLE_CLIENT_ID에 Google OAuth 클라이언트 ID를 넣어 주세요.');
      showFallback();
      return;
    }

    var script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = function () {
      try {
        google.accounts.id.initialize({
          client_id: clientId,
          callback: onCredential,
          ux_mode: 'popup',
          auto_select: false,
          cancel_on_tap_outside: true
        });
        google.accounts.id.renderButton($('google-btn'), {
          type: 'standard',
          theme: 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          logo_alignment: 'left',
          locale: 'ko',
          width: 300
        });
      } catch (err) {
        showFallback();
      }
    };
    script.onerror = showFallback;
    document.head.appendChild(script);
    setTimeout(function () {
      if (!(window.google && google.accounts && google.accounts.id)) showFallback();
    }, 4500);
  }

  async function onCredential(response) {
    if (!response || !response.credential) return;
    showLoginError('');
    try {
      var data = await api('/api/auth/google', {
        method: 'POST',
        body: { credential: response.credential },
        auth: false,
        handle401: false
      });
      saveSession(data);
      enterApp();
    } catch (err) {
      showLoginError(err.message || '로그인하지 못했어요.');
    }
  }

  function logout(message) {
    stopPolling();
    clearSession();
    state.items = [];
    state.hidden = new Set();
    state.lastCleared = [];
    $('app-view').classList.add('hidden');
    $('login-view').classList.remove('hidden');
    $('office-log').innerHTML = '';
    $('feed-log').innerHTML = '';
    if (message) showLoginError(message);
  }

  function enterApp() {
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    $('user-email').textContent = state.session ? state.session.email || '' : '';
    state.tab = sessionStorage.getItem(KEY.tab) === 'room' ? 'room' : 'office';
    switchTab(state.tab, true);
    setConn('online');
    refreshFeed();
    startPolling();
  }

  // ---------------------------------------------------------------- 탭
  function switchTab(tab, silent) {
    state.tab = tab === 'room' ? 'room' : 'office';
    try { sessionStorage.setItem(KEY.tab, state.tab); } catch (err) { /* 무시 */ }
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      var active = tabs[i].getAttribute('data-tab') === state.tab;
      tabs[i].classList.toggle('active', active);
      tabs[i].setAttribute('aria-selected', active ? 'true' : 'false');
    }
    $('tab-office').classList.toggle('hidden', state.tab !== 'office');
    $('tab-room').classList.toggle('hidden', state.tab !== 'room');
    if (state.tab === 'room') scrollRoomToBottom();
    if (!silent && state.tab === 'office') pollOffice();
  }

  // ---------------------------------------------------------------- 아이템
  function byTime(a, b) {
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  }

  function mergeItems(incoming) {
    var map = new Map();
    state.items.forEach(function (item) { map.set(item.id, item); });
    (incoming || []).forEach(function (item) { if (item && item.id) map.set(item.id, item); });
    state.items = Array.from(map.values()).sort(byTime);
  }

  function meetingOf(item) {
    return item.meeting_id && item.max_turns && item.max_turns >= 2;
  }

  function agentOf(source) {
    return source === 'pickle' ? AGENT.pickle : AGENT.muse;
  }

  function topicText(item) {
    var raw = String(item.message || '');
    var match = raw.match(/^\[자동 회의 \d+\/\d+\]\s*주제:\s*([\s\S]*)$/);
    if (match) {
      var body = match[1].trim();
      var cut = body.split(/\n{2,}/)[0];
      return cut.trim();
    }
    return raw.trim();
  }

  function labelFor(item) {
    if (!meetingOf(item)) return '';
    return '회의 ' + item.turn_index + '/' + item.max_turns;
  }

  function formatTime(iso) {
    if (!iso) return '';
    var date = new Date(iso);
    if (isNaN(date.getTime())) return '';
    return date.toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit' });
  }

  function visibleItems(predicate) {
    return state.items.filter(function (item) {
      return predicate(item) && !state.hidden.has(item.id);
    });
  }

  // ---------------------------------------------------------------- 말풍선
  function userBubble(item, options) {
    var opts = options || {};
    var row = make('div', 'msg mine');
    var avatar = make('span', 'avatar me', '나');
    var body = make('div', 'msg-body');
    var name = make('span', 'msg-name');
    name.appendChild(make('strong', null, '나'));
    var text = opts.topicOnly ? topicText(item) : (item.message || '');
    var bubble = make('div', 'bubble me', text);
    var meta = make('div', 'msg-meta');
    if (opts.turn) meta.appendChild(make('span', 'chip turn', opts.turn));
    meta.appendChild(make('span', null, formatTime(item.created_at)));
    body.appendChild(name);
    body.appendChild(bubble);
    body.appendChild(meta);
    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  function agentBubble(item) {
    var agent = agentOf(item.source);
    var row = make('div', 'msg');
    var avatar = make('span', 'avatar ' + agent.cls, agent.emoji);
    var body = make('div', 'msg-body');
    var name = make('span', 'msg-name');
    name.appendChild(make('strong', null, agent.name));
    if (meetingOf(item)) name.appendChild(make('span', 'chip turn', labelFor(item)));
    var bubble = make('div', 'bubble ' + agent.cls, item.reply || '');
    var meta = make('div', 'msg-meta');
    meta.appendChild(make('span', null, formatTime(item.replied_at || item.created_at)));
    body.appendChild(name);
    body.appendChild(bubble);
    body.appendChild(meta);
    row.appendChild(avatar);
    row.appendChild(body);
    return row;
  }

  function waitingBubble(item) {
    var agent = agentOf(item.source);
    var row = make('div', 'msg');
    row.appendChild(make('span', 'avatar ' + agent.cls, agent.emoji));
    var body = make('div', 'msg-body');
    var name = make('span', 'msg-name');
    name.appendChild(make('strong', null, agent.name));
    name.appendChild(make('span', 'chip', '작성 중'));
    var bubble = make('div', 'bubble ' + agent.cls + ' typing');
    bubble.appendChild(make('span'));
    bubble.appendChild(make('span'));
    bubble.appendChild(make('span'));
    body.appendChild(name);
    body.appendChild(bubble);
    row.appendChild(body);
    return row;
  }

  function emptyNode(lines) {
    var node = make('p', 'empty');
    node.innerHTML = lines.join('<br />');
    return node;
  }

  // ---------------------------------------------------------------- 탭1 렌더
  function renderOffice() {
    var log = $('office-log');
    var items = visibleItems(function (item) { return !meetingOf(item); });
    log.innerHTML = '';
    if (!items.length) {
      log.appendChild(emptyNode(['아직 주고받은 지시가 없어요.', '위에서 첫 지시를 보내 보세요.']));
      updateStatus('office', false);
      return;
    }
    items.forEach(function (item) {
      log.appendChild(userBubble(item));
      if (item.status === 'done' && item.reply) log.appendChild(agentBubble(item));
      else if (item.status === 'pending') log.appendChild(waitingBubble(item));
    });
    log.scrollTop = log.scrollHeight;
  }

  // ---------------------------------------------------------------- 탭2 렌더
  function renderRoom() {
    var log = $('feed-log');
    var items = visibleItems(function () { return true; });
    var stick = isNearBottom(log);
    var prevTop = log.scrollTop;
    log.innerHTML = '';
    if (!items.length) {
      log.appendChild(emptyNode(['아직 대화가 없어요.', '아래에서 1회 질문을 보내거나 🤝 자동 회의를 켜 보세요.']));
      updateStatus('room', false);
      return;
    }

    var lastMeeting = null;
    items.forEach(function (item) {
      if (!meetingOf(item)) {
        log.appendChild(userBubble(item));
        if (item.status === 'done' && item.reply) log.appendChild(agentBubble(item));
        else if (item.status === 'pending') log.appendChild(waitingBubble(item));
        return;
      }

      if (item.meeting_id !== lastMeeting) {
        lastMeeting = item.meeting_id;
        log.appendChild(make('div', 'meeting-divider', '🤝 자동 회의 · ' + item.max_turns + '턴'));
      }

      if (Number(item.turn_index) <= 1) {
        log.appendChild(userBubble(item, { topicOnly: true, turn: labelFor(item) }));
      } else {
        var badge = make('div', 'relay-badge' + (item.status === 'pending' ? ' pending' : ''));
        badge.textContent = '🤝 회의 ' + item.turn_index + '/' + item.max_turns + ' · ' +
          agentOf(item.source).name + (item.status === 'pending' ? '에게 전달 중' : ' 답변');
        log.appendChild(badge);
      }

      if (item.status === 'done' && item.reply) log.appendChild(agentBubble(item));
      else if (item.status === 'pending') log.appendChild(waitingBubble(item));

      if (Number(item.turn_index) >= Number(item.max_turns) && item.status === 'done') {
        log.appendChild(make('div', 'meeting-end', '✅ 회의 종료 · ' + item.turn_index + '/' + item.max_turns));
      }
    });

    if (stick) scrollRoomToBottom();
    else log.scrollTop = prevTop;
    updateStatus('room', state.items.some(function (item) { return item.status === 'pending'; }));
  }

  function isNearBottom(node) {
    return node.scrollHeight - node.scrollTop - node.clientHeight < 60;
  }
  function scrollRoomToBottom() {
    var log = $('feed-log');
    log.scrollTop = log.scrollHeight;
  }

  function updateStatus(which, waiting) {
    var node = $(which + '-status');
    if (!node) return;
    node.classList.toggle('hidden', !waiting);
    if (waiting) {
      node.querySelector('.status-text').textContent = which === 'office' ? '답변을 기다려요' : '다음 답변을 기다려요';
    }
  }

  function renderAll() {
    renderOffice();
    renderRoom();
  }

  // ---------------------------------------------------------------- 전송
  function officeSource() {
    return state.target === 'muse' ? 'web' : 'pickle';
  }

  async function sendOffice() {
    var input = $('office-input');
    var message = input.value.trim();
    if (!message || state.sending) return;
    state.sending = true;
    $('office-send').disabled = true;
    try {
      var data = await api('/api/muse-chat/send', {
        method: 'POST',
        body: { message: message, source: officeSource(), meeting_turns: 1 }
      });
      mergeItems([data.item]);
      state.hidden.delete(data.item.id);
      input.value = '';
      $('office-count').textContent = 'Enter로 보내기 · Shift+Enter 줄바꿈';
      refreshSendButtons();
      renderAll();
      updateStatus('office', true);
      scheduleOfficePoll(2500);
    } catch (err) {
      toast(err.message || '지시를 보내지 못했어요.');
    } finally {
      state.sending = false;
      refreshSendButtons();
    }
  }

  async function sendRoom() {
    var input = $('room-input');
    var message = input.value.trim();
    if (!message || state.sending) return;
    state.sending = true;
    $('room-send').disabled = true;
    try {
      var payload = { message: message };
      if (state.mode === 'meeting') {
        payload.meeting_turns = Number(state.turns) || 4;
      } else {
        payload.source = state.roomTarget === 'pickle' ? 'pickle' : 'web';
        payload.meeting_turns = 1;
      }
      var data = await api('/api/muse-chat/send', { method: 'POST', body: payload });
      mergeItems([data.item]);
      state.hidden.delete(data.item.id);
      input.value = '';
      refreshSendButtons();
      renderAll();
      scrollRoomToBottom();
      updateStatus('room', true);
      scheduleRoomPoll(3000);
    } catch (err) {
      toast(err.message || '메시지를 보내지 못했어요.');
    } finally {
      state.sending = false;
      refreshSendButtons();
    }
  }

  // ---------------------------------------------------------------- 폴링
  async function refreshFeed() {
    try {
      var data = await api('/api/agent-chat/feed');
      var before = state.items.length;
      mergeItems(data.items || []);
      renderAll();
      if (state.items.length !== before) scrollRoomToBottom();
    } catch (err) {
      if (err.status && err.status !== 401) toast(err.message);
    }
  }

  async function pollOffice() {
    if (state.tab !== 'office' || !state.session) return;
    try {
      var data = await api('/api/muse-chat/replies');
      var items = data.items || [];
      if (items.length) {
        mergeItems(items);
        renderAll();
        var ids = items.map(function (item) { return item.id; });
        try {
          await api('/api/muse-chat/ack', { method: 'POST', body: { ids: ids } });
        } catch (err) { /* ack 실패는 다음 폴링에서 재시도 */ }
      }
      updateStatus('office', state.items.some(function (item) {
        return !meetingOf(item) && item.status === 'pending';
      }));
    } catch (err) {
      if (err.status && err.status !== 401) setConn('offline');
    }
  }

  async function pollRoom() {
    if (!state.session) return;
    try {
      var data = await api('/api/agent-chat/feed');
      var incoming = data.items || [];
      var before = state.items.filter(function (item) { return item.status === 'done'; }).length;
      mergeItems(incoming);
      var after = state.items.filter(function (item) { return item.status === 'done'; }).length;
      renderAll();
      if (after !== before) scrollRoomToBottom();
    } catch (err) {
      if (err.status && err.status !== 401) setConn('offline');
    }
  }

  function scheduleOfficePoll(delay) {
    clearTimeout(state.timers.officeOnce);
    state.timers.officeOnce = setTimeout(function () {
      pollOffice();
    }, Math.max(800, delay));
  }

  function scheduleRoomPoll(delay) {
    clearTimeout(state.timers.roomOnce);
    state.timers.roomOnce = setTimeout(function () {
      pollRoom();
    }, Math.max(800, delay));
  }

  function startPolling() {
    stopPolling();
    state.timers.officeInterval = setInterval(function () {
      if (!document.hidden) pollOffice();
    }, Math.max(500, Number(CFG.POLL_OFFICE_MS) || 25000));
    state.timers.roomInterval = setInterval(function () {
      if (!document.hidden) pollRoom();
    }, Math.max(500, Number(CFG.POLL_ROOM_MS) || 28000));
    document.addEventListener('visibilitychange', onVisibility);
  }

  function stopPolling() {
    clearInterval(state.timers.officeInterval);
    clearInterval(state.timers.roomInterval);
    clearTimeout(state.timers.officeOnce);
    clearTimeout(state.timers.roomOnce);
    state.timers.officeInterval = null;
    state.timers.roomInterval = null;
    state.timers.officeOnce = null;
    state.timers.roomOnce = null;
    document.removeEventListener('visibilitychange', onVisibility);
  }

  function onVisibility() {
    if (!document.hidden && state.session) {
      pollRoom();
      if (state.tab === 'office') pollOffice();
    }
  }

  // ---------------------------------------------------------------- 입력/UI 이벤트
  function flowText(turns) {
    return FLOW.slice(0, turns).join(' → ');
  }

  function applyModeUI() {
    var meeting = state.mode === 'meeting';
    var pills = $('turn-pills');
    pills.classList.toggle('hidden', !meeting);
    $('room-target').classList.toggle('hidden', meeting);
    var buttons = pills.querySelectorAll('.pill');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].classList.toggle('active', Number(buttons[i].getAttribute('data-turns')) === Number(state.turns));
    }
    var segs = document.querySelectorAll('#mode-toggle .seg');
    for (var j = 0; j < segs.length; j++) {
      var active = segs[j].getAttribute('data-mode') === state.mode;
      segs[j].classList.toggle('active', active);
      segs[j].setAttribute('aria-selected', active ? 'true' : 'false');
    }
    $('mode-hint').textContent = meeting
      ? state.turns + '턴: ' + flowText(state.turns) + ' · 마지막 답변이 오면 끝나요. (첫 턴은 메타 뮤즈가 시작해요)'
      : '한 번 묻고 답을 받아요. 회의로 이어가려면 🤝 자동 회의를 켜세요.';
    var agent = AGENT[state.roomTarget] || AGENT.muse;
    $('room-input').placeholder = meeting
      ? state.turns + '턴 회의 주제를 입력하세요… (예: 12월 블로그 글 3개 기획)'
      : agent.name + '에게 물어볼 내용을 입력하세요…';
  }

  function applyTargetUI() {
    var buttons = document.querySelectorAll('.target');
    for (var i = 0; i < buttons.length; i++) {
      var active = buttons[i].getAttribute('data-target') === state.target;
      buttons[i].classList.toggle('active', active);
      buttons[i].setAttribute('aria-checked', active ? 'true' : 'false');
    }
    var agent = state.target === 'muse' ? AGENT.muse : AGENT.pickle;
    $('office-input').placeholder = agent.name + '에게 지시할 내용을 적어 주세요…';
  }

  function refreshSendButtons() {
    $('office-send').disabled = state.sending || !$('office-input').value.trim();
    $('room-send').disabled = state.sending || !$('room-input').value.trim();
  }

  function bindEvents() {
    $('logout').addEventListener('click', function () { logout(''); });

    document.querySelectorAll('.tab').forEach(function (tab) {
      tab.addEventListener('click', function () { switchTab(tab.getAttribute('data-tab')); });
    });

    document.querySelectorAll('.target').forEach(function (button) {
      button.addEventListener('click', function () {
        state.target = button.getAttribute('data-target');
        try { sessionStorage.setItem(KEY.target, state.target); } catch (err) { /* 무시 */ }
        applyTargetUI();
      });
    });

    document.querySelectorAll('#mode-toggle .seg').forEach(function (seg) {
      seg.addEventListener('click', function () {
        state.mode = seg.getAttribute('data-mode');
        try { sessionStorage.setItem(KEY.mode, state.mode); } catch (err) { /* 무시 */ }
        applyModeUI();
      });
    });

    document.querySelectorAll('#turn-pills .pill').forEach(function (pill) {
      pill.addEventListener('click', function () {
        state.turns = Number(pill.getAttribute('data-turns')) || 4;
        try { sessionStorage.setItem(KEY.turns, String(state.turns)); } catch (err) { /* 무시 */ }
        applyModeUI();
      });
    });

    document.querySelectorAll('#room-target .mini').forEach(function (mini) {
      mini.addEventListener('click', function () {
        state.roomTarget = mini.getAttribute('data-target');
        try { sessionStorage.setItem(KEY.roomTarget, state.roomTarget); } catch (err) { /* 무시 */ }
        document.querySelectorAll('#room-target .mini').forEach(function (node) {
          node.classList.toggle('active', node === mini);
        });
        applyModeUI();
      });
    });

    $('office-input').addEventListener('input', function () {
      $('office-count').textContent = $('office-input').value.length
        ? $('office-input').value.length + '자 · Enter로 보내기'
        : 'Enter로 보내기 · Shift+Enter 줄바꿈';
      refreshSendButtons();
    });
    $('office-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendOffice();
      }
    });

    $('room-input').addEventListener('input', refreshSendButtons);
    $('room-input').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRoom();
      }
    });

    $('office-send').addEventListener('click', sendOffice);
    $('room-send').addEventListener('click', sendRoom);

    $('clear-room').addEventListener('click', function () {
      var ids = state.items.map(function (item) { return item.id; });
      if (!ids.length) return;
      state.lastCleared = ids.slice();
      ids.forEach(function (id) { state.hidden.add(id); });
      $('undo-room').classList.remove('hidden');
      renderRoom();
      $('clear-room').blur();
    });
    $('undo-room').addEventListener('click', function () {
      state.lastCleared.forEach(function (id) { state.hidden.delete(id); });
      state.lastCleared = [];
      $('undo-room').classList.add('hidden');
      renderRoom();
    });
  }

  // ---------------------------------------------------------------- 부트
  async function validateSession() {
    try {
      var data = await api('/api/auth/session');
      if (data.email && state.session) {
        state.session.email = data.email;
        $('user-email').textContent = data.email;
        try { sessionStorage.setItem(KEY.session, JSON.stringify(state.session)); } catch (err) { /* 무시 */ }
      }
      return true;
    } catch (err) {
      if (err.status === 401) return false;
      toast(err.message || '연결을 확인하지 못했어요.');
      return true;
    }
  }

  function restorePreference() {
    try {
      var turns = Number(sessionStorage.getItem(KEY.turns));
      if ([4, 6, 8].indexOf(turns) >= 0) state.turns = turns;
      var mode = sessionStorage.getItem(KEY.mode);
      if (mode === 'meeting' || mode === 'single') state.mode = mode;
      var target = sessionStorage.getItem(KEY.target);
      if (target === 'muse' || target === 'pickle') state.target = target;
      var roomTarget = sessionStorage.getItem(KEY.roomTarget);
      if (roomTarget === 'muse' || roomTarget === 'pickle') state.roomTarget = roomTarget;
    } catch (err) { /* 무시 */ }
    document.querySelectorAll('.target').forEach(function (button) {
      button.classList.toggle('active', button.getAttribute('data-target') === state.target);
      button.setAttribute('aria-checked', button.getAttribute('data-target') === state.target ? 'true' : 'false');
    });
    document.querySelectorAll('#room-target .mini').forEach(function (button) {
      button.classList.toggle('active', button.getAttribute('data-target') === state.roomTarget);
    });
    applyTargetUI();
    applyModeUI();
  }

  function boot() {
    bindEvents();
    restorePreference();
    refreshSendButtons();
    initLogin();

    var saved = readSession();
    if (!saved) return;
    state.session = saved;
    $('login-view').classList.add('hidden');
    $('app-view').classList.remove('hidden');
    $('user-email').textContent = saved.email || '';
    state.tab = sessionStorage.getItem(KEY.tab) === 'room' ? 'room' : 'office';
    switchTab(state.tab, true);
    startPolling();
    validateSession().then(function (ok) {
      if (!ok) { logout('세션이 만료됐어요. 다시 로그인해 주세요.'); return; }
      refreshFeed();
    });
  }

  // 테스트에서 로그인 상태를 심을 수 있도록 최소한의 훅만 노출한다.
  window.AIOffice = {
    state: state,
    saveSession: saveSession,
    enterApp: enterApp,
    logout: logout,
    computeTopic: topicText
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
