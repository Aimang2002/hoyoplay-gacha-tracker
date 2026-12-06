const http = require('http')
const assert = require('assert')

// 所有用例都跑在本地临时 HTTP 服务上：
// 既覆盖了翻页/图标逻辑，又不需要联网，也不会碰真实游戏接口。

let pass = 0
let fail = 0

function check(name, ok, detail) {
  if (ok) {
    pass++
    console.log(`PASS ${name}`)
  } else {
    fail++
    console.log(`FAIL ${name}${detail ? ' — ' + detail : ''}`)
  }
}

function startServer(handler) {
  return new Promise(resolve => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function portOf(server) {
  return server.address().port
}

// 1x1 PNG
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64'
)

async function main() {
  const api = require('../electron/api')
  const { GAMES } = require('../electron/config')

  // ---------- 翻页 ----------
  let pageRequests = []
  let repeatCursor = false

  const gachaServer = await startServer((req, res) => {
    const u = new URL(req.url, 'http://localhost')
    const endId = u.searchParams.get('end_id')
    const page = Number(u.searchParams.get('page'))
    pageRequests.push({ endId, page })

    let list = []
    if (repeatCursor) {
      // 永远返回同一批 id 且 end_id 不推进：模拟接口异常
      list = [{ id: 'same-id', uid: '1', gacha_type: '1', item_id: '1', name: 'x', item_type: 'y', rank_type: '3', time: '2026-01-01 00:00:00' }]
    } else if (page <= 3) {
      list = [1, 2].map(n => ({
        id: `p${page}-${n}`, uid: '1', gacha_type: '1', item_id: '1',
        name: 'x', item_type: 'y', rank_type: '3', time: '2026-01-01 00:00:00',
      }))
    }

    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ retcode: 0, message: 'OK', data: { list } }))
  })

  const base = `http://127.0.0.1:${portOf(gachaServer)}/`
  GAMES.zzz.apiUrl = base

  const auth = { url: base + '?authkey=abc&game_biz=nap_cn&region=prod_gf_cn' }

  const records = await api.fetchAllGachaRecords(auth, 1, null, new Set())
  check('翻页抓取全部记录', records.length === 6, `实际 ${records.length}`)
  check('停止于空页', pageRequests.length === 4, `${pageRequests.length} 次请求`)

  pageRequests = []
  const ids = new Set(['p2-1'])
  const incremental = await api.fetchAllGachaRecords(auth, 1, null, ids)
  check('命中已有记录后停止', incremental.length === 2, `实际 ${incremental.length}`)

  // 游标不推进的保护：不能让同步无限循环
  repeatCursor = true
  pageRequests = []
  const started = Date.now()
  const guarded = await api.fetchAllGachaRecords(auth, 1, null, new Set())
  const elapsed = Date.now() - started
  check('end_id 不推进时不会无限翻页', pageRequests.length <= 2 && elapsed < 5000, `${pageRequests.length} 次请求 / ${elapsed}ms`)
  check('异常翻页不会产生重复记录堆积', guarded.length <= 1, `实际 ${guarded.length}`)
  repeatCursor = false

  gachaServer.close()

  // ---------- 图标转 data URL ----------
  let iconHits = 0
  const iconServer = await startServer((req, res) => {
    iconHits++
    if (req.url.startsWith('/missing')) {
      res.writeHead(404)
      res.end('nope')
      return
    }
    if (req.url.startsWith('/redirect')) {
      res.writeHead(302, { Location: '/img.png' })
      res.end()
      return
    }
    // 故意不带 Access-Control-Allow-Origin，复现真实 CDN 的情况
    res.writeHead(200, { 'Content-Type': 'image/png' })
    res.end(PNG)
  })

  const iconBase = `http://127.0.0.1:${portOf(iconServer)}`
  const urls = [
    `${iconBase}/img.png`,
    `${iconBase}/img.png`,
    `${iconBase}/missing.png`,
    `${iconBase}/redirect`,
    'not-a-url',
    null,
  ]

  iconHits = 0
  const map = await api.fetchIconDataUrls(urls)
  check('图标已转成 data URL', typeof map[`${iconBase}/img.png`] === 'string'
    && map[`${iconBase}/img.png`].startsWith('data:image/png;base64,'))
  check('data URL 内容正确', map[`${iconBase}/img.png`] === `data:image/png;base64,${PNG.toString('base64')}`)
  // img.png 去重后 1 次、missing 1 次、redirect 1 次、redirect 目标 1 次
  check('重复 URL 只请求一次', iconHits === 4, `实际请求 ${iconHits} 次`)
  check('404 的图标不出现在结果中', map[`${iconBase}/missing.png`] === undefined)
  check('非 http 地址被忽略', Object.keys(map).every(k => k.startsWith('http')))
  check('重定向被跟随', typeof map[`${iconBase}/redirect`] === 'string')

  iconHits = 0
  await api.fetchIconDataUrls([`${iconBase}/img.png`])
  check('缓存命中后不再重复下载', iconHits === 0, `实际请求 ${iconHits} 次`)

  iconServer.close()

  // 空输入
  const empty = await api.fetchIconDataUrls([])
  check('空输入返回空对象', Object.keys(empty).length === 0)
  const invalid = await api.fetchIconDataUrls(null)
  check('null 输入不会抛错', Object.keys(invalid).length === 0)

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch(e => {
  console.error('测试异常:', e)
  process.exit(1)
})
