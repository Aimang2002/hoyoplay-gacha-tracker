const fs = require('fs')
const path = require('path')
const { GAMES } = require('../config')

// 抽卡历史页面地址由米哈游不定期升级（e20230424gacha-v2 → gacha-v3），
// 因此不锁定具体事件名与版本号，只按「游戏内嵌页 + authkey」特征识别。
const URL_PATTERN = /https:\/\/[^\s"'<>]+/g

function getLogDir() {
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData) return null
  const localLow = path.join(localAppData, '..', 'LocalLow')
  const config = GAMES.zzz
  return path.join(localLow, config.logPath)
}

// 国服目录为 miHoYo/绝区零，国际服为 miHoYo/ZenlessZoneZero；
// 游戏每次启动会重写 Player.log，上一轮会话的记录保留在 Player-prev.log。
function findLogPaths() {
  const logDir = getLogDir()
  if (!logDir) return []
  const dirs = [logDir, path.join(path.dirname(logDir), 'ZenlessZoneZero')]
  const files = ['Player.log', 'Player-prev.log']
  const paths = []

  for (const dir of dirs) {
    for (const file of files) {
      const candidate = path.join(dir, file)
      if (fs.existsSync(candidate)) paths.push(candidate)
    }
  }
  return paths
}

function findLogPath() {
  const paths = findLogPaths()
  return paths.length > 0 ? paths[0] : null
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
    if (isGachaPageUrl(rawUrl)) return rawUrl
  }
  return null
}

function parseLog() {
  const logPaths = findLogPaths()
  if (logPaths.length === 0) {
    return { error: '未找到Player.log，请确认游戏已运行过' }
  }

  let lastError = 'Player.log中未找到authkey，请先在游戏内打开抽卡历史页面'

  for (const logPath of logPaths) {
    let content = ''
    try {
      content = fs.readFileSync(logPath, 'utf-8')
    } catch (e) {
      continue
    }

    const rawUrl = extractGachaUrl(content)
    if (!rawUrl) continue

    try {
      const url = new URL(rawUrl)
      const params = Object.fromEntries(url.searchParams)

      if (!params.authkey) {
        lastError = 'authkey参数为空'
        continue
      }

      return {
        url: rawUrl,
        game_biz: params.game_biz || 'nap_cn',
        region: params.region || 'prod_gf_cn',
      }
    } catch (e) {
      lastError = '解析authkey URL失败: ' + e.message
    }
  }

  return { error: lastError }
}

module.exports = { parseLog, findLogPath, findLogPaths, extractGachaUrl }
