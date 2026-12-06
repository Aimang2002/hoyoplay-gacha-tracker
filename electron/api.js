const https = require('https')
const http = require('http')
const zlib = require('zlib')
const { GAMES, GAME_BIZ_PREFIXES } = require('./config')

// 按协议选模块：生产环境全是 https，测试时可用本地 http 服务验证翻页与图标逻辑
function transportFor(url) {
  return String(url).startsWith('http://') ? http : https
}

function getGameByBiz(gameBiz) {
  if (!gameBiz) return null
  const prefix = Object.keys(GAME_BIZ_PREFIXES).find(p => gameBiz.startsWith(p))
  if (prefix) {
    return GAMES[GAME_BIZ_PREFIXES[prefix]]
  }
  return null
}

function fetchJSON(url, customHeaders = {}) {
  return new Promise((resolve, reject) => {
    const defaultHeaders = {
      'Accept-Encoding': 'gzip, deflate, br',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
    }
    const options = {
      timeout: 15000,
      headers: { ...defaultHeaders, ...customHeaders },
    }
    const req = transportFor(url).get(url, options, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`HTTP ${res.statusCode}`))
        return
      }

      const chunks = []
      let stream = res
      const encoding = res.headers['content-encoding']
      if (encoding === 'gzip') {
        stream = res.pipe(zlib.createGunzip())
      } else if (encoding === 'deflate') {
        stream = res.pipe(zlib.createInflate())
      } else if (encoding === 'br') {
        stream = res.pipe(zlib.createBrotliDecompress())
      }
      // 解压流自身也可能报错（响应被截断），不接住会变成未处理的 error 事件把进程带崩
      stream.on('error', reject)
      stream.on('data', chunk => chunks.push(chunk))
      stream.on('end', () => {
        const buffer = Buffer.concat(chunks)
        const text = buffer.toString('utf-8')
        try {
          resolve(JSON.parse(text))
        } catch (e) {
          reject(new Error('JSON解析失败'))
        }
      })
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(new Error('请求超时'))
    })
  })
}

function getApiBaseUrl(gameBiz) {
  const gameConfig = getGameByBiz(gameBiz)
  if (gameConfig) {
    if (gameConfig.apiUrls && gameConfig.apiUrls[gameBiz]) {
      return gameConfig.apiUrls[gameBiz]
    }
    return gameConfig.apiUrl
  }
  return GAMES.zzz.apiUrl
}

function buildGachaApiUrl(rawUrl, gachaType, page, size, endId) {
  const parsed = new URL(rawUrl)
  parsed.searchParams.delete('page')
  parsed.searchParams.delete('size')
  parsed.searchParams.delete('gacha_type')
  parsed.searchParams.delete('real_gacha_type')
  parsed.searchParams.delete('end_id')

  parsed.searchParams.set('gacha_type', String(gachaType))
  parsed.searchParams.set('real_gacha_type', String(gachaType))
  parsed.searchParams.set('page', String(page))
  parsed.searchParams.set('size', String(size))
  parsed.searchParams.set('end_id', String(endId))

  const gameBiz = parsed.searchParams.get('game_biz')
  const baseUrl = getApiBaseUrl(gameBiz)

  return `${baseUrl}?${parsed.searchParams.toString()}`
}

async function fetchGachaPage(authParams, gachaType, page = 1, size = 20, endId = '0', attempt = 0) {
  const url = buildGachaApiUrl(authParams.url, gachaType, page, size, endId)
  console.log('[API] fetchGachaPage: gachaType:', gachaType, 'page:', page)

  let result
  try {
    result = await fetchJSON(url)
  } catch (e) {
    console.error('[API] fetchGachaPage: 请求失败:', e.message)
    throw e
  }

  console.log('[API] fetchGachaPage: retcode:', result.retcode, 'message:', result.message)

  if (result.retcode === -110 && attempt < 4) {
    const wait = 15000 * (attempt + 1)
    console.log('[API] fetchGachaPage: 触发限流,', wait / 1000, '秒后重试', `(${attempt + 1}/4)`)
    await new Promise(r => setTimeout(r, wait))
    return fetchGachaPage(authParams, gachaType, page, size, endId, attempt + 1)
  }
  if (result.retcode === -111) {
    throw new Error('authkey已过期，请重新在游戏内打开抽卡历史页面')
  }
  if (result.retcode !== 0) {
    throw new Error(`API错误: ${result.message} (code: ${result.retcode})`)
  }

  const listLen = result.data?.list?.length || 0
  console.log('[API] fetchGachaPage: 返回记录数:', listLen)
  return result.data
}

// 单池翻页上限：正常玩家的记录量远低于此值（20 条/页 × 500 页 = 1 万条）。
// 作用是防止接口异常（end_id 不推进、返回重复页）时无限翻页把同步卡死。
const MAX_PAGES = 500

async function fetchAllGachaRecords(authParams, gachaType, onProgress, existingIds = new Set()) {
  console.log('[API] fetchAllGachaRecords: gachaType:', gachaType, 'existingIds:', existingIds.size)
  const allRecords = []
  const collectedIds = new Set()
  let page = 1
  let endId = '0'
  let lastEndId = null

  while (true) {
    if (page > MAX_PAGES) {
      console.warn('[API] fetchAllGachaRecords: 达到页数上限', MAX_PAGES, '，提前结束')
      break
    }

    const data = await fetchGachaPage(authParams, gachaType, page, 20, endId)
    if (!data.list || data.list.length === 0) break

    let hasExisting = false
    let freshCount = 0

    for (const record of data.list) {
      if (existingIds.has(record.id)) {
        hasExisting = true
        break
      }
      // 接口异常时可能重复返回同一批记录，本页内也要去重
      if (collectedIds.has(record.id)) continue
      collectedIds.add(record.id)
      allRecords.push(record)
      freshCount++
    }

    if (hasExisting) break

    // 整页都是已经收过的记录，说明游标没推进，继续翻只会重复
    if (freshCount === 0) {
      console.warn('[API] fetchAllGachaRecords: 整页重复，判定已到末尾')
      break
    }

    endId = data.list[data.list.length - 1].id
    // 游标没有前进说明接口在返回重复页，继续翻只会无限循环
    if (endId === lastEndId) {
      console.warn('[API] fetchAllGachaRecords: end_id 未推进，判定已到末尾')
      break
    }
    lastEndId = endId
    page++

    if (onProgress) onProgress(gachaType, page, allRecords.length)

    await new Promise(r => setTimeout(r, 500))
    if (page % 10 === 0) {
      await new Promise(r => setTimeout(r, 1500))
    }
  }

  console.log('[API] fetchAllGachaRecords: gachaType:', gachaType, '共', allRecords.length, '条新记录')
  return allRecords
}

async function fetchWikiIcons(game = 'zzz') {
  const gameConfig = GAMES[game] || GAMES.zzz
  const headers = {
    'Referer': 'https://act.mihoyo.com/',
  }

  const urls = gameConfig.iconApis || (gameConfig.iconApi ? [gameConfig.iconApi] : [])
  const icons = []

  for (const url of urls) {
    try {
      const result = await fetchJSON(url, headers)
      if (result.retcode !== 0) continue

      const topList = result.data.list
      if (!topList || topList.length === 0) continue

      if (game === 'genshin') {
        const category = topList[0]
        const name = category.name
        const typeMap = { '角色': 'avatar', '武器': 'weapon' }
        const itemType = typeMap[name] || 'item'
        if (category.list) {
          for (const item of category.list) {
            if (item.title && item.icon) {
              icons.push({
                alias_name: item.title,
                icon_url: item.icon,
                item_type: itemType,
              })
            }
          }
        }
      } else {
        const children = topList[0]?.children || []
        const typeMap = { 0: 'agent', 1: 'w-engine', 2: 'bangboo' }
        for (let idx = 0; idx < children.length; idx++) {
          const cat = children[idx]
          if (!cat || !cat.list) continue
          const itemType = typeMap[idx] || 'item'
          for (const item of cat.list) {
            const itemName = item.alias_name || item.title
            if (itemName && item.icon) {
              icons.push({
                alias_name: itemName,
                icon_url: item.icon,
                item_type: itemType,
              })
            }
          }
        }
      }
    } catch (e) {
      console.error('[API] fetchWikiIcons: 请求失败:', url, e.message)
    }
  }

  console.log('[API] fetchWikiIcons: game:', game, '共', icons.length, '个图标')
  return icons
}

async function fetchUidFromApi(authParams) {
  const gameBiz = authParams.game_biz
  const gameConfig = getGameByBiz(gameBiz) || GAMES.genshin
  const gachaTypes = Object.keys(gameConfig.pools).map(Number)
  console.log('[API] fetchUidFromApi: game_biz:', gameBiz, '卡池类型:', gachaTypes)

  for (const gachaType of gachaTypes) {
    try {
      const d = await fetchGachaPage(authParams, gachaType, 1, 1, '0')
      if (d.list && d.list.length > 0) {
        console.log('[API] fetchUidFromApi: 找到UID:', d.list[0].uid)
        return d.list[0].uid
      }
    } catch (e) {
      console.log('[API] fetchUidFromApi: gachaType', gachaType, '失败:', e.message)
    }
    await new Promise(r => setTimeout(r, 1500))
  }
  console.log('[API] fetchUidFromApi: 所有卡池均未找到UID')
  return null
}

// 图标 CDN（act-upload.mihoyo.com）不返回 Access-Control-Allow-Origin，
// 渲染进程里 <img crossOrigin> 会直接加载失败，html2canvas 也就画不出图标。
// 主进程没有跨域限制，统一在这里下载并转成 data URL 交给渲染进程，
// data URL 既不跨域也不会污染 canvas。
const iconDataUrlCache = new Map()

function fetchBinary(url, customHeaders = {}, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const req = transportFor(url).get(url, {
      timeout: 20000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'image/*,*/*',
        ...customHeaders,
      },
    }, res => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirectsLeft > 0) {
        res.resume()
        const next = new URL(res.headers.location, url).toString()
        resolve(fetchBinary(next, customHeaders, redirectsLeft - 1))
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error(`HTTP ${res.statusCode}`))
        return
      }
      const contentType = res.headers['content-type'] || 'image/png'
      const chunks = []
      res.on('data', c => chunks.push(c))
      res.on('error', reject)
      res.on('end', () => resolve({ contentType, buffer: Buffer.concat(chunks) }))
    })
    req.on('error', reject)
    req.on('timeout', () => {
      req.destroy()
      reject(new Error('请求超时'))
    })
  })
}

// 逐个下载图标，返回 { url: dataUrl }；失败的 URL 不出现在结果里
async function fetchIconDataUrls(urls) {
  const list = Array.isArray(urls) ? urls.filter(u => typeof u === 'string' && /^https?:/i.test(u)) : []
  const result = {}
  const pending = []

  for (const url of [...new Set(list)]) {
    if (iconDataUrlCache.has(url)) {
      result[url] = iconDataUrlCache.get(url)
      continue
    }
    pending.push(url)
  }

  const CONCURRENCY = 6
  let cursor = 0

  async function worker() {
    while (cursor < pending.length) {
      const url = pending[cursor++]
      try {
        const { contentType, buffer } = await fetchBinary(url)
        const dataUrl = `data:${contentType};base64,${buffer.toString('base64')}`
        iconDataUrlCache.set(url, dataUrl)
        result[url] = dataUrl
      } catch (e) {
        console.error('[API] fetchIconDataUrls 失败:', url, e.message)
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, pending.length) }, worker))
  return result
}

// 网络校时：读取 HTTP Date 响应头（秒级精度），返回 (网络时间 - 本地时间) 偏移毫秒数。
// 用于卡池相位判定，避免本地时钟不准导致跨期误判；全部失败返回 null（调用方退化为本地时间）
async function fetchServerTimeOffset() {
  const targets = [
    'https://api.mihoyo.com/',
    'https://public-operation-nap.mihoyo.com/',
    'https://www.baidu.com/',
  ]
  for (const url of targets) {
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 5000)
      const res = await fetch(url, {
        method: 'HEAD',
        headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' },
        signal: controller.signal,
      })
      clearTimeout(timer)
      const dateHeader = res.headers.get('date')
      if (!dateHeader) continue
      const serverMs = Date.parse(dateHeader)
      if (Number.isNaN(serverMs)) continue
      const offset = serverMs - Date.now()
      console.log('[API] fetchServerTimeOffset:', url, '偏移', offset, 'ms')
      return offset
    } catch (e) {
      // 尝试下一个源
    }
  }
  console.log('[API] fetchServerTimeOffset: 所有源均失败，使用本地时间')
  return null
}

module.exports = { fetchGachaPage, fetchAllGachaRecords, fetchWikiIcons, fetchUidFromApi, fetchServerTimeOffset, fetchIconDataUrls }
