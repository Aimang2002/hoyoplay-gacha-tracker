const { app, BrowserWindow, ipcMain } = require('electron')
const path = require('path')

if (app.isPackaged) {
  app.setPath('userData', path.join(path.dirname(process.execPath), 'data'))
  app.setPath('cache', path.join(path.dirname(process.execPath), 'data', 'cache'))
}
const { initDB, closeDB, getAccounts, upsertAccount, upsertIcons, insertGachaRecords, getExistingIds, getGachaStats, getTimeline, getIconMap, updateSyncTime, getGachaCountByType, getGachaCountByRank, getPoolCounts, getCurrentPity, getAllOrderedIds, getConsecutiveLosses } = require('./db')
const { getParser } = require('./parsers')
const { detectActiveGame, resolveSyncTarget } = require('./detectors')
const { fetchAllGachaRecords, fetchWikiIcons, fetchUidFromApi, fetchServerTimeOffset, fetchIconDataUrls } = require('./api')
const { GAMES } = require('./config')

let mainWindow

// 网络时间偏移（网络时间 - 本地时间），供渲染端做卡池相位判定；获取失败保持 0（本地时间）
let serverTimeOffset = 0
async function refreshServerTime() {
  const offset = await fetchServerTimeOffset()
  if (typeof offset === 'number' && !Number.isNaN(offset)) {
    serverTimeOffset = offset
  }
}

const BASE_WIDTH = 1280
const BASE_HEIGHT = 860

function normalizeGame(game = 'zzz') {
  return Object.prototype.hasOwnProperty.call(GAMES, game) ? game : 'zzz'
}

function updateZoom() {
  if (!mainWindow || mainWindow.isDestroyed()) return
  const [w, h] = mainWindow.getSize()
  const scale = Math.min(w / BASE_WIDTH, h / BASE_HEIGHT)
  mainWindow.webContents.setZoomFactor(Math.max(0.5, Math.min(2.0, scale)))
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: BASE_WIDTH,
    height: BASE_HEIGHT,
    minWidth: 1024,
    minHeight: 700,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    icon: path.join(__dirname, '..', 'build', process.platform === 'win32' ? 'icon.ico' : 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  })

  mainWindow.on('maximize', () => {
    mainWindow.webContents.send('window-state-changed', 'maximized')
    updateZoom()
  })
  mainWindow.on('unmaximize', () => {
    mainWindow.webContents.send('window-state-changed', 'normal')
    updateZoom()
  })
  mainWindow.on('resize', updateZoom)

  if (!app.isPackaged) {
    mainWindow.loadURL('http://localhost:5173')
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'))
  }
  mainWindow.webContents.on('did-finish-load', updateZoom)

  // 本应用不需要打开新窗口，也不该离开本地页面：把导航限制住，
  // 避免图标链接、错误页等意外把渲染进程带走
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const allowed = app.isPackaged
      ? url.startsWith('file://')
      : url.startsWith('http://localhost:5173')
    if (!allowed) event.preventDefault()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

app.whenReady().then(async () => {
  await initDB()
  createWindow()
  refreshServerTime()
  setInterval(refreshServerTime, 30 * 60 * 1000)

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  closeDB()
  if (process.platform !== 'darwin') app.quit()
})

ipcMain.handle('parse-log', async (event, game = 'zzz') => {
  game = normalizeGame(game)
  const parser = getParser(game)
  return parser.parseLog()
})

// 探测当前正在使用的游戏（不读进程，只看会话日志的最近活动时间）
ipcMain.handle('detect-active-game', async () => {
  const result = detectActiveGame()
  console.log('[Main] detect-active-game:', JSON.stringify({
    game: result.game,
    confidence: result.confidence,
    reason: result.reason,
    candidates: result.candidates.map(c => ({ g: c.game, active: c.active, idleSec: c.idleMs === null ? null : Math.round(c.idleMs / 1000), auth: c.hasAuth })),
  }))
  return result
})

function summarizeDetection(inspected) {
  return inspected.map(c => ({
    game: c.game,
    name: c.name,
    active: c.active,
    idleMs: c.idleMs,
    hasAuth: c.hasAuth,
    sessionAuth: c.sessionAuth,
    source: c.source,
    error: c.error,
  }))
}

// 这些错误说明拿到的 authkey 不可用，换另一款游戏的凭证重试是有意义的
function isAuthError(message) {
  if (!message) return false
  return /authkey|参数为空|过期|凭证/.test(message)
}

async function syncGameRecords(targetGame, authParams) {
  const parsedUrl = new URL(authParams.url)
  const authkey = parsedUrl.searchParams.get('authkey') || ''
  const gameConfig = GAMES[targetGame] || GAMES.zzz

  console.log('[Main] syncGameRecords: 开始同步', gameConfig.name, 'source:', authParams.source)
  let uid = await fetchUidFromApi(authParams)
  console.log('[Main] syncGameRecords: 获取到UID:', uid)

  if (uid) {
    upsertAccount(uid, authkey, authParams.region, authParams.game_biz, targetGame)
  }

  const gachaTypes = Object.keys(gameConfig.pools).map(Number)
  const results = {}

  for (const gachaType of gachaTypes) {
    console.log('[Main] syncGameRecords: 开始拉取卡池:', gachaType, gameConfig.pools[gachaType])
    try {
      const existingIds = uid ? getExistingIds(uid, gachaType, targetGame) : new Set()
      const records = await fetchAllGachaRecords(authParams, gachaType, (type, page, count) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('sync-progress', {
            gachaType: type,
            poolName: gameConfig.pools[type] || type,
            page,
            count,
          })
        }
      }, existingIds)

      if (records.length > 0) {
        if (!uid) {
          uid = records[0].uid
          upsertAccount(uid, authkey, authParams.region, authParams.game_biz, targetGame)
        }
        insertGachaRecords(records, targetGame)
      }

      results[gachaType] = records.length
    } catch (e) {
      console.error('[Main] syncGameRecords: 卡池', gachaType, '失败:', e.message)
      results[gachaType] = { error: e.message }
    }

    await new Promise(r => setTimeout(r, 2000))
  }

  // 所有卡池都失败且是凭证问题：向上抛出，交给调用方切换另一款游戏重试
  const values = Object.values(results)
  const failures = values.filter(v => v && typeof v === 'object' && v.error)
  if (values.length > 0 && failures.length === values.length) {
    throw new Error(failures[0].error)
  }

  if (uid) {
    updateSyncTime(uid, targetGame)
  }

  try {
    const icons = await fetchWikiIcons(targetGame)
    upsertIcons(icons, targetGame)
  } catch (e) {
    console.error('图标同步失败:', e.message)
  }

  return { uid, results }
}

ipcMain.handle('sync-data', async (event, game = 'zzz', options = {}) => {
  const requested = normalizeGame(game)
  const autoGame = !!(options && options.autoGame)
  console.log('[Main] sync-data: 请求游戏:', requested, 'autoGame:', autoGame)

  try {
    await new Promise(r => setTimeout(r, 500))

    const plan = resolveSyncTarget(requested, { autoGame })
    const detection = summarizeDetection(plan.inspected)
    console.log('[Main] sync-data: 检测结果', JSON.stringify(detection.map(d => ({ g: d.game, active: d.active, auth: d.hasAuth, sess: d.sessionAuth }))))

    let target = plan.target
    let switched = plan.switched
    let targetInfo = plan.targetInfo

    if (!targetInfo || !targetInfo.hasAuth) {
      const message = (targetInfo && targetInfo.error) || '未找到authkey，请先在游戏内打开抽卡历史页面'
      console.log('[Main] sync-data: 目标游戏无可用authkey:', message)
      return { error: message, game: target, requested, switched, detection }
    }

    let synced
    try {
      synced = await syncGameRecords(target, targetInfo.auth)
    } catch (e) {
      // 凭证过期等情况下，自动改用另一款有凭证的游戏再试一次
      const alt = autoGame && isAuthError(e.message)
        ? plan.inspected
          .filter(c => c.game !== target && c.hasAuth)
          .sort((a, b) => (b.sessionAuth ? 1 : 0) - (a.sessionAuth ? 1 : 0))[0]
        : null

      if (!alt) throw e

      console.log('[Main] sync-data:', target, '同步失败(', e.message, ')，改用', alt.game, '重试')
      target = alt.game
      switched = true
      targetInfo = alt
      synced = await syncGameRecords(target, alt.auth)
    }

    console.log('[Main] sync-data: 完成 target:', target, 'switched:', switched, 'uid:', synced.uid)
    return { ...synced, game: target, requested, switched, detection }
  } catch (e) {
    console.error('[Main] sync-data: 同步异常:', e.message)
    return { error: e.message, game: requested, requested, switched: false }
  }
})

ipcMain.handle('sync-icons', async (event, game = 'zzz') => {
  game = normalizeGame(game)
  try {
    const icons = await fetchWikiIcons(game)
    upsertIcons(icons, game)
    return { count: icons.length }
  } catch (e) {
    return { error: e.message }
  }
})

ipcMain.handle('get-accounts', async (event, game = 'zzz') => {
  game = normalizeGame(game)
  return getAccounts(game)
})

ipcMain.handle('get-gacha-stats', async (event, uid, gachaType, minRank, game = 'zzz') => {
  game = normalizeGame(game)
  const stats = getGachaStats(uid, gachaType, minRank || 3, game)
  const iconMap = getIconMap(game)
  return stats.map(s => ({ ...s, icon: iconMap[s.item_name] || null }))
})

ipcMain.handle('get-timeline', async (event, uid, gachaType, minRank, game = 'zzz') => {
  game = normalizeGame(game)
  const items = getTimeline(uid, gachaType, minRank || 4, game)
  const iconMap = getIconMap(game)

  const allIds = getAllOrderedIds(uid, gachaType, game)
  const idIndexMap = new Map()
  for (let i = 0; i < allIds.length; i++) {
    idIndexMap.set(allIds[i].id, i)
  }

  const lastIndexByRank = {}
  const result = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const entry = {
      ...item,
      icon: iconMap[item.item_name] || null,
      pullsSinceLast: null,
    }

    const currentIndex = idIndexMap.get(item.id)
    const rankKey = item.rank_type
    if (currentIndex !== undefined && lastIndexByRank[rankKey] !== undefined) {
      entry.pullsSinceLast = currentIndex - lastIndexByRank[rankKey]
    }
    if (currentIndex !== undefined) {
      lastIndexByRank[rankKey] = currentIndex
    }

    result.push(entry)
  }

  result.reverse()
  return result
})

ipcMain.handle('get-icon-map', async (event, game = 'zzz') => {
  game = normalizeGame(game)
  return getIconMap(game)
})

// 分享导出用：把图标转成 data URL，绕开图标 CDN 的跨域限制
ipcMain.handle('get-icon-data-urls', async (event, urls) => {
  return fetchIconDataUrls(urls)
})

ipcMain.handle('get-gacha-count', async (event, uid, gachaType, game = 'zzz') => {
  game = normalizeGame(game)
  const total = getGachaCountByType(uid, gachaType, game)
  // For Genshin: rank 5 = S, rank 4 = A, rank 3 = B
  // For ZZZ: rank 4 = S, rank 3 = A, rank 2 = B
  const gameConfig = GAMES[game] || GAMES.zzz
  const rankKeys = Object.keys(gameConfig.rankConfig).map(Number).sort((a, b) => b - a)
  const counts = { total }
  for (const rank of rankKeys) {
    counts[`rank${rank}Count`] = getGachaCountByRank(uid, gachaType, rank, game)
  }
  return counts
})

ipcMain.handle('get-pool-counts', async (event, uid, game = 'zzz') => {
  game = normalizeGame(game)
  return getPoolCounts(uid, game)
})

ipcMain.handle('get-current-pity', async (event, uid, gachaType, minRank, game = 'zzz') => {
  game = normalizeGame(game)
  return getCurrentPity(uid, gachaType, minRank || 4, game)
})

ipcMain.handle('get-consecutive-losses', async (event, uid, gachaType, game = 'zzz') => {
  game = normalizeGame(game)
  const gameConfig = GAMES[game] || GAMES.genshin
  const topRank = Object.keys(gameConfig.rankConfig).map(Number).sort((a, b) => b - a)[0]
  const standardItems = gameConfig.standardItems || []
  if (!standardItems || standardItems.length === 0) return 0
  return getConsecutiveLosses(uid, gachaType, topRank, standardItems, game)
})

ipcMain.handle('get-server-time', () => ({ offset: serverTimeOffset }))

// 窗口句柄可能已被销毁（关闭过程中再次触发点击），统一判空
function withWindow(action) {
  if (!mainWindow || mainWindow.isDestroyed()) return
  action(mainWindow)
}

ipcMain.handle('window-minimize', () => withWindow(w => w.minimize()))
ipcMain.handle('window-maximize', () => withWindow(w => {
  if (w.isMaximized()) {
    w.unmaximize()
  } else {
    w.maximize()
  }
}))
ipcMain.handle('window-close', () => withWindow(w => w.close()))
