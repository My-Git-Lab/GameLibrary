// ============================================================
// GameLibrary 数据层（v2：一个游戏一个文件夹）
//
// 游戏库/
//   ├── 原神/
//   │   ├── game.json       基本信息 + 标签 + CG 目录设置
//   │   ├── cover.jpg       封面图
//   │   ├── analysis.json   详细分析（主要内容 + 8 个策划维度 + 总结）
//   │   ├── plays.json      游玩记录
//   │   ├── CG/              CG 文件（默认位置，路径可在界面里改）
//   │   └── 图片/            人物 / 地图卡片的配图
//   ├── 鸣潮/ ...
//   └── .trash/             删除的游戏移到这里，可恢复
//
// 设计要点：
// - 以「文件夹」为真相来源：不维护全局索引文件，扫描目录读 game.json。
//   用户在文件管理器里复制/删除文件夹，程序也能感知，不会出现索引不一致。
// - 封面在 game.json 里存相对文件名（cover.jpg），对外返回绝对路径。
//   换电脑时整个「游戏库/」拷走即可，不用重新定位。
// - 新建游戏时 gameDir 默认指向自己的同名文件夹；之后用户改选的目录不会被覆盖。
// - 新建游戏自动建 CG/ 子文件夹，cgDir 默认存相对名 'CG'（换机仍可用）。
//   用户把 CG 路径改到别处时，才存绝对路径。
// - 写盘一律 .tmp 再 rename，避免写一半损坏。
// ============================================================

const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const SCHEMA_VERSION = 2;

// ---- 目录定位 ----
// 新数据根目录「游戏库/」，可用 GL_LIBRARY_DIR 覆盖（隔离测试用）。
function libraryDir() {
  return process.env.GL_LIBRARY_DIR || path.join(__dirname, '游戏库');
}
// 旧数据目录「库/」，仅迁移时读取。GL_LEGACY_DIR 供测试指定副本位置。
function legacyDir() {
  return process.env.GL_LEGACY_DIR || path.join(__dirname, '库');
}
function trashDir() {
  return path.join(libraryDir(), '.trash');
}
function gameDirFor(folder) {
  return path.join(libraryDir(), folder);
}

// ---- 文件名清理 ----
function safeName(name) {
  let cleaned = String(name || '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+|\.+$/g, '')
    .trim();
  // Windows 保留设备名，避免以后拷到 Windows 出问题
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(cleaned)) cleaned = '_' + cleaned;
  return cleaned || '未命名';
}

// ---- 通用读写 ----
async function writeJsonIn(dir, name, data) {
  await fsp.mkdir(dir, { recursive: true });
  const p = path.join(dir, name);
  const tmp = p + '.tmp';
  const out = { ...data, version: SCHEMA_VERSION };
  await fsp.writeFile(tmp, JSON.stringify(out, null, 2) + '\n', 'utf8');
  await fsp.rename(tmp, p);
}

async function readJsonIn(dir, name) {
  try {
    return JSON.parse(await fsp.readFile(path.join(dir, name), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    // 单个文件损坏不拖垮整个游戏库，如实返回空
    console.log('[GameLibrary] 读取 ' + name + ' 失败：' + e.message);
    return null;
  }
}

// 流式复制：本机 fs.copyFile 会 EPERM，必须用流
function copyStream(src, dest) {
  return new Promise((resolve, reject) => {
    const rd = fs.createReadStream(src);
    const wr = fs.createWriteStream(dest);
    rd.on('error', reject);
    wr.on('error', reject);
    wr.on('finish', resolve);
    rd.pipe(wr);
  });
}

// ---- 扫描文件夹（真相来源） ----
// 忽略以 . 开头的目录（.trash 等），只认含 game.json 的文件夹。
async function scanFolders() {
  const root = libraryDir();
  let entries;
  try {
    entries = await fsp.readdir(root, { withFileTypes: true });
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const out = [];
  for (const ent of entries) {
    if (!ent.isDirectory() || ent.name.startsWith('.')) continue;
    const dir = path.join(root, ent.name);
    const stored = await readJsonIn(dir, 'game.json');
    if (!stored || !stored.id) continue;
    out.push({ folder: ent.name, dir, id: String(stored.id), stored });
  }
  return out;
}

// ============================================================
// 旧数据迁移（只跑一次，复制语义，旧「库/」原样保留不删）
// ============================================================
let migrationPromise = null;
function ensureMigrated() {
  if (!migrationPromise) {
    // 迁移失败也要让程序能继续跑（旧目录仍在，用户可手动重来），不能卡死所有 IPC
    migrationPromise = doMigrate().catch(e => {
      console.log('[GameLibrary] 迁移失败（不影响程序启动）：' + e.message);
    });
  }
  return migrationPromise;
}

// 启动引导：先迁移旧数据，再给存量游戏补齐 CG/ 与 cgDir。
// 用独立 Promise 缓存，避免每个 IPC 都重复跑，也避免和 upsertGame 递归死锁。
let readyPromise = null;
function ensureReady() {
  if (!readyPromise) {
    readyPromise = (async () => {
      await ensureMigrated();
      await upgradeExistingGames();
    })().catch(e => {
      console.log('[GameLibrary] 补齐档案结构失败（不影响使用）：' + e.message);
    });
  }
  return readyPromise;
}

async function doMigrate() {
  const root = libraryDir();
  // 迁移标记：只要跑过一次就永不重跑。
  // 否则用户把游戏全删进 .trash 后，程序会误判「新库为空」而把旧数据又复制一遍。
  const marker = path.join(root, '.migrated');
  if (fs.existsSync(marker)) return;

  await fsp.mkdir(root, { recursive: true });
  const writeMarker = (text) => fsp.writeFile(marker, text + ' · ' + new Date().toISOString() + '\n', 'utf8');

  // 新库里已经有游戏了（迁移过或用户在用新结构），只补标记、不动数据
  const existing = await scanFolders();
  if (existing.length) return writeMarker('已有游戏，无需迁移');

  const legacy = legacyDir();
  const oldGamesPath = path.join(legacy, 'games.json');
  if (!fs.existsSync(oldGamesPath)) return writeMarker('全新安装，无旧数据');

  let oldGames;
  try {
    oldGames = JSON.parse(await fsp.readFile(oldGamesPath, 'utf8'));
  } catch (e) {
    console.log('[GameLibrary] 旧 games.json 读取失败，跳过迁移：' + e.message);
    return;
  }
  let oldPlays = { items: [] }, oldNotes = { items: [] };
  try { oldPlays = JSON.parse(await fsp.readFile(path.join(legacy, 'plays.json'), 'utf8')); } catch { /* 没有就不迁 */ }
  try { oldNotes = JSON.parse(await fsp.readFile(path.join(legacy, 'notes.json'), 'utf8')); } catch { /* 同上 */ }

  let count = 0;
  for (const raw of (oldGames.items || [])) {
    const folder = await uniqueFolderName(safeName(raw.name));
    const dir = gameDirFor(folder);
    await fsp.mkdir(dir, { recursive: true });

    // 旧封面是绝对路径，复制进游戏自己的文件夹
    let coverRel = '';
    if (raw.cover && fs.existsSync(String(raw.cover))) {
      const ext = path.extname(String(raw.cover)) || '.jpg';
      const dest = path.join(dir, 'cover' + ext);
      try {
        await copyStream(String(raw.cover), dest);
        coverRel = 'cover' + ext;
      } catch (e) {
        console.log('[GameLibrary] 迁移封面失败：' + e.message);
      }
    }

    // 旧数据 gameDir 为空的，补上默认（指向自己的文件夹）
    const g = normalizeGame({ ...raw, cover: coverRel, gameDir: raw.gameDir || dir });
    await writeJsonIn(dir, 'game.json', toStored(g, dir));

    const plays = (oldPlays.items || []).filter(p => String(p.gameId) === String(g.id));
    if (plays.length) await writeJsonIn(dir, 'plays.json', { items: plays.map(normalizePlay) });

    const note = (oldNotes.items || []).find(n => String(n.gameId) === String(g.id));
    if (note) await writeJsonIn(dir, 'analysis.json', normalizeNote(note));

    await ensureGameFiles(dir, g.id);
    count++;
  }
  await writeMarker(`迁移完成，共 ${count} 个游戏（旧「库/」保留未删）`);
  console.log(`[GameLibrary] 已从旧「库/」迁移 ${count} 个游戏到「游戏库/」，旧目录保留未删`);
}

async function uniqueFolderName(base) {
  const root = libraryDir();
  let candidate = base, i = 2;
  while (fs.existsSync(path.join(root, candidate))) {
    candidate = base + '-' + i;
    i++;
  }
  return candidate;
}

// 新建/迁移时把档案结构建齐（封面要等有图才有）：
// game.json / analysis.json / plays.json / CG/ / 图片/。
// 用户打开文件夹就能看到完整档案，而不是空荡荡一个 game.json。
// 图片/ 放人物、地图卡片自己配的图，和游戏原始素材 CG/ 分开。
async function ensureGameFiles(dir, gameId) {
  await fsp.mkdir(path.join(dir, 'CG'), { recursive: true });
  await fsp.mkdir(path.join(dir, '图片'), { recursive: true });
  if (!(await readJsonIn(dir, 'plays.json'))) {
    await writeJsonIn(dir, 'plays.json', { items: [] });
  }
  if (!(await readJsonIn(dir, 'analysis.json'))) {
    await writeJsonIn(dir, 'analysis.json', normalizeNote({ gameId }));
  }
}

// 存量游戏补齐新结构（CG/、图片/ 目录 + cgDir 字段）。
// 每次进程启动跑一次，幂等：已补齐的不会重写文件。
async function upgradeExistingGames() {
  for (const f of await scanFolders()) {
    await ensureGameFiles(f.dir, f.id);
    if (!f.stored.cgDir) {
      await writeJsonIn(f.dir, 'game.json', { ...f.stored, cgDir: 'CG' });
    }
  }
}

// ============================================================
// 游戏档案 game.json
// ============================================================

const GAME_STATUS = ['未开始', '进行中', '通关', '弃坑', '白金'];
const GAME_GENRES = ['动作', '角色扮演', '策略', '冒险', '射击', '竞速', '体育', '模拟', '解谜', '独立', '多人', '其他'];

function newGameId() {
  return 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function normalizeGame(g) {
  return {
    id: g.id || newGameId(),
    name: String(g.name || '未命名'),
    platform: String(g.platform || ''),
    genre: String(g.genre || ''),
    developer: String(g.developer || ''),
    year: g.year ? Number(g.year) : null,
    status: GAME_STATUS.includes(g.status) ? g.status : '未开始',
    runMode: String(g.runMode || ''),
    comment: String(g.comment || ''),
    cover: String(g.cover || ''),
    tags: Array.isArray(g.tags) ? [...new Set(g.tags.map(t => String(t).trim()).filter(Boolean))] : [],
    launchPath: String(g.launchPath || ''),
    gameDir: String(g.gameDir || ''),
    cgDir: String(g.cgDir || ''),
    createdAt: g.createdAt || Date.now(),
    updatedAt: Date.now()
  };
}

const GAME_DEFAULTS = {
  id: '', name: '未命名', platform: '', genre: '', developer: '', year: null,
  status: '未开始', runMode: '', comment: '', cover: '', tags: [],
  launchPath: '', gameDir: '', cgDir: '', createdAt: 0, updatedAt: 0
};

// 安装 / 运行方式的常见选项（界面上做可编辑下拉，用户也能自己输入）
const RUN_MODE_PRESETS = ['直接运行', '转区运行', '汉化硬盘版', '整合版', '模拟器', '云游戏', '其它'];

// 存盘：文件夹内的绝对路径 -> 相对路径（封面、CG 目录都这样处理）
// 只有落在游戏文件夹里的路径才转相对；指向别处的路径原样保留。
function toStored(game, dir) {
  const g = normalizeGame(game);
  const inside = p => p && path.isAbsolute(p) && p.startsWith(dir + path.sep);
  const cover = inside(g.cover) ? path.relative(dir, g.cover) : g.cover;
  const cgDir = inside(g.cgDir) ? path.relative(dir, g.cgDir) : g.cgDir;
  return { ...g, cover, cgDir };
}

// 对外：相对路径 -> 绝对路径（界面 <img src="file://..."> 需要）
// cgDir 没填时兜底到默认的 <游戏文件夹>/CG，界面不用自己拼路径。
function toPublic(stored, dir) {
  const g = { ...GAME_DEFAULTS, ...stored };
  delete g.version;
  delete g.rating;   // v0.1.1：评分字段已被「安装/运行方式」取代
  if (g.cover) {
    g.cover = path.isAbsolute(g.cover) ? g.cover : path.join(dir, g.cover);
  }
  if (g.cgDir) {
    g.cgDir = path.isAbsolute(g.cgDir) ? g.cgDir : path.join(dir, g.cgDir);
  } else {
    g.cgDir = path.join(dir, 'CG');
  }
  // 换机兼容：档案里可能留着上一台电脑的绝对路径（/media/... 或 D:\...）。
  // 这些路径在新机器上点不开，只在读取这一层回落到本游戏自己的文件夹；
  // 不改写 game.json，拷回原机或插回原硬盘后会自动恢复原值。
  if (g.gameDir && path.isAbsolute(g.gameDir) && !fs.existsSync(g.gameDir)) g.gameDir = dir;
  if (g.cgDir && path.isAbsolute(g.cgDir) && !fs.existsSync(g.cgDir)) g.cgDir = path.join(dir, 'CG');
  if (g.launchPath && path.isAbsolute(g.launchPath) && !fs.existsSync(g.launchPath)) g.launchPath = '';
  if (!Array.isArray(g.tags)) g.tags = [];
  return g;
}

async function listGames() {
  await ensureReady();
  const folders = await scanFolders();
  return folders.map(f => toPublic(f.stored, f.dir));
}

async function getGame(id) {
  await ensureReady();
  const f = (await scanFolders()).find(x => x.id === String(id || ''));
  return f ? toPublic(f.stored, f.dir) : null;
}

async function upsertGame(input) {
  await ensureReady();
  const folders = await scanFolders();
  const id = input.id || newGameId();
  const entry = folders.find(x => x.id === id);

  let dir;
  if (entry) {
    dir = entry.dir; // 文件夹名创建时定下，之后改名只更新 game.json，不自动重命名目录
  } else {
    const folder = await uniqueFolderName(safeName(input.name));
    dir = gameDirFor(folder);
    await fsp.mkdir(dir, { recursive: true });
  }

  const ng = normalizeGame({ ...input, id });
  // 仅新建时给 gameDir / cgDir 填默认值；已有游戏尊重传入值（用户手动改选的目录不覆盖）
  if (!entry && !ng.gameDir) ng.gameDir = dir;
  if (!entry && !ng.cgDir) ng.cgDir = path.join(dir, 'CG');
  const stored = toStored(ng, dir);
  await writeJsonIn(dir, 'game.json', stored);
  if (!entry) await ensureGameFiles(dir, id); // 新游戏建齐档案四件套
  return toPublic(stored, dir);
}

async function deleteGame(id) {
  await ensureReady();
  const entry = (await scanFolders()).find(x => x.id === String(id || ''));
  if (!entry) return 0;
  // 整个文件夹移到 .trash，可恢复；不做 rm，避免不可逆丢失
  await fsp.mkdir(trashDir(), { recursive: true });
  const dest = path.join(trashDir(), entry.folder + '-' + Date.now());
  await fsp.rename(entry.dir, dest);
  return 1;
}

// ============================================================
// 游玩记录 plays.json（存在各自的游戏文件夹里）
// ============================================================

function newPlayId() {
  return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function normalizePlay(p) {
  return {
    id: p.id || newPlayId(),
    gameId: String(p.gameId || ''),
    date: String(p.date || ''),
    hours: p.hours ? Math.max(0, Number(p.hours)) : 0,
    platform: String(p.platform || ''),
    progress: String(p.progress || ''),
    note: String(p.note || ''),
    createdAt: p.createdAt || Date.now()
  };
}

async function listPlays(gameId) {
  await ensureReady();
  let folders = await scanFolders();
  if (gameId) folders = folders.filter(x => x.id === String(gameId));
  const items = [];
  for (const f of folders) {
    const data = await readJsonIn(f.dir, 'plays.json');
    if (data && Array.isArray(data.items)) items.push(...data.items.map(normalizePlay));
  }
  const filtered = gameId ? items.filter(x => x.gameId === String(gameId)) : items;
  filtered.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  return filtered;
}

async function upsertPlay(play) {
  await ensureReady();
  const np = normalizePlay(play);
  const f = (await scanFolders()).find(x => x.id === np.gameId);
  if (!f) throw new Error('找不到这个游戏，无法保存游玩记录');
  const data = await readJsonIn(f.dir, 'plays.json');
  const items = data && Array.isArray(data.items) ? data.items.map(normalizePlay) : [];
  const idx = items.findIndex(x => x.id === np.id);
  if (idx >= 0) items[idx] = np; else items.push(np);
  await writeJsonIn(f.dir, 'plays.json', { items });
  return np;
}

async function deletePlay(id) {
  await ensureReady();
  let removed = 0;
  for (const f of await scanFolders()) {
    const data = await readJsonIn(f.dir, 'plays.json');
    if (!data || !Array.isArray(data.items)) continue;
    const items = data.items.map(normalizePlay);
    const next = items.filter(x => x.id !== String(id));
    if (next.length !== items.length) {
      await writeJsonIn(f.dir, 'plays.json', { items: next });
      removed += items.length - next.length;
    }
  }
  return removed;
}

async function deletePlaysByGame() { return 0; } // 删游戏时整文件夹移走，无需单独处理

// ============================================================
// 分析笔记 analysis.json（存在各自的游戏文件夹里）
// ============================================================

// 主要内容：这款游戏里「有什么」——人物、地图、玩法、剧情等。
// 人物 / 地图现在是「图片 + 文字」的卡片数组；旧版只有纯文本，读时自动转成一张卡。
const CONTENT_FIELDS = {
  characterCards: '人物卡片（图片 + 文字）',
  mapCards: '地图卡片（图片 + 文字）',
  characters: '人物（旧版纯文本，兼容用）',
  maps: '地图（旧版纯文本，兼容用）',
  contentGameplay: '玩法内容',
  story: '剧情 / 世界观',
  contentOther: '其它内容'
};

// 策划维度：从产品 / 策划角度分析「为什么这么设计」（原有 8 个维度，保持不变）
const NOTE_FIELDS = {
  loop: '核心玩法循环',
  goal: '目标与成就感',
  monetize: '付费 / 商业化',
  level: '关卡与难度曲线',
  growth: '数值成长',
  art: '美术 / 音乐 / 叙事',
  pros: '优点',
  cons: '缺点'
};

// 文本字段明确列出，不从 CONTENT_FIELDS 推导：卡片是对象数组，不能 String() 化。
const NOTE_TEXT_FIELDS = [
  'characters', 'maps',
  'contentGameplay', 'story', 'contentOther',
  ...Object.keys(NOTE_FIELDS),
  'summary'
];
const NOTE_CARD_FIELDS = ['characterCards', 'mapCards'];

function newCardId() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function normalizeCards(v) {
  if (!Array.isArray(v)) return [];
  return v.map((c, i) => ({
    id: String((c && c.id) || (newCardId() + i)),
    name: String((c && c.name) || ''),
    image: String((c && c.image) || ''),
    desc: String((c && c.desc) || '')
  }));
}

// 全量保留原始字段再覆盖标准字段：以后新增维度不会在读回时被白名单丢掉。
function normalizeNote(n) {
  const src = n && typeof n === 'object' ? n : {};
  const out = { ...src, gameId: String(src.gameId || '') };
  delete out.version; // version 由 writeJsonIn 统一写
  for (const k of NOTE_TEXT_FIELDS) out[k] = String(src[k] ?? '');
  for (const k of NOTE_CARD_FIELDS) out[k] = normalizeCards(src[k]);
  out.aiDraft = !!src.aiDraft;
  out.updatedAt = src.updatedAt || Date.now();
  return out;
}

// 卡片图片：盘上存相对游戏文件夹的路径（如 图片/char-xxx.png），对外给绝对路径
function cardsToPublic(cards, dir) {
  return normalizeCards(cards).map(c => ({
    ...c,
    image: c.image ? (path.isAbsolute(c.image) ? c.image : path.join(dir, c.image)) : ''
  }));
}
function cardsToStored(cards, dir) {
  return normalizeCards(cards).map(c => {
    let image = c.image;
    if (image && path.isAbsolute(image) && image.startsWith(dir + path.sep)) {
      image = path.relative(dir, image);
    }
    return { ...c, image };
  });
}

async function getNote(gameId) {
  await ensureReady();
  const f = (await scanFolders()).find(x => x.id === String(gameId || ''));
  if (!f) return null;
  const data = await readJsonIn(f.dir, 'analysis.json');
  if (!data) return null;
  const n = normalizeNote(data);
  n.characterCards = cardsToPublic(data.characterCards, f.dir);
  n.mapCards = cardsToPublic(data.mapCards, f.dir);

  // 旧版只有 characters / maps 纯文本：在内存里转成一张卡，旧内容一个字不丢。
  // 用户保存过新结构后卡片数组非空，这条就不会再触发。
  if (!n.characterCards.length && n.characters) {
    n.characterCards = [{ id: 'legacy-char', name: '人物 1', image: '', desc: n.characters }];
  }
  if (!n.mapCards.length && n.maps) {
    n.mapCards = [{ id: 'legacy-map', name: '地图 1', image: '', desc: n.maps }];
  }
  return n;
}

async function saveNote(note) {
  await ensureReady();
  const nn = normalizeNote(note);
  const f = (await scanFolders()).find(x => x.id === nn.gameId);
  if (!f) throw new Error('找不到这个游戏，无法保存分析');
  nn.characterCards = cardsToStored(note.characterCards, f.dir);
  nn.mapCards = cardsToStored(note.mapCards, f.dir);

  // 同步回旧文本字段（一行一张卡）：旧版本程序打开也能看到内容
  nn.characters = nn.characterCards.map(c => [c.name, c.desc].filter(Boolean).join('：')).filter(Boolean).join('\n');
  nn.maps = nn.mapCards.map(c => [c.name, c.desc].filter(Boolean).join('：')).filter(Boolean).join('\n');

  await writeJsonIn(f.dir, 'analysis.json', nn);
  return await getNote(nn.gameId); // 对外仍是绝对路径，界面可直接使用
}

async function deleteNotesByGame() { return 0; } // 同上

// ============================================================
// 封面图：一律存进该游戏自己的文件夹，文件名 cover.<ext>
// ============================================================

async function clearOldCovers(dir) {
  try {
    const files = await fsp.readdir(dir);
    for (const f of files) {
      if (/^cover\.[a-z0-9]+$/i.test(f)) {
        try { await fsp.unlink(path.join(dir, f)); } catch { /* 忽略 */ }
      }
    }
  } catch { /* 目录还没建好 */ }
}

async function findEntry(gameId) {
  await ensureReady();
  return (await scanFolders()).find(x => x.id === String(gameId || '')) || null;
}

async function importCover(srcPath, gameId) {
  if (!srcPath) return { ok: true, cover: '' };
  const f = await findEntry(gameId);
  if (!f) return { ok: false, error: '找不到这个游戏' };
  const ext = path.extname(srcPath).toLowerCase() || '.png';
  await clearOldCovers(f.dir);
  const dest = path.join(f.dir, 'cover' + ext);
  await copyStream(srcPath, dest);
  return { ok: true, cover: dest };
}

// 给联网下载封面用：返回该游戏文件夹内的目标路径
async function coverPathFor(gameId, ext) {
  const f = await findEntry(gameId);
  if (!f) return null;
  await clearOldCovers(f.dir);
  return { dir: f.dir, dest: path.join(f.dir, 'cover' + (ext || '.jpg')) };
}

// ============================================================
// CG 预览
// 默认目录是 <游戏文件夹>/CG/，用户可改到任意其它目录。
// game.json 里：默认存相对名 'CG'（换机拷走仍能用），自定义存绝对路径。
// ============================================================

const CG_IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'];
const CG_VIDEO_EXT = ['.mp4', '.webm', '.mkv', '.mov', '.avi', '.m4v'];
const CG_EXTS = [...CG_IMAGE_EXT, ...CG_VIDEO_EXT];

// 由 game.json 的 cgDir 算出实际目录；空值兜底到默认 CG/
function resolveCgDir(stored, dir) {
  const raw = String((stored && stored.cgDir) || '');
  if (!raw) return path.join(dir, 'CG');
  return path.isAbsolute(raw) ? raw : path.join(dir, raw);
}

async function cgInfoFor(gameId) {
  const f = await findEntry(gameId);
  if (!f) return null;
  const defaultDir = path.join(f.dir, 'CG');
  return { entry: f, dir: resolveCgDir(f.stored, f.dir), defaultDir };
}

async function listCgFiles(gameId) {
  const info = await cgInfoFor(gameId);
  if (!info) return { ok: false, error: '找不到这个游戏' };
  const dir = info.dir;
  let entries;
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (e) {
    // 目录被移动/删除时不要报错崩掉分析页，如实告诉界面「目录不存在」
    return { ok: true, files: [], dir, exists: false, error: e.message };
  }
  const files = [];
  for (const ent of entries) {
    if (!ent.isFile() || ent.name.startsWith('.')) continue;
    const ext = path.extname(ent.name).toLowerCase();
    if (!CG_EXTS.includes(ext)) continue;
    const full = path.join(dir, ent.name);
    let size = 0, mtime = 0;
    try { const st = await fsp.stat(full); size = st.size; mtime = st.mtimeMs; }
    catch { /* 文件刚好被移走，忽略 */ }
    files.push({
      name: ent.name,
      path: full,
      kind: CG_IMAGE_EXT.includes(ext) ? 'image' : 'video',
      size,
      mtime
    });
  }
  files.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));
  return {
    ok: true, files, dir, exists: true,
    isDefault: path.resolve(dir) === path.resolve(info.defaultDir)
  };
}

// 修改 CG 路径；传空串 = 恢复默认 <游戏文件夹>/CG/
async function setCgDir(gameId, dirPath) {
  const f = await findEntry(gameId);
  if (!f) return null;
  const def = path.join(f.dir, 'CG');
  const target = String(dirPath || '').trim();
  const value = (!target || path.resolve(target) === path.resolve(def)) ? 'CG' : target;
  await fsp.mkdir(def, { recursive: true }); // 默认 CG/ 始终保留，随时可切回
  const stored = toStored({ ...f.stored, cgDir: value }, f.dir);
  await writeJsonIn(f.dir, 'game.json', stored);
  return toPublic(stored, f.dir);
}

// 导入 CG 文件（复制，不动原文件）；重名自动加 -2，绝不覆盖
async function importCgFiles(gameId, srcPaths) {
  const info = await cgInfoFor(gameId);
  if (!info) return { ok: false, error: '找不到这个游戏' };
  await fsp.mkdir(info.dir, { recursive: true });
  let added = 0, skipped = 0;
  for (const src of (srcPaths || [])) {
    const s = String(src || '');
    const ext = path.extname(s).toLowerCase();
    if (!CG_EXTS.includes(ext)) { skipped++; continue; }
    const base = path.basename(s);
    let dest = path.join(info.dir, base);
    let i = 2;
    while (fs.existsSync(dest)) {
      dest = path.join(info.dir, path.basename(base, ext) + '-' + i + ext);
      i++;
    }
    try { await copyStream(s, dest); added++; }
    catch (e) {
      console.log('[GameLibrary] 导入 CG 失败：' + e.message);
      skipped++;
    }
  }
  return { ok: true, added, skipped, dir: info.dir };
}

// ============================================================
// 人物 / 地图卡片的图片
// 一律复制到游戏文件夹内的 图片/ 子文件夹，不动用户原文件。
// 和 CG/ 分开：CG 是游戏原始素材，图片/ 是自己整理的分析配图。
// ============================================================
const CARD_IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif'];

async function importCardImage(gameId, kind, srcPath) {
  const f = await findEntry(gameId);
  if (!f) return { ok: false, error: '找不到这个游戏' };
  if (!srcPath) return { ok: true, image: '' };
  const ext = path.extname(String(srcPath)).toLowerCase();
  if (!CARD_IMAGE_EXT.includes(ext)) return { ok: false, error: '不支持的图片格式' };
  const assetsDir = path.join(f.dir, '图片');
  await fsp.mkdir(assetsDir, { recursive: true });
  const prefix = kind === 'mapCards' ? 'map' : 'char';
  const name = prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5) + ext;
  const dest = path.join(assetsDir, name);
  await copyStream(String(srcPath), dest);
  // 返回绝对路径给界面直接显示；保存分析时会自动压回相对路径
  return { ok: true, image: dest, rel: path.join('图片', name) };
}

module.exports = {
  SCHEMA_VERSION,
  GAME_STATUS,
  GAME_GENRES,
  RUN_MODE_PRESETS,
  NOTE_FIELDS,
  CONTENT_FIELDS,
  NOTE_CARD_FIELDS,
  CG_EXTS,
  CARD_IMAGE_EXT,
  libraryDir,
  legacyDir,
  safeName,
  listGames,
  getGame,
  upsertGame,
  deleteGame,
  listPlays,
  upsertPlay,
  deletePlay,
  getNote,
  saveNote,
  importCover,
  coverPathFor,
  listCgFiles,
  setCgDir,
  importCgFiles,
  importCardImage
};
