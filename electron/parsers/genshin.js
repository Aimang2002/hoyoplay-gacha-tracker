const fs = require('fs')
const path = require('path')
const os = require('os')
const { execSync } = require('child_process')
const { GAMES } = require('../config')

const CACHE_URL_PATTERN = /https.+?auth_appid=webview_gacha.+?authkey=.+?game_biz=hk4e_\w+/g

// 抽卡页面地址会随版本升级（e20190909gacha-v3、e20210201wish/v2 等），
// 因此除已知地址外，还按「hk4e 内嵌页 + authkey」特征兜底识别任意新地址。
const GENERIC_URL_PATTERN = /https:\/\/[^\s"'<>]+/g

const GACHA_URL_PATTERNS = [
  /https:\/\/webstatic\.mihoyo\.com\/hk4e\/event\/e20190909gacha-v3\/index\.html\?[^#\s]+/g,
  /https:\/\/webstatic\.mihoyo\.com\/hk4e\/event\/e20210201wish\/v2\/index\.html\?[^#\s]+/g,
  /https:\/\/webstatic\.hoyoverse\.com\/hk4e\/event\/e20190909gacha-v3\/index\.html\?[^#\s]+/g,
  /https:\/\/webstatic-sea\.mihoyo\.com\/hk4e\/event\/e20190909gacha-v3\/index\.html\?[^#\s]+/g,
  /https:\/\/hk4e-api-os\.mihoyo\.com\/hk4e\/event\/e20190909gacha-v3\/index\.html\?[^#\s]+/g,
  /https:\/\/[^\s"'<>]+\/hk4e\/event\/[^\s"'<>]*gacha[^\s"'<>]*\/index\.html\?[^\s"'<>]+/g,
]

// 日志行形如：[2026-12-07 01:21:51.168] web: 2 url: https://...
// 该时间戳是本地时间，可精确到毫秒
const LOG_TIME_PATTERN = /\[(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d{1,3})?)\]/g

// authkey 实际长度在数百字符量级，过短的视为被截断的错误结果
const MIN_AUTHKEY_LENGTH = 64

function findLogPath() {
  const localAppData = process.env.LOCALAPPDATA
  if (localAppData) {
    const localLow = path.join(localAppData, '..', 'LocalLow')
    const cnPath = path.join(localLow, 'miHoYo', '原神', 'output_log.txt')
    if (fs.existsSync(cnPath)) return cnPath
    const intlPath = path.join(localLow, 'miHoYo', 'Genshin Impact', 'output_log.txt')
    if (fs.existsSync(intlPath)) return intlPath
  }
  const devPath = path.join(__dirname, '..', '..', 'output_log.txt')
  if (fs.existsSync(devPath)) return devPath
  return null
}

// 当前会话日志：游戏运行中持续写入，其 mtime 可用来判断游戏是否正在运行
function getSessionLogPath() {
  return findLogPath()
}

// 上一次会话的日志存档
function getPrevLogPath() {
  const logPath = findLogPath()
  if (!logPath) return null
  const prevPath = path.join(path.dirname(logPath), 'output_log.txt.last')
  return prevPath !== logPath && fs.existsSync(prevPath) ? prevPath : null
}

function extractGamePath(logContent) {
  const match = logContent.match(/(\w:[\/\\].+?(?:GenshinImpact_Data|YuanShen_Data))/)
  if (!match) return null
  return match[1].replace(/\//g, '\\')
}

function findData2File(gamePath) {
  if (!gamePath || !fs.existsSync(gamePath)) return null

  const webCachesDir = path.join(gamePath, 'webCaches')
  if (!fs.existsSync(webCachesDir)) return null

  const candidates = []

  const directPath = path.join(webCachesDir, 'Cache', 'Cache_Data', 'data_2')
  if (fs.existsSync(directPath)) candidates.push(directPath)

  try {
    const entries = fs.readdirSync(webCachesDir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const versionPath = path.join(webCachesDir, entry.name, 'Cache', 'Cache_Data', 'data_2')
        if (fs.existsSync(versionPath)) candidates.push(versionPath)
      }
    }
  } catch (e) {}

  if (candidates.length === 0) return null

  candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
  return candidates[0]
}

function copyLockedFile(srcPath) {
  const tmpPath = path.join(os.tmpdir(), `genshin_cache_${Date.now()}`)

  try {
    fs.copyFileSync(srcPath, tmpPath)
    return tmpPath
  } catch (e) {}

  try {
    const escapedSrc = srcPath.replace(/'/g, "''")
    const escapedDst = tmpPath.replace(/'/g, "''")
    execSync(
      `powershell -NoProfile -NonInteractive -Command "Copy-Item -LiteralPath '${escapedSrc}' -Destination '${escapedDst}' -Force"`,
      { timeout: 15000, windowsHide: true }
    )
    if (fs.existsSync(tmpPath)) return tmpPath
  } catch (e) {
    console.error('[Genshin Parser] PowerShell copy failed:', e.message)
  }

  return null
}

function extractUrlFromCache(cacheContent) {
  const matches = [...cacheContent.matchAll(CACHE_URL_PATTERN)]
  if (matches.length === 0) return null
  const url = matches[matches.length - 1][0]
  return isUsableGachaUrl(url) ? url : null
}

function fixAuthkeyEncoding(url) {
  const match = url.match(/authkey=([^&]+)/)
  if (match && match[1].includes('=') && !match[1].includes('%')) {
    const encoded = encodeURIComponent(match[1])
    return url.replace(`authkey=${match[1]}`, `authkey=${encoded}`)
  }
  return url
}

function isUsableGachaUrl(rawUrl) {
  if (!rawUrl.includes('authkey=') || !rawUrl.includes('auth_appid=webview_gacha')) return false
  let parsed
  try {
    parsed = new URL(rawUrl)
  } catch (e) {
    return false
  }
  if (!/\/hk4e\/event\//.test(parsed.pathname)) return false
  return (parsed.searchParams.get('authkey') || '').length >= MIN_AUTHKEY_LENGTH
}

function parseAuthUrl(urlStr) {
  try {
    const fixedUrl = fixAuthkeyEncoding(urlStr)
    const url = new URL(fixedUrl)
    const params = Object.fromEntries(url.searchParams)

    if (!params.authkey) {
      return { error: 'authkey参数为空' }
    }

    const host = url.hostname.toLowerCase()
    const isInternational = ['webstatic-sea', 'hk4e-api-os', 'hoyoverse'].some(x => host.includes(x))

    return {
      url: fixedUrl,
      game_biz: params.game_biz || (isInternational ? 'hk4e_global' : 'hk4e_cn'),
      region: params.region || (isInternational ? 'os_asia' : 'cn_gf01'),
    }
  } catch (e) {
    return { error: '解析authkey URL失败: ' + e.message }
  }
}

// 从 URL 位置向前回溯最近的日志时间戳，得到抽卡页被打开的时刻
function findOpenedAt(content, urlIndex) {
  LOG_TIME_PATTERN.lastIndex = 0
  let last = null
  let match
  while ((match = LOG_TIME_PATTERN.exec(content)) !== null) {
    if (match.index > urlIndex) break
    last = match[1]
  }
  if (!last) return null
  const parsed = Date.parse(last.replace(' ', 'T'))
  return Number.isNaN(parsed) ? null : parsed
}

function extractGachaUrlWithTime(logContent) {
  const candidates = []
  for (const pattern of GACHA_URL_PATTERNS) {
    for (const match of logContent.matchAll(pattern)) {
      candidates.push({ url: match[0], index: match.index })
    }
  }

  // 兜底：按 authkey + webview_gacha 特征识别任意 hk4e 抽卡页面地址
  for (const match of logContent.matchAll(GENERIC_URL_PATTERN)) {
    candidates.push({ url: match[0].replace(/[),;\]}'"]+$/, ''), index: match.index })
  }

  for (let i = candidates.length - 1; i >= 0; i--) {
    const { url, index } = candidates[i]
    if (!isUsableGachaUrl(url)) continue
    return { url, openedAt: findOpenedAt(logContent, index) }
  }

  return null
}

function extractGachaUrlFromLog(logContent) {
  const hit = extractGachaUrlWithTime(logContent)
  return hit ? hit.url : null
}

function readFile(filePath) {
  try {
    return fs.readFileSync(filePath, 'utf-8')
  } catch (e) {
    return null
  }
}

function fromCache(sessionContent) {
  const gamePath = extractGamePath(sessionContent)
  if (!gamePath) return null

  const data2Path = findData2File(gamePath)
  if (!data2Path) return null

  const tmpPath = copyLockedFile(data2Path)
  if (!tmpPath) return null

  try {
    const cacheContent = readFile(tmpPath)
    try { fs.unlinkSync(tmpPath) } catch (e) {}
    if (!cacheContent) return null
    const url = extractUrlFromCache(cacheContent)
    return url ? { url, openedAt: null } : null
  } catch (e) {
    console.error('[Genshin Parser] 读取data_2失败:', e.message)
    try { fs.unlinkSync(tmpPath) } catch (e2) {}
    return null
  }
}

function parseLog() {
  const sessionPath = getSessionLogPath()
  const prevPath = getPrevLogPath()
  console.log('[Genshin Parser] 日志路径:', sessionPath)

  if (!sessionPath) {
    return { error: '未找到output_log.txt，请确认游戏已运行过' }
  }

  const sessionContent = readFile(sessionPath)
  if (!sessionContent) {
    return { error: '无法读取output_log.txt' }
  }

  // 1) 当前会话日志里写下的抽卡页地址：最新，且能拿到精确的打开时间
  const sessionHit = extractGachaUrlWithTime(sessionContent)
  if (sessionHit) {
    const parsed = parseAuthUrl(sessionHit.url)
    if (!parsed.error) {
      console.log('[Genshin Parser] 从当前会话日志提取到URL')
      return { ...parsed, source: 'session-log', session: true, logPath: sessionPath, openedAt: sessionHit.openedAt }
    }
  }

  // 2) webCaches 缓存：可能是更早会话遗留，无法得知打开时间
  const cacheHit = fromCache(sessionContent)
  if (cacheHit) {
    const parsed = parseAuthUrl(cacheHit.url)
    if (!parsed.error) {
      console.log('[Genshin Parser] 从data_2提取到URL')
      return { ...parsed, source: 'webcache', session: false, logPath: null, openedAt: null }
    }
  }

  // 3) 上一次会话的日志存档
  if (prevPath) {
    const prevContent = readFile(prevPath)
    const prevHit = prevContent ? extractGachaUrlWithTime(prevContent) : null
    if (prevHit) {
      const parsed = parseAuthUrl(prevHit.url)
      if (!parsed.error) {
        console.log('[Genshin Parser] 从上一次会话日志提取到URL')
        return { ...parsed, source: 'prev-log', session: false, logPath: prevPath, openedAt: prevHit.openedAt }
      }
    }
  }

  return { error: '未找到authkey，请先在游戏内打开抽卡历史页面' }
}

module.exports = {
  parseLog,
  findLogPath,
  getSessionLogPath,
  getPrevLogPath,
  extractGachaUrlFromLog,
  extractGachaUrlWithTime,
}
