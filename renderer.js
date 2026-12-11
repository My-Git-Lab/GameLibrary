// ============================================================
// GameLibrary 渲染层逻辑
// 布局：左侧竖排导航（仪表板 / 游戏库），内容区三页切换。
// 游戏库：卡片网格；单击卡片 → 右侧详情；双击卡片 → 维度分析界面。
// ============================================================

const $ = (id) => document.getElementById(id);

// 本地绝对路径 -> file:// URL。
// Windows 路径是 C:\...\封面.jpg，直接拼 'file://' 会把盘符当成 host，图片全显示不出来；
// 所以先把反斜杠换成正斜杠、盘符前补一个斜杠，再把中文/空格/#/? 编码。
// Linux 路径（/media/...）走同一套逻辑，结果仍是正常的 file:///media/...
function fileUrl(p) {
  const s = String(p || '');
  if (/^file:\/\//i.test(s)) return s;
  let u = s.replace(/\\/g, '/');
  if (/^[A-Za-z]:\//.test(u)) u = '/' + u;   // C:/Users/... -> /C:/Users/...
  return 'file://' + encodeURI(u).replace(/#/g, '%23').replace(/\?/g, '%3F');
}

let games = [];
let currentGame = null;   // 当前选中的游戏
let currentPage = 'dashboard'; // dashboard | library | analysis
let statuses = [];
let genres = [];
let pendingCover = '';    // 联网搜索选中的封面 URL，创建时下载
let pendingInfo = null;   // 联网搜索选中的完整信息（类型/开发商/年份等）

// ================= 初始化 =================
async function init() {
  const info = await window.gl.info();
  statuses = info.statuses || [];
  genres = info.genres || [];

  // 自定义标题栏显示版本号 + 窗口按钮
  $('app-titlebar').querySelector('.tb-title').textContent = 'GameLibrary v' + (info.version || '');
  $('tb-min').addEventListener('click', () => window.gl.winMinimize());
  $('tb-max').addEventListener('click', () => window.gl.winMaximize());
  $('tb-close').addEventListener('click', () => window.gl.winClose());
  // 双击标题栏切换最大化（和原生窗口习惯一致）
  $('app-titlebar').addEventListener('dblclick', (e) => {
    if (!e.target.classList.contains('tb-btn')) window.gl.winMaximize();
  });
  // 仪表板里的类型筛选下拉
  const gf = $('dash-genre-filter');
  for (const g of genres) {
    const o = document.createElement('option');
    o.value = g; o.textContent = g;
    gf.appendChild(o);
  }

  await refresh();
  bindEvents();
  showPage('dashboard');
  renderDashboard();
}

// ================= 页面切换 =================
function showPage(page) {
  currentPage = page;
  $('page-dashboard').classList.toggle('hidden', page !== 'dashboard');
  $('page-library').classList.toggle('hidden', page !== 'library');
  $('page-analysis').classList.toggle('hidden', page !== 'analysis');
  $('nav-dashboard').classList.toggle('active', page === 'dashboard');
  $('nav-library').classList.toggle('active', page !== 'dashboard');
  // 类型组目录只在游戏库页显示；导航条宽度不再随页面变化，由用户用边界按钮控制
  $('nav-groups').classList.toggle('hidden', page !== 'library');
  // 切到仪表板时刷新统计
  if (page === 'dashboard') renderDashboard();
}

// ================= 数据加载 =================
async function refresh() {
  const res = await window.gl.listGames();
  if (res.ok) games = res.games || [];
  renderCards();
}

function filteredGames() {
  const kw = $('search').value.trim().toLowerCase();
  if (!kw) return games;
  return games.filter(g => {
    const hay = (g.name + ' ' + g.genre + ' ' + g.developer).toLowerCase();
    return hay.includes(kw);
  });
}

// ================= 游戏库：按类型分组的卡片区 =================
function groupGames(items) {
  const map = new Map();
  for (const g of items) {
    const key = (g.genre || '').trim() || '未分类';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(g);
  }
  const keys = [...map.keys()].sort((a, b) => {
    if (a === '未分类') return 1;
    if (b === '未分类') return -1;
    return a.localeCompare(b, 'zh-CN');
  });
  return keys.map(k => ({ name: k, games: map.get(k) }));
}

function renderCards() {
  const wrap = $('cards-groups');
  const items = filteredGames();
  $('game-count').textContent = games.length + ' 款';
  wrap.innerHTML = '';
  if (!items.length) {
    wrap.innerHTML = '<div class="empty">还没有游戏，点右上角「+ 新建游戏」开始记录。</div>';
    renderNavGroups([]);
    return;
  }
  const groups = groupGames(items);
  groups.forEach((grp, i) => {
    const sec = document.createElement('section');
    sec.className = 'card-group';
    sec.id = 'group-' + i;
    sec.dataset.genre = grp.name;

    // 组标题：左侧类型名 + 右侧分隔线 + 数量
    const head = document.createElement('div');
    head.className = 'group-head';
    const title = document.createElement('span');
    title.className = 'group-title';
    title.textContent = grp.name;
    const rule = document.createElement('span');
    rule.className = 'group-rule';
    const cnt = document.createElement('span');
    cnt.className = 'group-count';
    cnt.textContent = grp.games.length + ' 款';
    head.append(title, rule, cnt);
    sec.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'cards-grid';
    for (const g of grp.games) grid.appendChild(buildCard(g));
    sec.appendChild(grid);
    wrap.appendChild(sec);
  });
  renderNavGroups(groups);
}

// 左侧导航里的类型组目录
function renderNavGroups(groups) {
  const box = $('nav-groups-list');
  box.innerHTML = '';
  const mk = (label, target, count) => {
    const b = document.createElement('button');
    b.className = 'nav-group-item';
    b.dataset.target = target;
    const nm = document.createElement('span');
    nm.className = 'ng-name';
    nm.textContent = label;
    b.appendChild(nm);
    if (count != null) {
      const c = document.createElement('span');
      c.className = 'ng-count';
      c.textContent = count;
      b.appendChild(c);
    }
    b.addEventListener('click', () => jumpToGroup(target));
    return b;
  };
  box.appendChild(mk('全部', '__top__', null));
  groups.forEach((grp, i) => box.appendChild(mk(grp.name, 'group-' + i, grp.games.length)));
  if (!activeGroup || activeGroup === '__top__') {
    const first = box.querySelector('.nav-group-item');
    if (first) first.classList.add('active');
  }
}

// 点击导航里的组：内容区平滑滑动到该组，并短暂高亮
let activeGroup = '__top__';
function jumpToGroup(target) {
  activeGroup = target;
  const scroll = $('cards-scroll');
  if (!scroll) return;
  const el = target === '__top__' ? null : document.getElementById(target);
  const top = el
    ? el.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop - 6
    : 0;
  scroll.scrollTo({ top, behavior: 'smooth' });
  document.querySelectorAll('.nav-group-item').forEach(b =>
    b.classList.toggle('active', b.dataset.target === target));
  document.querySelectorAll('.card-group').forEach(s => s.classList.remove('focus'));
  if (el) {
    el.classList.add('focus');
    setTimeout(() => el.classList.remove('focus'), 1600);
  }
}

function buildCard(g) {
  const card = document.createElement('div');
  card.className = 'game-card' + (currentGame && g.id === currentGame.id ? ' selected' : '');
  card.dataset.id = g.id;

  const cover = document.createElement('div');
  cover.className = 'gc-cover';
  if (g.cover) {
    const img = document.createElement('img');
    img.src = fileUrl(g.cover);
    img.onerror = () => { cover.textContent = '封面'; };
    cover.appendChild(img);
  } else {
    cover.textContent = '封面';
  }

  const info = document.createElement('div');
  info.className = 'gc-info';
  const name = document.createElement('div');
  name.className = 'gc-name';
  name.textContent = g.name;
  info.appendChild(name);

  // 副信息：有内容才显示，全空就不占位（避免「未填写」这种看不懂的占位词）
  const bits = [];
  if (g.runMode) bits.push(g.runMode);
  if (bits.length) {
    const meta = document.createElement('div');
    meta.className = 'gc-meta';
    meta.textContent = bits.join(' · ');
    info.appendChild(meta);
  }

  // 状态徽标：默认态「未开始」没有信息量，不显示；其他状态才显示彩色徽标
  if (g.status && g.status !== '未开始') {
    const badge = document.createElement('div');
    badge.className = 'gc-badge';
    const b = document.createElement('span');
    b.className = 'badge' + (g.status === '通关' || g.status === '白金' ? ' done' : g.status === '弃坑' ? ' drop' : '');
    b.textContent = g.status;
    badge.appendChild(b);
    info.appendChild(badge);
  }

  card.appendChild(cover);
  card.appendChild(info);

  // 右下角悬停操作按钮
  const actions = document.createElement('div');
  actions.className = 'gc-actions';
  const launchBtn = document.createElement('button');
  launchBtn.className = 'gc-action';
  launchBtn.textContent = '▶ 启动';
  launchBtn.title = '启动游戏';
  launchBtn.addEventListener('click', (ev) => { ev.stopPropagation(); launchGame(g.id); });
  const stopBtn = document.createElement('button');
  stopBtn.className = 'gc-action stop';
  stopBtn.textContent = '■ 终止';
  stopBtn.title = '终止游戏';
  stopBtn.addEventListener('click', (ev) => { ev.stopPropagation(); terminateGame(g.id); });
  actions.appendChild(launchBtn);
  actions.appendChild(stopBtn);
  // 挂在封面区内，定位到封面右下角，避免卡片变矮时压住名称文字
  cover.appendChild(actions);

  // 单击：选中并显示详情
  card.addEventListener('click', () => selectGame(g.id));
  // 双击：进入维度分析
  card.addEventListener('dblclick', () => openAnalysis(g.id));

  return card;
}

// ================= 启动 / 终止游戏 =================
async function launchGame(id) {
  const res = await window.gl.launchGame(id);
  if (!res.ok) {
    toast(res.error || '启动失败');
  } else {
    toast('已启动游戏');
  }
}

async function terminateGame(id) {
  const res = await window.gl.terminateGame(id);
  if (!res.ok) {
    toast(res.error || '终止失败');
  } else {
    toast('已终止游戏');
  }
}

// ================= 轻提示 =================
let toastTimer = null;
function toast(msg) {
  let el = document.getElementById('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2200);
}

// ================= 选中游戏（单击） =================
async function selectGame(id) {
  const res = await window.gl.getGame(id);
  if (!res.ok || !res.game) return;
  currentGame = res.game;
  renderCards(); // 更新选中高亮
  renderDetailInfo(res.game);
}

function renderDetailInfo(g) {
  $('detail-empty').classList.add('hidden');
  $('detail-info').classList.remove('hidden');

  $('g-title').textContent = g.name;
  const subBits = [];
  if (g.genre) subBits.push(g.genre);
  if (g.developer) subBits.push(g.developer);
  if (g.year) subBits.push(String(g.year));
  $('g-sub').textContent = subBits.join(' · ');

  const rmBadge = $('g-runmode');
  if (g.runMode) {
    rmBadge.textContent = g.runMode;
    rmBadge.classList.remove('hidden');
  } else {
    rmBadge.textContent = '';
    rmBadge.classList.add('hidden');
  }

  // 封面
  const coverBox = $('cover-box');
  if (g.cover) {
    coverBox.innerHTML = '';
    const img = document.createElement('img');
    img.src = fileUrl(g.cover);
    img.onerror = () => { coverBox.textContent = '封面'; };
    coverBox.appendChild(img);
  } else {
    coverBox.textContent = '封面';
  }

  // 信息列表（平台已移除；类型单独做成下面的可编辑区块）
  const rows = [
    ['开发商', g.developer || '—'],
    ['发行年份', g.year || '—'],
    ['游玩状态', g.status || '未开始']
  ];
  $('info-list').innerHTML = rows.map(([k, v]) =>
    `<div class="info-row"><span class="k">${k}</span><span class="v">${v}</span></div>`
  ).join('');

  // 类型 / 标签 / 安装运行方式：三个连续的可编辑区块
  // 类型与运行方式与标签同款 chip 展示，但只能有一个值（单值），改值统一走「编辑」弹窗。
  renderSingleChip($('genre-value'), g.genre, '还没有类型，点「编辑」设置');
  renderSingleChip($('runmode-value'), g.runMode, '还没有设置，点「编辑」设置');

  // 路径字段
  $('f-launch-path').value = g.launchPath || '';
  $('f-launch-path').placeholder = g.launchPath ? '' : '未设置';
  $('f-game-dir').value = g.gameDir || '';
  $('f-game-dir').placeholder = g.gameDir ? '' : '未设置';

  renderTags(g.tags || []);
}

// ================= 弹窗候选项 =================
// 候选值只来自游戏库里已经出现过的数据：库里没人用过就是空的；
// 一旦设置了某个值，下次（含当前弹窗）它就会作为候选项出现。不再用硬编码预设。
function libraryValues(field) {
  const vals = [];
  if (field === 'tags') {
    for (const g of games) for (const t of (g.tags || [])) {
      const v = String(t || '').trim();
      if (v) vals.push(v);
    }
  } else {
    for (const g of games) {
      const v = String(g[field] || '').trim();
      if (v) vals.push(v);
    }
  }
  return [...new Set(vals)].sort((a, b) => a.localeCompare(b, 'zh-CN'));
}

function renderPresets(boxId, field, active, onPick) {
  const box = $(boxId);
  box.innerHTML = '';
  const on = active.filter(Boolean);
  for (const v of libraryValues(field)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'value-preset' + (on.includes(v) ? ' on' : '');
    b.textContent = v;
    b.addEventListener('click', () => onPick(v));
    box.appendChild(b);
  }
}

// ================= 类型（单值，弹窗编辑） =================
function renderGenrePresets() {
  const cur = currentGame ? String(currentGame.genre || '').trim() : '';
  renderPresets('genre-presets', 'genre', cur ? [cur] : [], v => setGenre(v));
}

function openGenreModal() {
  if (!currentGame) return;
  $('genre-input').value = currentGame.genre || '';
  renderGenrePresets();
  $('genre-modal').classList.remove('hidden');
  $('genre-input').focus();
}

async function setGenre(v) {
  if (!currentGame) return;
  const genre = String(v || '').trim();
  const res = await window.gl.saveGame({ ...currentGame, genre });
  if (res.ok) {
    currentGame = res.game;
    const i = games.findIndex(g => g.id === res.game.id);
    if (i >= 0) games[i] = res.game;
    renderDetailInfo(res.game);
    renderCards();          // 重新分组（游戏可能换组）
    renderDashboard();
    $('genre-input').value = genre;
    renderGenrePresets();   // 新值立刻成为候选项
  }
}

// ================= 安装 / 运行方式（单值，弹窗编辑） =================
function renderRunModePresets() {
  const cur = currentGame ? String(currentGame.runMode || '').trim() : '';
  renderPresets('runmode-presets', 'runMode', cur ? [cur] : [], v => setRunMode(v));
}

function openRunModeModal() {
  if (!currentGame) return;
  $('runmode-input').value = currentGame.runMode || '';
  renderRunModePresets();
  $('runmode-modal').classList.remove('hidden');
  $('runmode-input').focus();
}

async function setRunMode(v) {
  if (!currentGame) return;
  const runMode = String(v || '').trim();
  const res = await window.gl.saveGame({ ...currentGame, runMode });
  if (res.ok) {
    currentGame = res.game;
    const i = games.findIndex(g => g.id === res.game.id);
    if (i >= 0) games[i] = res.game;
    renderDetailInfo(res.game);
    renderCards();
    $('runmode-input').value = runMode;
    renderRunModePresets();   // 新值立刻成为候选项
  }
}

// 单值 chip：类型 / 安装运行方式与标签同款外观，但只显示一个值、没有 × 号，改值走「编辑」弹窗。
function renderSingleChip(box, value, emptyText) {
  box.innerHTML = '';
  const v = String(value || '').trim();
  if (!v) {
    box.innerHTML = `<span class="tag-empty">${emptyText}</span>`;
    return;
  }
  const el = document.createElement('span');
  el.className = 'tag';
  el.appendChild(document.createTextNode(v));
  box.appendChild(el);
}

// ================= 标签系统 =================
// 右侧详情只展示标签；增删在独立弹窗里完成。
// 详情里的 × 号去掉了——要改标签请点「编辑」。v0.1.4 起弹窗不再显示预设标签。
function renderTags(tags) {
  const box = $('tag-list');
  box.innerHTML = '';
  if (!tags.length) {
    box.innerHTML = '<span class="tag-empty">还没有标签，点右上角「编辑」添加</span>';
    return;
  }
  for (const t of tags) {
    const el = document.createElement('span');
    el.className = 'tag';
    el.appendChild(document.createTextNode(t));
    box.appendChild(el);
  }
}

// 弹窗内的标签候选区：来自游戏库里已出现过的标签；已打上的高亮，点击可取消
function renderTagPresets() {
  const active = currentGame ? (currentGame.tags || []) : [];
  renderPresets('tag-presets', 'tags', active, v => {
    if (active.includes(v)) removeTag(v, true);
    else addTag(v, true);
  });
}

// 弹窗内的标签编辑区：只列出已添加的标签（带 × 移除）
function renderTagModal() {
  const tags = currentGame ? (currentGame.tags || []) : [];
  const cur = $('tag-modal-current');
  cur.innerHTML = '';
  if (!tags.length) {
    cur.innerHTML = '<span class="tag-empty">还没有标签</span>';
  } else {
    for (const t of tags) {
      const el = document.createElement('span');
      el.className = 'tag';
      el.appendChild(document.createTextNode(t));
      const x = document.createElement('span');
      x.className = 'tag-x';
      x.textContent = '×';
      x.title = '移除这个标签';
      x.addEventListener('click', () => removeTag(t, true));
      el.appendChild(x);
      cur.appendChild(el);
    }
  }
  renderTagPresets();
}

function openTagModal() {
  if (!currentGame) return;
  $('tag-input').value = '';
  renderTagModal();
  $('tag-modal').classList.remove('hidden');
  $('tag-input').focus();
}

// inModal=true 表示从弹窗里操作：保存后同步详情和弹窗，保持弹窗打开
async function addTag(raw, inModal) {
  if (!currentGame) return;
  const t = String(raw || '').trim();
  if (!t) return;
  const tags = currentGame.tags || [];
  if (tags.includes(t)) return;
  const next = [...tags, t];
  const res = await window.gl.saveGame({ ...currentGame, tags: next });
  if (res.ok) {
    currentGame = res.game;
    const i = games.findIndex(g => g.id === res.game.id);
    if (i >= 0) games[i] = res.game;
    renderTags(res.game.tags || []);
    $('tag-input').value = '';
    if (inModal) renderTagModal();   // 会重绘候选区，新标签立刻成为候选项
  }
}

async function removeTag(t, inModal) {
  if (!currentGame) return;
  const next = (currentGame.tags || []).filter(x => x !== t);
  const res = await window.gl.saveGame({ ...currentGame, tags: next });
  if (res.ok) {
    currentGame = res.game;
    const i = games.findIndex(g => g.id === res.game.id);
    if (i >= 0) games[i] = res.game;
    renderTags(res.game.tags || []);
    if (inModal) renderTagModal();
  }
}

// ============================================================
// 维度分析（双击卡片 / 详情面板按钮）
// 三个分区：01 主要内容、02 CG 预览、03 策划维度。
// ============================================================

// 分析笔记的文本字段 → 对应 textarea id。
// 以后新增维度只要在这里加一行，载入与保存就都覆盖到了。
const NOTE_TEXTAREA_IDS = {
  contentGameplay: 'n-content-gameplay',
  story: 'n-story',
  contentOther: 'n-content-other',
  loop: 'n-loop',
  goal: 'n-goal',
  monetize: 'n-monetize',
  level: 'n-level',
  growth: 'n-growth',
  art: 'n-art',
  pros: 'n-pros',
  cons: 'n-cons',
  summary: 'n-summary'
};

let noteDirty = false;              // 分析内容是否有未保存改动
let pendingLeavePage = 'library';  // 弹「未保存」确认后要去的页面
let cgFiles = [];                  // 当前 CG 文件列表
let cgCurrentDir = '';
let lightboxPath = '';             // 大图预览里打开的原文件路径

// 人物 / 地图卡片：图片 + 文字，手牌式左右切换
let noteCards = { characterCards: [], mapCards: [] };
let cardIndex = { characterCards: 0, mapCards: 0 };
const HAND_CONFIG = {
  characterCards: {
    stage: 'stage-characters', count: 'char-count', name: 'char-name', desc: 'char-desc',
    prev: 'char-prev', next: 'char-next', add: 'char-add', image: 'char-image', del: 'char-del',
    label: '人物'
  },
  mapCards: {
    stage: 'stage-maps', count: 'map-count', name: 'map-name', desc: 'map-desc',
    prev: 'map-prev', next: 'map-next', add: 'map-add', image: 'map-image', del: 'map-del',
    label: '地图'
  }
};

function setSaveState(cls, text) {
  noteDirty = cls === 'dirty';
  const el = $('a-save-state');
  el.className = 'a-save-state ' + (cls || '');
  el.textContent = text;
}

function setCgStatus(cls, text) {
  const el = $('cg-status');
  el.className = 'cg-status ' + (cls || '');
  el.textContent = text || '';
}

function setActiveSection(id) {
  document.querySelectorAll('.a-nav-item').forEach(b => {
    b.classList.toggle('active', b.dataset.target === id);
  });
}

async function openAnalysis(id) {
  const res = await window.gl.getGame(id);
  if (!res.ok || !res.game) return;
  currentGame = res.game;

  $('a-title').textContent = currentGame.name + ' · 维度分析';
  const subBits = [currentGame.genre, currentGame.year].filter(Boolean);
  $('a-sub').textContent = subBits.length
    ? subBits.join(' · ')
    : '从内容与策划两个角度，把一款游戏拆开来看';

  const coverBox = $('a-cover');
  coverBox.innerHTML = '';
  if (currentGame.cover) {
    const img = document.createElement('img');
    img.src = fileUrl(currentGame.cover);
    img.onerror = () => { coverBox.textContent = '封面'; };
    coverBox.appendChild(img);
  } else {
    coverBox.textContent = '封面';
  }

  // 载入已有笔记（新字段在旧档案里不存在时自然落为空字符串）
  const nr = await window.gl.getNote(id);
  const n = (nr.ok && nr.note) ? nr.note : {};
  for (const [k, elId] of Object.entries(NOTE_TEXTAREA_IDS)) {
    const el = $(elId);
    if (el) el.value = n[k] || '';
  }
  // 数据层已把旧版 characters / maps 纯文本转成一张卡，这里直接用
  for (const kind of Object.keys(HAND_CONFIG)) {
    noteCards[kind] = Array.isArray(n[kind]) ? n[kind].map(c => ({ ...c })) : [];
    cardIndex[kind] = 0;
    renderHand(kind);
  }
  setSaveState('', '尚未修改');

  await loadCg(id);
  showPage('analysis');
  $('analysis-body').scrollTop = 0;
  setActiveSection('a-sec-content');
}

function collectNote() {
  const note = { gameId: currentGame.id };
  for (const [k, elId] of Object.entries(NOTE_TEXTAREA_IDS)) {
    const el = $(elId);
    note[k] = el ? el.value : '';
  }
  for (const kind of Object.keys(HAND_CONFIG)) {
    syncCardText(kind); // 把当前输入框里的内容写回卡片
    note[kind] = noteCards[kind];
  }
  return note;
}

function markNoteDirty() {
  setSaveState('dirty', '● 有未保存的修改');
}

// 手牌：正中那张清晰，两侧依次缩小 + 虚化；超过 2 张开外就不画
function renderHand(kind) {
  const cfg = HAND_CONFIG[kind];
  const list = noteCards[kind] || [];
  const stage = $(cfg.stage);
  stage.innerHTML = '';
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'hand-empty';
    empty.textContent = '还没有' + cfg.label + '卡片，点下面「+ 添加' + cfg.label + '」开始。';
    stage.appendChild(empty);
  } else {
    if (cardIndex[kind] >= list.length) cardIndex[kind] = list.length - 1;
    if (cardIndex[kind] < 0) cardIndex[kind] = 0;
    list.forEach((c, i) => {
      const diff = i - cardIndex[kind];
      const ad = Math.abs(diff);
      if (ad > 2) return;
      const slot = document.createElement('div');
      slot.className = 'hand-slot' + (diff === 0 ? ' active' : '');
      const offset = ad === 0 ? 0 : (ad === 1 ? 168 : 286) * Math.sign(diff);
      const scale = ad === 0 ? 1 : (ad === 1 ? 0.78 : 0.62);
      slot.style.transform = 'translateX(calc(-50% + ' + offset + 'px)) scale(' + scale + ')';
      slot.style.opacity = ad === 0 ? '1' : (ad === 1 ? '.48' : '.26');
      slot.style.filter = ad === 0 ? 'none' : 'blur(' + (ad === 1 ? 1 : 2) + 'px)';
      slot.style.zIndex = String(5 - ad);
      if (c.image) {
        const img = document.createElement('img');
        img.src = fileUrl(c.image);
        img.alt = c.name || cfg.label;
        img.onerror = () => {
          img.remove();
          const ph = document.createElement('div');
          ph.className = 'hand-ph';
          ph.textContent = '图片读取失败';
          slot.insertBefore(ph, slot.firstChild);
        };
        slot.appendChild(img);
      } else {
        const ph = document.createElement('div');
        ph.className = 'hand-ph';
        ph.textContent = '暂无图片';
        slot.appendChild(ph);
      }
      const cap = document.createElement('div');
      cap.className = 'hand-cap';
      cap.textContent = c.name || (cfg.label + ' ' + (i + 1));
      slot.appendChild(cap);
      if (diff !== 0) {
        slot.addEventListener('click', () => { cardIndex[kind] = i; renderHand(kind); });
      }
      stage.appendChild(slot);
    });
  }
  $(cfg.count).textContent = list.length ? (cardIndex[kind] + 1) + ' / ' + list.length : '0 / 0';
  const cur = list[cardIndex[kind]];
  $(cfg.name).value = cur ? (cur.name || '') : '';
  $(cfg.desc).value = cur ? (cur.desc || '') : '';
  $(cfg.name).closest('.hand-detail').classList.toggle('disabled', !cur);
}

function syncCardText(kind) {
  const cfg = HAND_CONFIG[kind];
  const cur = noteCards[kind][cardIndex[kind]];
  if (!cur) return;
  cur.name = $(cfg.name).value;
  cur.desc = $(cfg.desc).value;
  const cap = $(cfg.stage).querySelector('.hand-slot.active .hand-cap');
  if (cap) cap.textContent = cur.name || (cfg.label + ' ' + (cardIndex[kind] + 1));
  markNoteDirty();
}

function switchCard(kind, step) {
  const list = noteCards[kind];
  if (!list.length) return;
  cardIndex[kind] = (cardIndex[kind] + step + list.length) % list.length;
  renderHand(kind);
}

function addCard(kind) {
  const cfg = HAND_CONFIG[kind];
  noteCards[kind].push({
    id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    name: '', image: '', desc: ''
  });
  cardIndex[kind] = noteCards[kind].length - 1;
  renderHand(kind);
  markNoteDirty();
  $(cfg.name).focus();
}

function deleteCard(kind) {
  const list = noteCards[kind];
  if (!list.length) return;
  list.splice(cardIndex[kind], 1);
  if (cardIndex[kind] >= list.length) cardIndex[kind] = list.length - 1;
  renderHand(kind);
  markNoteDirty();
  toast('已删除' + HAND_CONFIG[kind].label + '卡片，记得点保存');
}

async function pickImage(kind) {
  const cur = noteCards[kind][cardIndex[kind]];
  if (!cur || !currentGame) return;
  const res = await window.gl.pickCardImage(currentGame.id, kind);
  if (!res.ok) { toast('图片导入失败：' + (res.error || '未知错误')); return; }
  if (res.canceled) return;
  cur.image = res.image; // 绝对路径；保存分析时数据层会压回相对路径
  renderHand(kind);
  markNoteDirty();
  toast('图片已放进游戏档案的「图片」文件夹');
}

// ---------------- 一键生成草稿 ----------------
// 程序本身不联网调大模型：生成一段提示词给用户复制，
// 用户把 AI 回复粘回来后，按 ## 分节解析并填进对应字段。
const DRAFT_TITLES = [
  '人物', '地图', '玩法内容', '剧情 / 世界观', '其它内容',
  '核心玩法循环', '目标与成就感', '付费 / 商业化', '关卡与难度曲线',
  '数值成长', '美术 / 音乐 / 叙事', '优点', '缺点', '一句话总结'
];
const DRAFT_SECTION_RULES = {
  '人物': { kind: 'characterCards' },
  '地图': { kind: 'mapCards' },
  '玩法内容': { field: 'contentGameplay' },
  '剧情': { field: 'story' },
  '其它内容': { field: 'contentOther' },
  '核心玩法循环': { field: 'loop' },
  '目标与成就感': { field: 'goal' },
  '付费': { field: 'monetize' },
  '关卡与难度曲线': { field: 'level' },
  '数值成长': { field: 'growth' },
  '美术': { field: 'art' },
  '优点': { field: 'pros' },
  '缺点': { field: 'cons' },
  '一句话总结': { field: 'summary' }
};

function draftRule(title) {
  const t = String(title || '').trim();
  if (DRAFT_SECTION_RULES[t]) return DRAFT_SECTION_RULES[t];
  for (const [key, rule] of Object.entries(DRAFT_SECTION_RULES)) {
    if (t.includes(key)) return rule;
  }
  return null;
}

function draftFilled(title) {
  if (title === '人物') return noteCards.characterCards.length > 0;
  if (title === '地图') return noteCards.mapCards.length > 0;
  const rule = draftRule(title);
  if (!rule || !rule.field) return false;
  const el = $(NOTE_TEXTAREA_IDS[rule.field]);
  return !!(el && el.value.trim());
}

function buildDraftPrompt() {
  const g = currentGame;
  const lines = [];
  lines.push('请为游戏《' + g.name + '》填写一份策划向分析草稿。');
  lines.push('');
  lines.push('【已知信息】');
  const info = [
    ['类型', g.genre], ['开发商', g.developer],
    ['年份', g.year], ['安装 / 运行方式', g.runMode], ['标签', (g.tags || []).join('、')]
  ];
  let hasInfo = false;
  for (const [k, v] of info) {
    if (v) { lines.push(k + '：' + v); hasInfo = true; }
  }
  if (!hasInfo) lines.push('（暂无，请自行联网查证）');
  lines.push('');
  lines.push('【严格按以下格式输出，不要输出其它解释文字】');
  lines.push('## 人物');
  lines.push('名字：40-80 字描述（定位、性格、背景），每行一位，给 5-6 位主要角色');
  lines.push('');
  lines.push('## 地图');
  lines.push('名字：40-80 字描述，每行一个，给 4 个主要区域');
  lines.push('');
  for (const title of DRAFT_TITLES.slice(2)) {
    lines.push('## ' + title);
    lines.push(draftFilled(title) ? '（已填写，可补充）' : '（空白，请填写）');
    lines.push('');
  }
  lines.push('注意：人物和地图每行必须是「名字：描述」，不要编号、不要用表格。');
  return lines.join('\n');
}

function openDraftModal() {
  if (!currentGame) return;
  $('draft-prompt').value = buildDraftPrompt();
  $('draft-paste').value = '';
  $('draft-modal').classList.remove('hidden');
}

function newDraftCardId() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function parseDraftText(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = { fields: {}, cards: { characterCards: [], mapCards: [] }, count: 0 };
  let cur = null;
  let buffer = [];
  const flush = () => {
    if (!cur) return;
    const body = buffer.join('\n').trim();
    buffer = [];
    if (!body) return;
    if (cur.kind) {
      for (const raw of body.split(/\r?\n/)) {
        const line = raw.trim().replace(/^[-*•\d.、)\s]+/, '').trim();
        if (!line) continue;
        const m = line.match(/^([^：:]{1,24})[：:]\s*(.+)$/);
        if (m) {
          out.cards[cur.kind].push({ id: newDraftCardId(), name: m[1].trim(), image: '', desc: m[2].trim() });
        } else {
          out.cards[cur.kind].push({ id: newDraftCardId(), name: '', image: '', desc: line });
        }
      }
    } else if (cur.field) {
      out.fields[cur.field] = body;
    }
    out.count++;
  };
  for (const line of lines) {
    const m = line.match(/^\s*#{1,4}\s*(.+?)\s*#*\s*$/);
    if (m) {
      flush();
      cur = draftRule(m[1]);
      continue;
    }
    if (cur) buffer.push(line);
  }
  flush();
  return out;
}

function applyDraft(parsed) {
  for (const [field, value] of Object.entries(parsed.fields)) {
    const id = NOTE_TEXTAREA_IDS[field];
    if (id && $(id)) $(id).value = value;
  }
  for (const kind of ['characterCards', 'mapCards']) {
    if (parsed.cards[kind].length) {
      noteCards[kind] = parsed.cards[kind];
      cardIndex[kind] = 0;
      renderHand(kind);
    }
  }
  markNoteDirty();
  toast('已填入 ' + parsed.count + ' 处内容，检查后点「保存分析」');
}

async function saveNote() {
  if (!currentGame) return false;
  const res = await window.gl.saveNote(collectNote());
  if (res.ok) {
    const now = new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    setSaveState('saved', '✓ 已保存 · ' + now);
    toast('分析已保存');
    return true;
  }
  setSaveState('dirty', '✗ 保存失败');
  toast('保存失败：' + (res.error || '未知错误'));
  return false;
}

// 有未保存改动时，离开分析页先确认
function requestLeave(page) {
  if (currentPage === 'analysis' && noteDirty) {
    pendingLeavePage = page;
    $('leave-modal').classList.remove('hidden');
    return;
  }
  showPage(page);
}

// ---------------- CG 预览 ----------------
async function loadCg(gameId) {
  const res = await window.gl.listCg(gameId);
  if (!res.ok) {
    setCgStatus('error', '✗ ' + (res.error || '读取 CG 目录失败'));
    $('cg-grid').innerHTML = '';
    $('cg-dir').value = '';
    $('a-cg-hint').textContent = '图片与视频';
    return res;
  }
  cgFiles = res.files || [];
  cgCurrentDir = res.dir || '';
  $('cg-dir').value = cgCurrentDir;
  $('a-cg-hint').textContent = cgFiles.length ? cgFiles.length + ' 个文件' : '图片与视频';
  renderCgGrid();
  if (!res.exists) {
    setCgStatus('error', '✗ CG 文件夹不存在或无法访问：' + cgCurrentDir + '。可点「恢复默认」或「修改路径」。');
  } else {
    setCgStatus('', '');
  }
  return res;
}

function formatSize(n) {
  if (!n) return '—';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

function renderCgGrid() {
  const grid = $('cg-grid');
  grid.innerHTML = '';
  if (!cgFiles.length) {
    const empty = document.createElement('div');
    empty.className = 'cg-empty';
    empty.innerHTML = '这个文件夹里还没有 CG 文件。<br>' +
      '点右上「+ 导入 CG」把图片或视频放进来；也可以直接把文件拷进文件夹，' +
      '再点一次「修改路径」重新选同一目录即可刷新。';
    grid.appendChild(empty);
    return;
  }
  for (const f of cgFiles) {
    const item = document.createElement('div');
    item.className = 'cg-item';

    const thumb = document.createElement('div');
    thumb.className = 'cg-thumb';
    if (f.kind === 'image') {
      const img = document.createElement('img');
      img.src = fileUrl(f.path);
      img.alt = f.name;
      img.onerror = () => { thumb.textContent = '无法显示'; };
      thumb.appendChild(img);
    } else {
      // 视频用 CSS 画播放三角，不依赖本机是否装了 emoji 字体
      const play = document.createElement('div');
      play.className = 'cg-play';
      thumb.appendChild(play);
    }
    const kind = document.createElement('span');
    kind.className = 'cg-kind';
    kind.textContent = f.kind === 'image' ? '图片' : '视频';
    thumb.appendChild(kind);

    const name = document.createElement('div');
    name.className = 'cg-name';
    name.textContent = f.name;
    name.title = f.name;
    const size = document.createElement('div');
    size.className = 'cg-size';
    size.textContent = formatSize(f.size);

    item.appendChild(thumb);
    item.appendChild(name);
    item.appendChild(size);
    item.addEventListener('click', () => openCgLightbox(f));
    grid.appendChild(item);
  }
}

function openCgLightbox(f) {
  lightboxPath = f.path;
  $('cg-lightbox-name').textContent = f.name;
  const stage = $('cg-lightbox-stage');
  stage.innerHTML = '';
  if (f.kind === 'image') {
    const img = document.createElement('img');
    img.src = fileUrl(f.path);
    img.alt = f.name;
    stage.appendChild(img);
  } else {
    const video = document.createElement('video');
    video.src = fileUrl(f.path);
    video.controls = true;
    video.autoplay = true;
    stage.appendChild(video);
  }
  $('cg-lightbox').classList.remove('hidden');
}

function closeCgLightbox() {
  $('cg-lightbox').classList.add('hidden');
  $('cg-lightbox-stage').innerHTML = ''; // 移除 video 节点，停止后台播放
  lightboxPath = '';
}

// ================= 仪表板 =================
async function renderDashboard() {
  const totalGames = games.length;
  const doneGames = games.filter(g => g.status === '通关' || g.status === '白金').length;
  const doingGames = games.filter(g => g.status === '进行中').length;
  const doneRate = totalGames ? Math.round(doneGames / totalGames * 100) : 0;

  $('dash-stats').innerHTML = `
    <div class="stat-card"><div class="num">${totalGames}</div><div class="lbl">游戏总数</div></div>
    <div class="stat-card"><div class="num">${doingGames}</div><div class="lbl">进行中</div></div>
    <div class="stat-card"><div class="num">${doneGames}</div><div class="lbl">已通关</div></div>
    <div class="stat-card"><div class="num">${doneRate}%</div><div class="lbl">通关率</div></div>`;

  renderGenreBars();
  renderStatusBars();
}

function renderGenreBars() {
  const filter = $('dash-genre-filter').value;
  const byGenre = {};
  for (const g of games) {
    if (!g.genre) continue;
    if (filter && g.genre !== filter) continue;
    byGenre[g.genre] = (byGenre[g.genre] || 0) + 1;
  }
  const rows = Object.entries(byGenre).sort((a, b) => b[1] - a[1]);
  const max = rows.length ? rows[0][1] : 1;
  $('dash-genre-bars').innerHTML = rows.length
    ? rows.map(([k, v]) => `
      <div class="bar-row">
        <span class="bar-lbl">${k}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.round(v / max * 100)}%"></div></div>
        <span class="bar-val">${v}</span>
      </div>`).join('')
    : '<div class="empty">还没有填写类型信息</div>';
}

function renderStatusBars() {
  const byStatus = {};
  for (const s of statuses) byStatus[s] = 0;
  for (const g of games) {
    if (byStatus[g.status] === undefined) byStatus[g.status] = 0;
    byStatus[g.status]++;
  }
  const rows = Object.entries(byStatus).filter(([, v]) => v > 0);
  const max = rows.length ? Math.max(...rows.map(([, v]) => v)) : 1;
  $('dash-status-bars').innerHTML = rows.length
    ? rows.map(([k, v]) => `
      <div class="bar-row">
        <span class="bar-lbl">${k}</span>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.round(v / max * 100)}%"></div></div>
        <span class="bar-val">${v}</span>
      </div>`).join('')
    : '<div class="empty">还没有游戏</div>';
}

// ================= 事件绑定 =================
function bindEvents() {
  // 导航
  $('nav-dashboard').addEventListener('click', () => requestLeave('dashboard'));
  $('nav-library').addEventListener('click', () => requestLeave('library'));

  // 导航条右边界中点的展开/收起按钮；状态记在本地，切页不重置
  const navToggle = $('nav-toggle');
  const applyNavCollapsed = (collapsed) => {
    $('nav-main').classList.toggle('collapsed', collapsed);
    navToggle.textContent = collapsed ? '▶' : '◀';
    const tip = collapsed ? '展开导航条' : '收起导航条';
    navToggle.title = tip;
    navToggle.setAttribute('aria-label', tip);
    localStorage.setItem('gl-nav-collapsed', collapsed ? '1' : '0');
  };
  applyNavCollapsed(localStorage.getItem('gl-nav-collapsed') === '1');
  navToggle.addEventListener('click', () => {
    applyNavCollapsed(!$('nav-main').classList.contains('collapsed'));
  });

  // 搜索
  $('search').addEventListener('input', renderCards);

  // 仪表板类型筛选
  $('dash-genre-filter').addEventListener('change', renderGenreBars);

  // 新建游戏：打开模态框（不用原生 prompt，Electron 里它会被禁用）
  $('btn-new').addEventListener('click', () => {
    $('new-name').value = '';
    $('search-toggle').checked = false;
    $('search-area').classList.add('hidden');
    $('search-status').textContent = '';
    $('search-status').className = 'search-status';
    $('search-results').innerHTML = '';
    pendingCover = '';
    pendingInfo = null;
    $('new-modal').classList.remove('hidden');
    $('new-name').focus();
  });
  $('new-cancel').addEventListener('click', () => $('new-modal').classList.add('hidden'));
  $('new-confirm').addEventListener('click', async () => {
    const name = $('new-name').value.trim();
    if (!name) { $('new-name').focus(); return; }
    const coverUrl = pendingCover;
    const info = pendingInfo;
    pendingCover = '';
    pendingInfo = null;
    $('new-modal').classList.add('hidden');
    // 联网搜索选中的信息一并写入
    const gameData = { name };
    if (info) {
      if (info.genre) gameData.genre = info.genre;
      if (info.developer) gameData.developer = info.developer;
      if (info.year) gameData.year = info.year;
    }
    const res = await window.gl.saveGame(gameData);
    if (res.ok) {
      await refresh();
      showPage('library');
      await selectGame(res.game.id);
      // 若联网搜索选中了封面，则下载它
      if (coverUrl) {
        toast('正在下载封面…');
        const dl = await window.gl.downloadCover(res.game.id, coverUrl);
        if (dl.ok) {
          // 必须重新拉列表：renderCards() 用的是模块级 games 数组，
          // 只更新 currentGame 不会让卡片拿到新封面。
          await refresh();
          const g = await window.gl.getGame(res.game.id);
          if (g.ok) { currentGame = g.game; renderDetailInfo(g.game); }
          toast('封面下载成功');
        } else {
          toast('封面下载失败：' + (dl.error || '未知错误'));
        }
      }
    }
  });
  // 回车也能确认新建
  $('new-name').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('new-confirm').click();
  });

  // 联网搜索（勾选触发，Steam）
  let searchSeq = 0; // 请求序号，防止旧请求覆盖新结果
  function setSearchStatus(cls, text) {
    $('search-status').className = 'search-status ' + cls;
    $('search-status').textContent = text;
  }

  async function runSearch() {
    const q = $('new-name').value.trim();
    if (!q) {
      setSearchStatus('error', '✗ 请先输入游戏名称');
      $('search-results').innerHTML = '';
      return;
    }
    const seq = ++searchSeq;
    setSearchStatus('loading', '⏳ 正在联网搜索「' + q + '」…');
    const res = await window.gl.searchGame(q);
    if (seq !== searchSeq) return; // 已有更新的搜索，丢弃本次结果

    const results = $('search-results');
    if (!res.ok) {
      setSearchStatus('error', '✗ 搜索失败：' + (res.error || '未知错误'));
      results.innerHTML = '';
      return;
    }
    if (!res.items || !res.items.length) {
      setSearchStatus('error', '✗ 没有搜到结果（Steam 和百度百科都没找到，可换个名称试试，或手动填写信息）');
      results.innerHTML = '';
      return;
    }
    const isBaike = res.source === 'baike';
    setSearchStatus('ok', '✓ 找到 ' + res.items.length + ' 个结果' +
      (isBaike ? '（百度百科兜底）' : '') + '，点选一个自动填写名称、封面与信息');
    results.innerHTML = res.items.map((it) => `
      <div class="sr-item" data-appid="${it.appid}" data-source="${it.source || 'steam'}" data-name="${it.name.replace(/"/g, '&quot;')}" data-img="${it.image}" data-year="${it.year || ''}" data-developer="${(it.developer || '').replace(/"/g, '&quot;')}" data-genre="${(it.genre || '').replace(/"/g, '&quot;')}" data-platform="${(it.platform || '').replace(/"/g, '&quot;')}" data-desc="${(it.desc || '').replace(/"/g, '&quot;')}">
        <img src="${it.image}" onerror="this.style.visibility='hidden'" />
        <span class="sr-name">${it.name}</span>
      </div>`).join('');
    // 点结果：Steam 来源拉详情；百度百科来源直接回填
    results.querySelectorAll('.sr-item').forEach(el => {
      el.addEventListener('click', async () => {
        results.querySelectorAll('.sr-item').forEach(x => x.classList.remove('selected'));
        el.classList.add('selected');
        const source = el.dataset.source;
        const name = el.dataset.name;
        const img = el.dataset.img;

        if (source === 'baike') {
          // 百度百科：直接回填名称 + 封面 + 类型 + 开发商 + 年份
          $('new-name').value = name;
          pendingCover = img || '';
          const year = el.dataset.year ? Number(el.dataset.year) : null;
          const developer = el.dataset.developer || '';
          const genre = el.dataset.genre || '';
          pendingInfo = { genre, developer, year };
          const extra = [];
          if (genre) extra.push('类型：' + genre);
          if (developer) extra.push('开发商：' + developer);
          if (year) extra.push('年份：' + year);
          setSearchStatus('ok', '✓ 已选择「' + name + '」，创建后自动填写' +
            (extra.length ? '（' + extra.join(' · ') + '）' : '') + '并下载封面');
          return;
        }

        // Steam 来源：拉详情
        setSearchStatus('loading', '⏳ 正在获取「' + name + '」的详细信息…');
        const d = await window.gl.gameDetail(el.dataset.appid);
        if (seq !== searchSeq) return;
        if (d.ok && d.detail) {
          $('new-name').value = d.detail.name || name;
          pendingCover = d.detail.headerImage || img || '';
          const genre = mapGenre(d.detail.genres);
          pendingInfo = {
            genre: genre || '',
            developer: (d.detail.developers || []).join('、'),
            year: parseYear(d.detail.releaseDate)
          };
          const extra = [];
          if (pendingInfo.genre) extra.push('类型：' + pendingInfo.genre);
          if (pendingInfo.developer) extra.push('开发商：' + pendingInfo.developer);
          if (pendingInfo.year) extra.push('年份：' + pendingInfo.year);
          setSearchStatus('ok', '✓ 已选择「' + $('new-name').value + '」，创建后自动填写' +
            (extra.length ? '（' + extra.join(' · ') + '）' : '') + '并下载封面');
        } else {
          $('new-name').value = name;
          pendingCover = img || '';
          pendingInfo = null;
          setSearchStatus('ok', '✓ 已选择「' + name + '」（详情获取失败，仅下载封面）');
        }
      });
    });
  }

  // 把 Steam 的类型描述映射到我们的类型枚举（找不到就返回空）
  function mapGenre(steamGenres) {
    if (!steamGenres || !steamGenres.length) return '';
    const g = steamGenres[0] || '';
    const map = {
      '动作': '动作', '角色扮演': '角色扮演', '策略': '策略', '冒险': '冒险',
      '射击': '射击', '竞速': '竞速', '体育': '体育', '模拟': '模拟',
      '解谜': '解谜', '独立': '独立', '大型多人在线': '多人', '休闲': '其他',
      '免费': '其他', '抢先体验': '其他', '教育': '其他', '软件培训': '其他'
    };
    return map[g] || '';
  }

  function parseYear(dateStr) {
    if (!dateStr) return null;
    const m = String(dateStr).match(/(\d{4})/);
    return m ? Number(m[1]) : null;
  }

  // 勾选开关：勾选则展开并搜索，取消则收起
  $('search-toggle').addEventListener('change', () => {
    if ($('search-toggle').checked) {
      $('search-area').classList.remove('hidden');
      runSearch();
    } else {
      $('search-area').classList.add('hidden');
      pendingCover = '';
      pendingInfo = null;
      setSearchStatus('', '');
    }
  });

  // 输入名称时，若已勾选搜索，则防抖重新搜索
  // 防抖设长一点（900ms），避免连续请求触发百度百科的限流（errno:2）
  let searchDebounce = null;
  $('new-name').addEventListener('input', () => {
    if (!$('search-toggle').checked) return;
    clearTimeout(searchDebounce);
    searchDebounce = setTimeout(runSearch, 900);
  });

  // 删除游戏：打开确认模态框（不用原生 confirm）
  $('btn-delete').addEventListener('click', () => {
    if (!currentGame) return;
    $('del-text').textContent = `确定删除「${currentGame.name}」吗？它的分析笔记也会一起移入回收站，可从回收站恢复。`;
    $('del-modal').classList.remove('hidden');
  });
  $('del-cancel').addEventListener('click', () => $('del-modal').classList.add('hidden'));
  $('del-confirm').addEventListener('click', async () => {
    $('del-modal').classList.add('hidden');
    if (!currentGame) return;
    const id = currentGame.id;
    const res = await window.gl.deleteGame(id);
    if (!res || !res.ok) {
      toast('删除失败：' + ((res && res.error) || '未知错误'));
      return;
    }
    currentGame = null;
    $('detail-info').classList.add('hidden');
    $('detail-empty').classList.remove('hidden');
    $('detail-empty').textContent = '单击一张游戏卡片，这里显示它的基本信息。';
    toast('已移入回收站');
    await refresh();
  });

  // 更换封面
  $('cover-box').addEventListener('click', async () => {
    if (!currentGame) return;
    const res = await window.gl.pickCover(currentGame.id);
    if (res.ok && !res.canceled) {
      const sv = await window.gl.saveGame({ ...currentGame, cover: res.cover });
      if (sv.ok) {
        currentGame = sv.game;
        renderDetailInfo(sv.game);
        renderCards();
      }
    }
  });

  // 进入维度分析
  $('btn-analyze').addEventListener('click', () => {
    if (currentGame) openAnalysis(currentGame.id);
  });

  // 类型：点「编辑」打开弹窗，自己输入；无预设
  $('genre-edit').addEventListener('click', openGenreModal);
  $('genre-done').addEventListener('click', () => $('genre-modal').classList.add('hidden'));
  $('genre-clear').addEventListener('click', () => setGenre(''));
  $('genre-add').addEventListener('click', () => setGenre($('genre-input').value));
  $('genre-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); setGenre($('genre-input').value); }
  });

  // 标签：点「编辑」打开独立弹窗，在弹窗里增删；无预设
  $('tag-edit').addEventListener('click', openTagModal);
  $('tag-modal-done').addEventListener('click', () => $('tag-modal').classList.add('hidden'));
  $('tag-add').addEventListener('click', () => addTag($('tag-input').value, true));
  $('tag-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addTag($('tag-input').value, true); }
  });

  // 安装 / 运行方式：与类型同款的弹窗编辑；无预设
  $('runmode-edit').addEventListener('click', openRunModeModal);
  $('runmode-done').addEventListener('click', () => $('runmode-modal').classList.add('hidden'));
  $('runmode-clear').addEventListener('click', () => setRunMode(''));
  $('runmode-add').addEventListener('click', () => setRunMode($('runmode-input').value));
  $('runmode-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); setRunMode($('runmode-input').value); }
  });

  // 选择游戏启动路径
  $('btn-pick-launch').addEventListener('click', async () => {
    if (!currentGame) return;
    const p = await window.gl.pickLaunchPath();
    if (!p) return;
    const sv = await window.gl.saveGame({ ...currentGame, launchPath: p });
    if (sv.ok) {
      currentGame = sv.game;
      renderDetailInfo(sv.game);
      toast('已设置启动路径');
    }
  });

  // 选择游戏存放目录
  $('btn-pick-dir').addEventListener('click', async () => {
    if (!currentGame) return;
    const p = await window.gl.pickGameDir();
    if (!p) return;
    const sv = await window.gl.saveGame({ ...currentGame, gameDir: p });
    if (sv.ok) {
      currentGame = sv.game;
      renderDetailInfo(sv.game);
      toast('已设置存放目录');
    }
  });

  // 打开游戏存放目录
  $('btn-open-game-dir').addEventListener('click', async () => {
    if (!currentGame) return;
    if (!currentGame.gameDir) return toast('还没有设置游戏存放目录');
    const r = await window.gl.openFolder(currentGame.gameDir);
    if (!r.ok) toast(r.error || '打开失败');
  });

  // 打开启动程序所在文件夹（不是运行游戏）
  $('btn-open-launch-dir').addEventListener('click', async () => {
    if (!currentGame) return;
    if (!currentGame.launchPath) return toast('还没有设置游戏启动路径');
    const r = await window.gl.openFolder(currentGame.launchPath);
    if (!r.ok) toast(r.error || '打开失败');
  });

  // ---- 分析页：保存 / 未保存确认 / 分区导航 ----
  $('btn-back').addEventListener('click', () => requestLeave('library'));
  $('btn-note-save').addEventListener('click', () => saveNote());

  // ---- 生成草稿：复制提示词 → 粘回 AI 回复 → 解析填入 ----
  $('btn-draft').addEventListener('click', openDraftModal);
  $('draft-cancel').addEventListener('click', () => $('draft-modal').classList.add('hidden'));
  $('draft-copy').addEventListener('click', async () => {
    const r = await window.gl.copyText($('draft-prompt').value);
    if (r && r.ok) toast('提示词已复制，发给 AI 后把回复粘到下面');
    else toast('复制失败，请手动选中提示词复制');
  });
  $('draft-apply').addEventListener('click', () => {
    const parsed = parseDraftText($('draft-paste').value);
    if (!parsed.count) { toast('没识别到内容，请确认粘的是按格式输出的回复'); return; }
    applyDraft(parsed);
    $('draft-modal').classList.add('hidden');
  });

  $('leave-stay').addEventListener('click', () => $('leave-modal').classList.add('hidden'));
  $('leave-discard').addEventListener('click', () => {
    $('leave-modal').classList.add('hidden');
    noteDirty = false;
    showPage(pendingLeavePage);
  });
  $('leave-save').addEventListener('click', async () => {
    const ok = await saveNote();
    if (!ok) return; // 保存失败就留在分析页，别丢内容
    $('leave-modal').classList.add('hidden');
    showPage(pendingLeavePage);
  });

  // 文字改动 → 头部提示「有未保存的修改」（事件委托，覆盖所有 textarea）
  $('analysis-body').addEventListener('input', (ev) => {
    if (ev.target && ev.target.tagName === 'TEXTAREA') {
      setSaveState('dirty', '● 有未保存的修改');
    }
  });

  // 分区导航：点击定位；滚动时高亮同步
  document.querySelectorAll('.a-nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      setActiveSection(btn.dataset.target);
      const sec = $(btn.dataset.target);
      if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
  $('analysis-body').addEventListener('scroll', () => {
    const bodyTop = $('analysis-body').getBoundingClientRect().top;
    let cur = 'a-sec-content';
    for (const id of ['a-sec-content', 'a-sec-cg', 'a-sec-design']) {
      const sec = $(id);
      if (sec && sec.getBoundingClientRect().top - bodyTop <= 90) cur = id;
    }
    setActiveSection(cur);
  });

  // ---- 人物 / 地图手牌 ----
  for (const [kind, cfg] of Object.entries(HAND_CONFIG)) {
    $(cfg.prev).addEventListener('click', () => switchCard(kind, -1));
    $(cfg.next).addEventListener('click', () => switchCard(kind, 1));
    $(cfg.add).addEventListener('click', () => addCard(kind));
    $(cfg.del).addEventListener('click', () => deleteCard(kind));
    $(cfg.image).addEventListener('click', () => pickImage(kind));
    $(cfg.name).addEventListener('input', () => syncCardText(kind));
    $(cfg.desc).addEventListener('input', () => syncCardText(kind));
  }

  // ---- CG 预览：改路径 / 恢复默认 / 导入 / 打开文件夹 ----
  $('cg-btn-change').addEventListener('click', async () => {
    if (!currentGame) return;
    const p = await window.gl.pickCgDir();
    if (!p) return;
    const res = await window.gl.setCgDir(currentGame.id, p);
    if (!res.ok) { toast('修改 CG 路径失败：' + (res.error || '未知错误')); return; }
    currentGame = res.game;
    const info = await loadCg(currentGame.id);
    if (info.ok && info.exists) setCgStatus('ok', '✓ 已修改 CG 文件夹：' + info.dir);
  });
  $('cg-btn-default').addEventListener('click', async () => {
    if (!currentGame) return;
    const res = await window.gl.setCgDir(currentGame.id, '');
    if (!res.ok) { toast('恢复默认失败：' + (res.error || '未知错误')); return; }
    currentGame = res.game;
    const info = await loadCg(currentGame.id);
    if (info.ok && info.exists) setCgStatus('ok', '✓ 已恢复默认 CG 文件夹');
  });
  $('cg-btn-import').addEventListener('click', async () => {
    if (!currentGame) return;
    setCgStatus('loading', '⏳ 正在导入 CG 文件…');
    const res = await window.gl.importCg(currentGame.id);
    if (res.canceled) { setCgStatus('', ''); return; }
    if (!res.ok) { setCgStatus('error', '✗ 导入失败：' + (res.error || '未知错误')); return; }
    await loadCg(currentGame.id);
    setCgStatus('ok', '✓ 已导入 ' + res.added + ' 个文件' +
      (res.skipped ? '，跳过 ' + res.skipped + ' 个（格式不支持或复制失败）' : ''));
  });
  $('cg-btn-open').addEventListener('click', async () => {
    if (!currentGame) return;
    const r = await window.gl.openCgDir(currentGame.id);
    if (r && !r.ok) toast('打开文件夹失败：' + (r.error || '未知错误'));
  });

  // ---- CG 大图 / 视频预览 ----
  $('cg-lightbox-close').addEventListener('click', closeCgLightbox);
  $('cg-lightbox-open').addEventListener('click', () => {
    if (lightboxPath) window.gl.openCgFile(lightboxPath);
  });
  $('cg-lightbox').addEventListener('click', (ev) => {
    // 点遮罩空白处关闭，点图片/视频本身不关
    if (ev.target.id === 'cg-lightbox' || ev.target.id === 'cg-lightbox-stage') closeCgLightbox();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !$('cg-lightbox').classList.contains('hidden')) closeCgLightbox();
  });

  // 打开游戏库（数据目录，按钮文字为「打开游戏库」）
  $('btn-open-dir').addEventListener('click', () => window.gl.revealLibrary());
}

init();
