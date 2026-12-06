const fs = require('fs')
const { GAMES } = require('./config')
const { getParser } = require('./parsers')

// 不读进程，改用「最近一次活动」判断：
// 游戏运行时会往会话日志里写内容，用户打开抽卡历史页面时也一定会写一次，
// 因此日志的写入时间（以及原神日志行里的精确时间戳）能反映用户正在用哪款游戏。
//
// 两款游戏都采用「突发式」写日志（挂机时可能几十分钟不写），
// 所以窗口取宽松值，宁可多认一会儿「刚玩过」，也不要漏判。
const ACTIVE_WINDOW_MS = 20 * 60 * 1000
// 两款都在窗口内时，需要明显更新才算确定，避免来回抖动
const ACTIVITY_MARGIN_MS = 2 * 60 * 1000

const GAME_KEYS = ['zzz', 'genshin']

function safeMtime(filePath) {
  if (!filePath) return 0
  try {
    return fs.statSync(filePath).mtimeMs
  } catch (e) {
    return 0
  }
}

function inspectGames() {
  const now = Date.now()
  return GAME_KEYS.map(game => {
    const parser = getParser(game)
    const auth = parser.parseLog()
    const sessionLogPath = typeof parser.getSessionLogPath === 'function'
      ? parser.getSessionLogPath()
      : null
    const sessionMtimeMs = safeMtime(sessionLogPath)

    // 活动时间 = 会话日志最后写入时间 与 抽卡页打开时间 的较晚者。
    // 原神日志行自带精确时间戳，可补偿日志缓冲导致的 mtime 滞后。
    const openedAt = (!auth.error && auth.openedAt) || 0
    // 日志时间戳可能比当前时间还新（系统时钟回拨、或换过时区），
    // 不设上限会让这款游戏在很长一段时间里被判定为"正在活动"
    const activityMs = Math.min(Math.max(sessionMtimeMs, openedAt), now)

    return {
      game,
      name: GAMES[game].name,
      sessionLogPath,
      sessionMtimeMs,
      activityMs,
      idleMs: activityMs > 0 ? now - activityMs : null,
      active: activityMs > 0 && now - activityMs <= ACTIVE_WINDOW_MS,
      hasAuth: !auth.error,
      error: auth.error || null,
      // 凭证来自「本次会话」日志：说明是在当前这一轮游戏里打开过抽卡页面
      sessionAuth: !auth.error && auth.session === true,
      source: auth.source || null,
      openedAt: openedAt > 0 ? Math.min(openedAt, now) : null,
      auth,
    }
  })
}

function rankCandidate(c) {
  if (c.sessionAuth) return 2
  if (c.hasAuth) return 1
  return 0
}

// 判定「用户此刻在玩哪款游戏」：
// 1) 只有一款在活动窗口内 → 就是它
// 2) 两款都在窗口内 → 只用一款在本会话打开过抽卡页时算确定；否则看谁更新得更明显
// 3) 都不在窗口内 → 不猜，沿用用户当前选择
function resolveDetection(inspected) {
  const active = inspected.filter(c => c.active)

  if (active.length === 1) {
    return { game: active[0].game, confidence: 'running', reason: 'only-active-game' }
  }

  if (active.length > 1) {
    const withSessionAuth = active.filter(c => c.sessionAuth)
    if (withSessionAuth.length === 1) {
      return { game: withSessionAuth[0].game, confidence: 'running', reason: 'opened-gacha-this-session' }
    }

    const sorted = [...active].sort((a, b) => b.activityMs - a.activityMs)
    if (sorted[0].activityMs - sorted[1].activityMs >= ACTIVITY_MARGIN_MS) {
      return { game: sorted[0].game, confidence: 'running', reason: 'most-recent-activity' }
    }
    return { game: null, confidence: 'ambiguous', reason: 'multiple-games-active' }
  }

  return { game: null, confidence: 'idle', reason: 'no-game-active' }
}

function toPublicCandidate(c) {
  return {
    game: c.game,
    name: c.name,
    active: c.active,
    idleMs: c.idleMs,
    hasAuth: c.hasAuth,
    sessionAuth: c.sessionAuth,
    source: c.source,
    openedAt: c.openedAt,
    error: c.error,
  }
}

function detectActiveGame() {
  const inspected = inspectGames()
  const detection = resolveDetection(inspected)
  return {
    ...detection,
    candidates: inspected.map(toPublicCandidate),
  }
}

// 决定这次同步实际应该拉取哪款游戏
function resolveSyncTarget(requested, options = {}) {
  const autoGame = !!options.autoGame
  const inspected = inspectGames()
  const byGame = Object.fromEntries(inspected.map(c => [c.game, c]))
  const detection = resolveDetection(inspected)

  let target = requested
  let switched = false
  let reason = null

  if (autoGame) {
    const picked = detection.game ? byGame[detection.game] : null
    const requestedInfo = byGame[requested]

    // detection 为 null 表示没有明确赢家（都没活动 / 两款相当），此时一律沿用用户选择。
    // 一旦有了明确赢家，就跟随它——这正是「界面停在 A、实际在玩 B」要解决的场景：
    // 此时 A 的凭证多半已过期，继续同步 A 必然失败。
    if (picked && picked.game !== requested) {
      target = picked.game
      switched = true
      reason = detection.reason
    }

    // 选中的游戏完全拿不到 authkey 时，退而使用另一款有凭证的游戏
    if (!switched && requestedInfo && !requestedInfo.hasAuth) {
      const alt = inspected
        .filter(c => c.game !== requested && c.hasAuth)
        .sort((a, b) => rankCandidate(b) - rankCandidate(a) || b.activityMs - a.activityMs)[0]
      if (alt) {
        target = alt.game
        switched = true
        reason = 'no-auth-fallback'
      }
    }
  }

  return {
    target,
    switched,
    reason,
    detection,
    inspected,
    byGame,
    requestedInfo: byGame[requested],
    targetInfo: byGame[target],
  }
}

module.exports = {
  ACTIVE_WINDOW_MS,
  ACTIVITY_MARGIN_MS,
  inspectGames,
  detectActiveGame,
  resolveSyncTarget,
}
