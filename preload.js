// ============================================================
// GameLibrary 预加载脚本
// 通过 contextBridge 把主进程的 IPC 能力安全暴露给渲染层。
// 渲染层拿到的是一组命名清晰的 API，无法直接碰 Node/fs。
// ============================================================

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gl', {
  // 应用信息
  info: () => ipcRenderer.invoke('app:info'),

  // 游戏档案
  listGames: () => ipcRenderer.invoke('game:list'),
  getGame: (id) => ipcRenderer.invoke('game:get', id),
  saveGame: (game) => ipcRenderer.invoke('game:save', game),
  deleteGame: (id) => ipcRenderer.invoke('game:delete', id),

  // 游玩记录
  listPlays: (gameId) => ipcRenderer.invoke('play:list', gameId),
  savePlay: (play) => ipcRenderer.invoke('play:save', play),
  deletePlay: (id) => ipcRenderer.invoke('play:delete', id),

  // 分析笔记
  getNote: (gameId) => ipcRenderer.invoke('note:get', gameId),
  saveNote: (note) => ipcRenderer.invoke('note:save', note),

  // 封面图
  pickCover: (gameId) => ipcRenderer.invoke('cover:pick', gameId),
  downloadCover: (gameId, url) => ipcRenderer.invoke('game:downloadCover', gameId, url),

  // CG 预览
  listCg: (gameId) => ipcRenderer.invoke('cg:list', gameId),
  pickCgDir: () => ipcRenderer.invoke('cg:pickDir'),
  setCgDir: (gameId, dirPath) => ipcRenderer.invoke('cg:setDir', gameId, dirPath),
  importCg: (gameId) => ipcRenderer.invoke('cg:import', gameId),
  openCgDir: (gameId) => ipcRenderer.invoke('cg:openDir', gameId),
  openCgFile: (filePath) => ipcRenderer.invoke('cg:openFile', filePath),

  // 人物 / 地图卡片配图
  pickCardImage: (gameId, kind) => ipcRenderer.invoke('card:pickImage', gameId, kind),

  // 启动 / 终止游戏
  launchGame: (id) => ipcRenderer.invoke('game:launch', id),
  terminateGame: (id) => ipcRenderer.invoke('game:terminate', id),

  // 选择启动路径 / 存放目录
  pickLaunchPath: () => ipcRenderer.invoke('game:pickLaunchPath'),
  pickGameDir: () => ipcRenderer.invoke('game:pickGameDir'),

  // Steam 联网搜索
  searchGame: (query) => ipcRenderer.invoke('game:search', query),
  gameDetail: (appid) => ipcRenderer.invoke('game:detail', appid),

  // 自定义标题栏的窗口控制
  winMinimize: () => ipcRenderer.send('win:minimize'),
  winMaximize: () => ipcRenderer.send('win:maximize'),
  winClose: () => ipcRenderer.send('win:close'),

  // 其它
  revealLibrary: () => ipcRenderer.invoke('app:revealLibrary'),
  openFolder: (dirPath) => ipcRenderer.invoke('app:openFolder', dirPath),
  copyText: (text) => ipcRenderer.invoke('app:copyText', text)
});
