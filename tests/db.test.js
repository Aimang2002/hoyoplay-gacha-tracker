const fs = require('fs')
const path = require('path')
const os = require('os')

// db.js 在纯 Node 下也可加载（electron 模块不是真 app 时会退化为开发态路径），
// 通过 initDB({ dbPath }) 指定临时库，避免碰用户数据。
const db = require('../electron/db')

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

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hoyo-db-'))
  const dbPath = path.join(dir, 'data', 'gacha.db')

  await db.initDB({ dbPath })
  check('初始化后数据库文件存在', fs.existsSync(dbPath))

  const uid = '169921306'
  db.upsertAccount(uid, 'key-1', 'cn_gf01', 'hk4e_cn', 'genshin')
  let accounts = db.getAccounts('genshin')
  check('写入账号', accounts.length === 1 && accounts[0].uid === uid)
  check('首次写入 last_sync_time 为空', accounts[0].last_sync_time === null)

  db.updateSyncTime(uid, 'genshin')
  accounts = db.getAccounts('genshin')
  const syncedAt = accounts[0].last_sync_time
  check('同步时间已记录', !!syncedAt)

  // 回归：旧实现用 INSERT OR REPLACE，会把 last_sync_time 清空
  db.upsertAccount(uid, 'key-2', 'cn_gf01', 'hk4e_cn', 'genshin')
  accounts = db.getAccounts('genshin')
  check(
    '再次写入账号不会丢失 last_sync_time',
    accounts[0].last_sync_time === syncedAt,
    `期望 ${syncedAt}，实际 ${accounts[0].last_sync_time}`
  )
  check('账号没有重复插入', accounts.length === 1)

  // 原子写：不应残留临时文件
  const leftovers = fs.readdirSync(path.dirname(dbPath)).filter(f => f.endsWith('.tmp'))
  check('保存后不留 .tmp 临时文件', leftovers.length === 0, leftovers.join(','))

  // 落盘后重新打开，数据仍在
  db.closeDB()
  await db.initDB({ dbPath })
  accounts = db.getAccounts('genshin')
  check('重新打开后账号仍存在', accounts.length === 1 && accounts[0].uid === uid)
  check('重新打开后同步时间仍在', accounts[0].last_sync_time === syncedAt)

  // 记录写入与查询
  db.insertGachaRecords([
    { id: 'rec-1', uid, gacha_type: '301', item_id: '1', name: '米提亚', item_type: '角色', rank_type: '5', time: '2026-11-10 22:23:00' },
    { id: 'rec-2', uid, gacha_type: '301', item_id: '2', name: '铁影阔剑', item_type: '武器', rank_type: '3', time: '2026-11-11 10:00:00' },
  ], 'genshin')
  check('写入抽卡记录', db.getGachaCountByType(uid, '301', 'genshin') === 2)
  check('当前计数正确', db.getCurrentPity(uid, '301', 5, 'genshin') === 1)

  // 重复写入应被忽略
  db.insertGachaRecords([
    { id: 'rec-1', uid, gacha_type: '301', item_id: '1', name: '米提亚', item_type: '角色', rank_type: '5', time: '2026-11-10 22:23:00' },
  ], 'genshin')
  check('重复记录不重复入库', db.getGachaCountByType(uid, '301', 'genshin') === 2)

  db.closeDB()

  // 损坏库恢复：写入垃圾字节后应能启动并备份原文件
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'hoyo-db-corrupt-'))
  const dbPath2 = path.join(dir2, 'data', 'gacha.db')
  fs.mkdirSync(path.dirname(dbPath2), { recursive: true })
  fs.writeFileSync(dbPath2, Buffer.from('this is definitely not a sqlite database at all'))

  let recovered = true
  try {
    await db.initDB({ dbPath: dbPath2 })
  } catch (e) {
    recovered = false
    console.log('   初始化异常:', e.message)
  }

  check('损坏的库不会导致启动失败', recovered)
  if (recovered) {
    const backups = fs.readdirSync(path.dirname(dbPath2)).filter(f => f.includes('.corrupt-'))
    check('损坏的库已备份', backups.length === 1, backups.join(','))
    check('重建后的库可用', db.getAccounts('genshin').length === 0)
    db.upsertAccount('1', 'k', 'r', 'b', 'zzz')
    check('重建后仍可正常写入', db.getAccounts('zzz').length === 1)
    db.closeDB()
  }

  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(dir2, { recursive: true, force: true })

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch(e => {
  console.error('测试异常:', e)
  process.exit(1)
})
