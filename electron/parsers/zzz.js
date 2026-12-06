const fs = require('fs')
const path = require('path')
const { GAMES } = require('../config')

// 抽卡历史页面地址由米哈游不定期升级（e20230424gacha-v2 → gacha-v3），
// 因此不锁定具体事件名与版本号，只按「游戏内嵌页 + authkey」特征识别。
const URL_PATTERN = /https:\/\/[^\s"'<>]+/g

// authkey 实际长度在数百字符量级，过短的视为被截断的错误结果
const MIN_AUTHKEY_LENGTH = 64

function getLogDir() {
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData) return null
  const localLow = path.join(localAppData, '..', 'LocalLow')
  const config = GAMES.zzz
  return path.join(localLow, config.logPath)
}

// 国服目录为 miHoYo/绝区零，国际服为 miHoYo/ZenlessZoneZero。
// Player.log 在每次启动游戏时重建并持续写入，Player-prev.log 是上一次会话的存档，
// 因此前者可视为“当前会话”凭证来源。
function findLogEntries() {
  const logDir = getLogDir()
  if (!logDir) return []
  const dirs = [logDir, path.join(path.dirname(logDir), 'ZenlessZoneZero')]
  const files = [
    { file: 'Player.log', session: true },
    { file: 'Player-prev.log', session: false },
  ]
  const entries = []

  for (const dir of dirs) {
    for (const { file, session } of files) {
      const full = path.join(dir, file)
      if (fs.existsSync(full)) entries.push({ path: full, session, mtimeMs: safeMtime(full) })
    }
  }
  return entries
}

function safeMtime(filePath) {
  try {
    return fs.statSync(filePath).mtimeMs
  } catch (e) {
    return 0
  }
}

function findLogPaths() {
  return findLogEntries().map(e => e.path)
}

function findLogPath() {
  const paths = findLogPaths()
  return paths.length > 0 ? paths[0] : null
}

// 当前会话日志（游戏运行中持续写入，其 mtime 可用来判断游戏是否正在运行）
function getSessionLogPath() {
  const entry = findLogEntries().find(e => e.session)
  return entry ? entry.path : null
}

function isGachaPageUrl(rawUrl) {
  if (!rawUrl.includes('authkey=')) return false
  if (!rawUrl.includes('auth_appid=webview_gacha')) return false
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch (e) {
    return false
  }
  return /\/nap\/event\//.test(parsed.pathname)
}

function extractGachaUrl(content) {
  const matches = [...content.matchAll(URL_PATTERN)]
  for (let i = matches.length - 1; i >= 0; i--) {
    // 日志行尾可能紧跟标点或说明文字，去掉包裹字符后再解析
    const rawUrl = matches[i][0].replace(/[),;\]}'"]+$/, '')
    if (!isGachaPageUrl(rawUrl)) continue
    const params = new URL(rawUrl).searchParams
    if ((params.get('authkey') || '').length < MIN_AUTHKEY_LENGTH) continue
    return rawUrl
  }
  return null
}

function readFile(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf-8')
  } catch (e) {
    return null
  }
}

// 优先使用本次会话写下的地址；本次会话没有时才回退到上一次会话的存档
function resolveAuth() {
  const entries = findLogEntries()
  if (entries.length === 0) {
    return { error: '未找到Player.log，请确认游戏已运行过' }
  }

  const ordered = [...entries].sort((a, b) => {
    if (a.session !== b.session) return a.session ? -1 : 1
    return b.mtimeMs - a.mtimeMs
  })

  let lastError = 'Player.log中未找到authkey，请先在游戏内打开抽卡历史页面'

  for (const entry of ordered) {
    const content = readFile(entry.path)
    if (!content) continue

    const rawUrl = extractGachaUrl(content)
    if (!rawUrl) continue

    let url
    try {
      url = new URL(rawUrl)
    } catch (e) {
      lastError = '解析authkey URL失败: ' + e.message
      continue
    }

    const params = Object.fromEntries(url.searchParams)
    if (!params.authkey) {
      lastError = 'authkey参数为空'
      continue
    }

    return {
      url: rawUrl,
      game_biz: params.game_biz || 'nap_cn',
      region: params.region || 'prod_gf_cn',
      source: entry.session ? 'session-log' : 'prev-log',
      session: entry.session,
      logPath: entry.path,
      openedAt: null,
    }
  }

  return { error: lastError }
}

function parseLog() {
  return resolveAuth()
}

module.exports = {
  parseLog,
  findLogPath,
  findLogPaths,
  getSessionLogPath,
  extractGachaUrl,
}
