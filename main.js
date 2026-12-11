// ============================================================
// GameLibrary 主进程
// 负责：窗口、中文输入法、IPC 转发。所有数据读写都在 library-store.js，
// 主进程只转发，不另写一份数据契约，免得两边对不上。
// ============================================================

const { app, BrowserWindow, ipcMain, dialog, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs').promises;
const fss = require('fs');
const { spawn } = require('child_process');
const https = require('https');
const store = require('./library-store');

// ================= 中文输入法（IME）支持 =================
// 照搬 file-manager / mv-workflow 的做法：本机是 Wayland 会话 + fcitx4（搜狗），
// fcitx 的 XIM 服务只挂在 X11 通道上，Electron 跑原生 Wayland 时接不上输入法。
// 检测到 Wayland 且存在 X11 通道时强制走 X11。
// 开关：GL_OZONE=wayland 回到 Wayland；GL_OZONE=x11 强制 X11。
function applyImePlatform() {
  if (process.platform !== 'linux') {
    console.log('[IME] 平台=' + process.platform + '，使用系统输入法（无需额外设置）');
    return;
  }
  try {
    const forced = (process.env.GL_OZONE || process.env.FM_OZONE || '').trim().toLowerCase();
    const isWaylandSession = (process.env.XDG_SESSION_TYPE || '') === 'wayland'
      || (process.env.WAYLAND_DISPLAY || '') !== '';
    let useX11;
    if (forced === 'x11') useX11 = true;
    else if (forced === 'wayland') useX11 = false;
    else useX11 = isWaylandSession && !!process.env.DISPLAY;

    if (useX11) {
      app.commandLine.appendSwitch('ozone-platform', 'x11');
      process.env.XMODIFIERS = process.env.XMODIFIERS || '@im=fcitx';
      process.env.GTK_IM_MODULE = process.env.GTK_IM_MODULE || 'fcitx';
      process.env.QT_IM_MODULE = process.env.QT_IM_MODULE || 'fcitx';
    }
    console.log('[IME] 会话=' + (isWaylandSession ? 'wayland' : 'x11') +
      '，X11 通道=' + (process.env.DISPLAY ? '有' : '无') +
      '，本次使用=' + (useX11 ? 'x11(接 XIM 输入法)' : 'wayland') +
      (forced ? '（由 GL_OZONE 指定）' : ''));
  } catch (e) {
    console.log('[IME] 平台设置失败：' + e.message);
  }
}
applyImePlatform();

// ================= IPC：应用信息 =================
ipcMain.handle('app:info', () => ({
  version: app.getVersion(),
  name: 'GameLibrary',
  platform: process.platform,
  library: store.libraryDir(),
  schemaVersion: store.SCHEMA_VERSION,
  statuses: store.GAME_STATUS,
  genres: store.GAME_GENRES,
  noteFields: store.NOTE_FIELDS,
  contentFields: store.CONTENT_FIELDS
}));

// ================= IPC：游戏档案 =================
ipcMain.handle('game:list', async () => {
  try { return { ok: true, games: await store.listGames() }; }
  catch (e) { return { ok: false, error: e.message }; }
});
ipcMain.handle('game:get', async (e, id) => {
  try { return { ok: true, game: await store.getGame(String(id || '')) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('game:save', async (e, game = {}) => {
  try { return { ok: true, game: await store.upsertGame(game) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('game:delete', async (e, id) => {
  try { return { ok: true, removed: await store.deleteGame(String(id || '')) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ================= IPC：游玩记录 =================
ipcMain.handle('play:list', async (e, gameId) => {
  try { return { ok: true, plays: await store.listPlays(String(gameId || '')) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('play:save', async (e, play = {}) => {
  try { return { ok: true, play: await store.upsertPlay(play) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('play:delete', async (e, id) => {
  try { return { ok: true, removed: await store.deletePlay(String(id || '')) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ================= IPC：分析笔记 =================
ipcMain.handle('note:get', async (e, gameId) => {
  try { return { ok: true, note: await store.getNote(String(gameId || '')) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('note:save', async (e, note = {}) => {
  try { return { ok: true, note: await store.saveNote(note) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// ================= IPC：封面图 =================
ipcMain.handle('cover:pick', async (e, gameId) => {
  try {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: '选择封面图',
      properties: ['openFile'],
      filters: [
        { name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths.length) return { ok: true, canceled: true };
    const res = await store.importCover(r.filePaths[0], String(gameId || ''));
    return res;
  } catch (err) { return { ok: false, error: err.message }; }
});

// 从 URL 下载封面（联网搜索选中的封面），保存到该游戏自己的文件夹
function downloadFromUrl(url, destPath) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'GameLibrary/0.1' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        // 跟随重定向
        downloadFromUrl(res.headers.location, destPath).then(resolve).catch(reject);
        res.resume();
        return;
      }
      if (res.statusCode !== 200) { reject(new Error('下载封面失败（HTTP ' + res.statusCode + '）')); res.resume(); return; }
      const ws = fss.createWriteStream(destPath);
      res.pipe(ws);
      ws.on('finish', () => ws.close(() => resolve(destPath)));
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(); reject(new Error('下载封面超时')); });
  });
}

ipcMain.handle('game:downloadCover', async (e, gameId, url) => {
  try {
    const g = await store.getGame(String(gameId || ''));
    if (!g) return { ok: false, error: '找不到这个游戏' };
    if (!url) return { ok: false, error: '没有封面地址' };
    const target = await store.coverPathFor(g.id, '.jpg');
    if (!target) return { ok: false, error: '找不到这个游戏的文件夹' };
    await downloadFromUrl(String(url), target.dest);
    const updated = await store.upsertGame({ ...g, cover: target.dest });
    return { ok: true, cover: updated.cover };
  } catch (err) { return { ok: false, error: err.message }; }
});

// ================= IPC：打开数据目录 / 复制文本 =================
ipcMain.handle('app:revealLibrary', async () => {
  try {
    await fs.mkdir(store.libraryDir(), { recursive: true });
    const r = await shell.openPath(store.libraryDir());
    return r ? { error: r } : { ok: true };
  } catch (e) { return { error: e.message }; }
});
ipcMain.handle('app:copyText', (e, text) => {
  try { clipboard.writeText(String(text ?? '')); return { ok: true }; }
  catch (err) { return { error: err.message }; }
});

// ================= 启动 / 终止游戏 =================
// 记录已启动的游戏进程（按 gameId 关联），终止时按 id 找进程杀掉。
const runningProcs = new Map();

ipcMain.handle('game:launch', async (e, id) => {
  try {
    const g = await store.getGame(String(id || ''));
    if (!g) return { ok: false, error: '找不到这个游戏' };
    if (!g.launchPath) return { ok: false, error: '还没有设置「游戏启动路径」' };
    if (!fss.existsSync(g.launchPath)) return { ok: false, error: '启动路径不存在：' + g.launchPath };

    // 已在运行则先提示，不重复启动
    if (runningProcs.has(g.id)) return { ok: false, error: '这个游戏已经在运行中了' };

    // cwd 用启动程序所在目录：与 Windows 双击 exe 的默认行为一致。
    // 游戏引擎（Godot/Unity/Ren'Py 等）多按 cwd 解析相对路径资源，
    // 若用「存放目录」当 cwd，exe 在子目录时就会找不到 pck/字体/素材。
    const child = spawn(g.launchPath, [], {
      cwd: path.dirname(g.launchPath),
      detached: true,
      stdio: 'ignore'
    });
    child.unref(); // 让游戏进程脱离 Electron 独立运行
    runningProcs.set(g.id, child);
    child.on('exit', () => runningProcs.delete(g.id));
    child.on('error', (err) => { runningProcs.delete(g.id); });
    return { ok: true, pid: child.pid };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('game:terminate', async (e, id) => {
  try {
    const g = await store.getGame(String(id || ''));
    if (!g) return { ok: false, error: '找不到这个游戏' };
    const child = runningProcs.get(g.id);
    if (!child) return { ok: false, error: '这个游戏当前没有在运行（或不是由本程序启动的）' };
    try {
      if (process.platform === 'win32') {
        // Windows 没有「负 PID 进程组」：用 taskkill /T 连子进程一起结束
        const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        killer.on('error', () => { try { child.kill(); } catch { /* 已退出 */ } });
      } else {
        // Linux / macOS：终止整个进程组，确保游戏及其子进程都被结束
        process.kill(-child.pid, 'SIGTERM');
      }
    } catch {
      try { child.kill(); } catch { /* 已退出 */ }
    }
    runningProcs.delete(g.id);
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

// ================= 选择启动路径 / 存放目录 =================
ipcMain.handle('game:pickLaunchPath', async (e) => {
  try {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: '选择游戏启动程序',
      properties: ['openFile'],
      filters: [
        { name: '可执行程序', extensions: ['exe', 'sh', 'appimage', 'desktop', 'bat', 'cmd', 'bin', ''] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    return r.canceled ? null : r.filePaths[0];
  } catch { return null; }
});

ipcMain.handle('game:pickGameDir', async (e) => {
  try {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: '选择游戏存放目录',
      properties: ['openDirectory']
    });
    return r.canceled ? null : r.filePaths[0];
  } catch { return null; }
});

// ================= CG 预览 =================
// 文件列举与复制都在数据层；主进程只负责弹系统对话框、打开文件夹/原文件。
ipcMain.handle('cg:list', async (e, gameId) => {
  try { return await store.listCgFiles(String(gameId || '')); }
  catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('cg:pickDir', async (e) => {
  try {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: '选择 CG 文件夹',
      properties: ['openDirectory']
    });
    return r.canceled ? null : r.filePaths[0];
  } catch { return null; }
});

ipcMain.handle('cg:setDir', async (e, gameId, dirPath) => {
  try {
    const game = await store.setCgDir(String(gameId || ''), dirPath);
    return game ? { ok: true, game } : { ok: false, error: '找不到这个游戏' };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('cg:import', async (e, gameId) => {
  try {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: '选择要导入的 CG 文件（可多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '图片和视频', extensions: store.CG_EXTS.map(x => x.slice(1)) },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths.length) return { ok: true, canceled: true };
    return await store.importCgFiles(String(gameId || ''), r.filePaths);
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('cg:openDir', async (e, gameId) => {
  try {
    const info = await store.listCgFiles(String(gameId || ''));
    if (!info.ok) return info;
    await fs.mkdir(info.dir, { recursive: true });
    const r = await shell.openPath(info.dir);
    return r ? { ok: false, error: r } : { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('cg:openFile', async (e, filePath) => {
  try {
    const r = await shell.openPath(String(filePath || ''));
    return r ? { ok: false, error: r } : { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

// 打开文件夹（详情面板「打开目录」按钮）：传目录则打开该目录，传文件则打开其所在文件夹。
// 只调用系统文件管理器，不运行其中的程序。
ipcMain.handle('app:openFolder', async (e, target) => {
  try {
    const p = String(target || '');
    if (!p) return { ok: false, error: '路径为空' };
    if (!fss.existsSync(p)) return { ok: false, error: '路径不存在：' + p };
    let dir = p;
    try { if (fss.statSync(p).isFile()) dir = path.dirname(p); } catch (_) { /* 保持原路径 */ }
    const r = await shell.openPath(dir);
    return r ? { ok: false, error: r } : { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

// ================= 人物 / 地图卡片配图 =================
// 复制到游戏文件夹内的 图片/ 子目录，不动用户原文件。
ipcMain.handle('card:pickImage', async (e, gameId, kind) => {
  try {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: '选择卡片图片',
      properties: ['openFile'],
      filters: [
        { name: '图片', extensions: store.CARD_IMAGE_EXT.map(x => x.slice(1)) },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (r.canceled || !r.filePaths.length) return { ok: true, canceled: true };
    return await store.importCardImage(
      String(gameId || ''), String(kind || 'characterCards'), r.filePaths[0]
    );
  } catch (err) { return { ok: false, error: err.message }; }
});

// ================= Steam 联网搜索（免 key，仅 PC 游戏） =================
// 调 Steam 商店 storesearch 接口，返回候选列表（appid + 名称 + 缩略图）。
// 注意：Steam 没有 CORS 头，必须由主进程用 Node 的 https 请求，不能在渲染层 fetch。
// locale 用 schinese（简体中文）：中文游戏名能直接搜到并返回中文名（实测「巫师3」「赛博朋克」均可用）。

function steamSearch(query, locale, cc) {
  return new Promise((resolve) => {
    const url = 'https://store.steampowered.com/api/storesearch/?term=' +
      encodeURIComponent(query) + '&l=' + locale + '&cc=' + cc;
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (GameLibrary)' } }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const items = (json.items || []).slice(0, 8).map(it => ({
            appid: it.id,
            name: it.name,
            image: it.tiny_image || ''
          }));
          resolve({ ok: true, items });
        } catch {
          resolve({ ok: false, error: 'Steam 返回数据解析失败' });
        }
      });
    });
    req.on('error', () => resolve({ ok: false, error: '无法连接 Steam（请检查网络）' }));
    req.setTimeout(9000, () => { req.destroy(); resolve({ ok: false, error: 'Steam 请求超时' }); });
  });
}

ipcMain.handle('game:search', async (e, query) => {
  const q = String(query || '').trim();
  if (!q) return { ok: false, error: '请输入游戏名称' };

  // 1. 先用简体中文搜 Steam（中文游戏名直接命中，返回中文名）
  const first = await steamSearch(q, 'schinese', 'CN');
  if (first.ok && first.items && first.items.length) return first;

  const hasCjk = /[\u4e00-\u9fff]/.test(q);

  // 2. 英文关键词 → 直接搜 Steam 英文库
  if (!hasCjk) {
    const en = await steamSearch(q, 'english', 'US');
    if (en.ok && en.items && en.items.length) return en;
  }

  // 3. 中文关键词 Steam 搜不到 → 直接进百度百科兜底
  //   （英文库搜中文词基本无效，不必白等一次请求）
  if (hasCjk) {
    const baike = await baiduBaikeSearch(q);
    if (baike.ok && baike.items && baike.items.length) {
      return { ...baike, source: 'baike' };
    }
    // 百度百科被限流（errno:2）时，把错误透传给前端，别让用户误以为是「没找到」
    if (baike.limited) {
      return { ok: false, error: baike.error };
    }
  }

  // 都搜不到
  return { ok: true, items: [], noResult: true };
});

// ================= 百度百科兜底搜索（中文维基不可直连时的替代） =================
// 百度百科词条卡接口：中文关键词命中率高，返回名称、封面、描述。
// 用于 Steam 搜不到的中文译名（如「荒野大镖客」→ Red Dead Redemption 2）。

// 把百度百科的类型描述映射到 GameLibrary 的类型枚举
function mapBaikeGenre(genreText) {
  const g = String(genreText || '');
  if (/角色扮演|RPG/i.test(g)) return '角色扮演';
  if (/策略|战棋/.test(g)) return '策略';
  if (/射击|FPS|TPS/i.test(g)) return '射击';
  if (/竞速|赛车/.test(g)) return '竞速';
  if (/体育|球|足球|篮球/.test(g)) return '体育';
  if (/模拟|经营/.test(g)) return '模拟';
  if (/解谜|益智/.test(g)) return '解谜';
  if (/多人|在线|网游|MOBA/i.test(g)) return '多人';
  if (/动作|冒险/.test(g)) return '冒险';
  return '';
}

// 清掉百科 card 值里的 HTML 标签和上标引用（如 "PS5<sup>89</sup><a...>" → "PS5"）
function cleanBaikeValue(v) {
  return String(v || '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// 从 card 数组里按 key 取值（返回清洗后的字符串数组）
function cardValues(j, key) {
  const c = (j.card || []).find(x => x && x.key === key);
  if (!c || !Array.isArray(c.value)) return [];
  return c.value.map(cleanBaikeValue).filter(Boolean);
}

// 结果缓存：百度百科限流很激进，相同关键词 10 分钟内直接用缓存，不再发请求
const baikeCache = new Map();
const BAIKE_CACHE_MS = 10 * 60 * 1000;

function baiduBaikeSearch(query) {
  const cached = baikeCache.get(query);
  if (cached && Date.now() - cached.time < BAIKE_CACHE_MS) {
    return Promise.resolve(cached.result);
  }
  return new Promise((resolve) => {
    const url = 'https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_key=' +
      encodeURIComponent(query) + '&bk_length=600';
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' } }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        let out;
        try {
          const j = JSON.parse(data);
          // 百度百科接口有频率限制，连续请求会返回 {"errno":2}，需识别并提示
          if (!j || typeof j.errno !== 'undefined') {
            if (j && j.errno === 2) {
              return resolve({ ok: false, error: '百度百科请求过于频繁，请稍等几秒再试', limited: true });
            }
            return resolve({ ok: true, items: [] });
          }
          if (!j.title) return resolve({ ok: true, items: [] });
          const desc = String(j.desc || '');
          const abstract = String(j.abstract || '');
          // 只采纳「游戏」词条，避免同名电影/角色被误当游戏（如「荒野大镖客」是 1964 年电影）
          if (!desc.includes('游戏') && !abstract.includes('游戏') && !cardValues(j, 'm9_class').length) {
            return resolve({ ok: true, items: [] });
          }

          // === 优先用 card 里的结构化字段（比正则抠文本可靠） ===
          // 类型：m9_class「角色扮演，开放世界」
          const classText = cardValues(j, 'm9_class').join('，');
          let genre = mapBaikeGenre(classText);
          if (!genre) {
            const gm = abstract.match(/一款([\u4e00-\u9fff]{2,8}?)类/);
            if (gm) genre = mapBaikeGenre(gm[1]);
          }

          // 平台：m9_platform，取前 3 个，控制长度便于卡片显示
          const platforms = cardValues(j, 'm9_platform').slice(0, 3);
          let platform = platforms.join(' / ');
          if (platform.length > 26) platform = platform.slice(0, 26);

          // 开发商：发行公司最干净，其次「开发商」项
          const publisher = cardValues(j, 'm9_publisherCompany')[0];
          const devCard = cardValues(j, 'm9_game1')[0];
          const developer = publisher || devCard || '';

          // 年份：优先「发行日期」项，其次 desc（abstract 可能混入前作年份）
          const dateText = cardValues(j, 'm9_game3')[0] || desc;
          const yearMatch = String(dateText).match(/(19|20)\d{2}/);

          out = {
            ok: true,
            items: [{
              appid: 'baike-' + (j.id || Date.now()),
              name: j.title,
              image: j.image || '',
              source: 'baike',
              desc: abstract || desc,
              year: yearMatch ? Number(yearMatch[0]) : null,
              developer: developer,
              genre: genre,
              platform: platform
            }]
          };
        } catch {
          out = { ok: true, items: [] };
        }
        // 只缓存成功的完整结果（失败/限流不缓存，允许用户稍后重试）
        if (out.ok && out.items && out.items.length) {
          baikeCache.set(query, { result: out, time: Date.now() });
        }
        resolve(out);
      });
    });
    req.on('error', () => resolve({ ok: true, items: [] }));
    req.setTimeout(9000, () => { req.destroy(); resolve({ ok: true, items: [] }); });
  });
}

// 根据 appid 获取游戏详情：高清封面、类型、开发商、发行日期
function steamDetail(appid) {
  return new Promise((resolve) => {
    const url = 'https://store.steampowered.com/api/appdetails?appids=' +
      encodeURIComponent(appid) + '&l=schinese&cc=CN';
    const req = https.get(url, { headers: { 'User-Agent': 'Mozilla/5.0 (GameLibrary)' } }, (res) => {
      let data = '';
      res.on('data', (d) => { data += d; });
      res.on('end', () => {
        try {
          const json = JSON.parse(data);
          const entry = json[String(appid)];
          if (!entry || !entry.success || !entry.data) {
            return resolve({ ok: false, error: '未获取到游戏详情' });
          }
          const d = entry.data;
          resolve({
            ok: true,
            detail: {
              name: d.name || '',
              headerImage: d.header_image || '',
              genres: (d.genres || []).map(g => g.description),
              developers: (d.developers || []).slice(0, 3),
              publishers: (d.publishers || []).slice(0, 3),
              releaseDate: d.release_date ? d.release_date.date : '',
              platform: 'PC',
              description: d.short_description || ''
            }
          });
        } catch {
          resolve({ ok: false, error: 'Steam 详情解析失败' });
        }
      });
    });
    req.on('error', () => resolve({ ok: false, error: '无法连接 Steam（请检查网络）' }));
    req.setTimeout(9000, () => { req.destroy(); resolve({ ok: false, error: 'Steam 请求超时' }); });
  });
}

ipcMain.handle('game:detail', async (e, appid) => {
  const id = String(appid || '').trim();
  if (!id) return { ok: false, error: '缺少 appid' };
  return await steamDetail(id);
});

// ================= 窗口 =================
// 自定义深色标题栏的窗口按钮（frame:false 后由页面接管）
ipcMain.on('win:minimize', () => BrowserWindow.getFocusedWindow()?.minimize());
ipcMain.on('win:maximize', () => {
  const w = BrowserWindow.getFocusedWindow();
  if (w) w.isMaximized() ? w.unmaximize() : w.maximize();
});
ipcMain.on('win:close', () => BrowserWindow.getFocusedWindow()?.close());

function createWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 840,
    minWidth: 980,
    minHeight: 620,
    title: `GameLibrary v${app.getVersion()}`,
    backgroundColor: '#141d2b',
    // 原生标题栏在 Linux 上默认是白色，与程序内深色主题不搭。
    // 隐藏原生标题栏，用自定义标题栏（renderer 里的 .app-titlebar）接管拖动和窗口按钮。
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.removeMenu();
  if (typeof win.setMenuBarVisibility === 'function') win.setMenuBarVisibility(false);
  win.loadFile('index.html');
}

app.whenReady().then(() => createWindow());
app.on('window-all-closed', () => app.quit());
