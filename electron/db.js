const initSqlJs = require('sql.js')
const path = require('path')
const fs = require('fs')
const { GAMES } = require('./config')

// 打包判断：db.js 也会在纯 Node 环境下被测试直接 require（此时 electron 模块不是真正的 app）
let electronApp = null
try {
  const electron = require('electron')
  electronApp = electron && electron.app ? electron.app : null
} catch (e) {}

function isPackagedApp() {
  return !!(electronApp && electronApp.isPackaged)
}

let db
let dbPath

const TABLE_SCHEMAS = {
  accounts: (table) => `
    CREATE TABLE IF NOT EXISTS ${table} (
      uid TEXT NOT NULL,
      authkey TEXT NOT NULL,
      region TEXT NOT NULL,
      game_biz TEXT NOT NULL,
      last_sync_time DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(uid)
    )`,
  gacha_records: (table) => `
    CREATE TABLE IF NOT EXISTS ${table} (
      id TEXT PRIMARY KEY,
      uid TEXT NOT NULL,
      gacha_type TEXT NOT NULL,
      item_id TEXT NOT NULL,
      item_name TEXT NOT NULL,
      item_type TEXT NOT NULL,
      rank_type INTEGER NOT NULL,
      gacha_time DATETIME NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`,
  icons: (table) => `
    CREATE TABLE IF NOT EXISTS ${table} (
      alias_name TEXT NOT NULL,
      icon_url TEXT NOT NULL,
      item_type TEXT NOT NULL,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(alias_name)
    )`,
}

const TABLE_INDEXES = {
  gacha_records: (table) => [
    `CREATE INDEX IF NOT EXISTS idx_${table}_uid ON ${table}(uid)`,
    `CREATE INDEX IF NOT EXISTS idx_${table}_type ON ${table}(gacha_type)`,
    `CREATE INDEX IF NOT EXISTS idx_${table}_rank ON ${table}(rank_type)`,
    `CREATE INDEX IF NOT EXISTS idx_${table}_time ON ${table}(gacha_time)`,
  ],
  accounts: () => [],
  icons: () => [],
}

const GAMES_LIST = ['zzz', 'genshin']

function tbl(game, base) {
  if (!GAMES_LIST.includes(game)) {
    throw new Error(`Invalid game: ${game}`)
  }
  if (!TABLE_SCHEMAS[base]) {
    throw new Error(`Invalid table base: ${base}`)
  }
  return `${game}_${base}`
}

// 卡池类型聚合：config 中 typeGroups 定义的分组（如原神 301+400）展开为多个 gacha_type 一起查询
function gachaTypesFor(game, gachaType) {
  const gameConfig = GAMES[game] || {}
  const group = gameConfig.typeGroups && gameConfig.typeGroups[String(gachaType)]
  return group ? group.map(String) : [String(gachaType)]
}

function inPlaceholders(count) {
  return `(${Array(count).fill('?').join(',')})`
}

// 落盘必须是原子的：直接覆盖写会在写一半时被强杀（关窗口、断电）留下半截文件，
// 而整个库每次操作都要重新导出写盘，命中概率并不低。先写临时文件再 rename，
// 同盘 rename 在 Windows 上也是原子替换。
function saveDB() {
  if (!db) return
  const buffer = Buffer.from(db.export())
  const tmpPath = `${dbPath}.tmp`

  try {
    const fd = fs.openSync(tmpPath, 'w')
    try {
      fs.writeSync(fd, buffer, 0, buffer.length)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    fs.renameSync(tmpPath, dbPath)
  } catch (e) {
    console.error('[DB] 保存数据库失败:', e.message)
    try { fs.unlinkSync(tmpPath) } catch (e2) {}
  }
}

function tableExists(tableName) {
  const result = db.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='${tableName}'`)
  return result.length > 0 && result[0].values.length > 0
}

function tableHasColumn(tableName, columnName) {
  const result = db.exec(`PRAGMA table_info(${tableName})`)
  if (result.length === 0) return false
  return result[0].values.some(row => row[1] === columnName)
}

function migrateOldTables() {
  const oldTables = ['accounts', 'gacha_records', 'icons']
  const hasOld = oldTables.some(t => tableExists(t))
  if (!hasOld) return

  console.log('[DB] 检测到旧版统一表，开始迁移...')

  try {
    db.run('BEGIN TRANSACTION')

    for (const base of oldTables) {
      if (!tableExists(base)) continue

      const hasGameColumn = tableHasColumn(base, 'game')
      const targetGames = hasGameColumn ? GAMES_LIST : ['zzz']

      if (hasGameColumn) {
        const unknownGames = queryOne(
          `SELECT COUNT(*) as count FROM ${base} WHERE game IS NULL OR game NOT IN (?, ?)`,
          GAMES_LIST
        )
        if (unknownGames && unknownGames.count > 0) {
          throw new Error(`${base} contains unsupported game values`)
        }
      }

      for (const game of targetGames) {
        const newTable = tbl(game, base)
        db.run(TABLE_SCHEMAS[base](newTable))
        ;(TABLE_INDEXES[base](newTable) || []).forEach(idx => db.run(idx))

        const filter = hasGameColumn ? ' WHERE game = ?' : ''
        const params = hasGameColumn ? [game] : []

        if (base === 'accounts') {
          db.run(`INSERT OR IGNORE INTO ${newTable} (uid, authkey, region, game_biz, last_sync_time, created_at)
            SELECT uid, authkey, region, game_biz, last_sync_time, created_at FROM ${base}${filter}`, params)
        } else if (base === 'gacha_records') {
          db.run(`INSERT OR IGNORE INTO ${newTable} (id, uid, gacha_type, item_id, item_name, item_type, rank_type, gacha_time, created_at)
            SELECT id, uid, gacha_type, item_id, item_name, item_type, rank_type, gacha_time, created_at FROM ${base}${filter}`, params)
        } else if (base === 'icons') {
          db.run(`INSERT OR IGNORE INTO ${newTable} (alias_name, icon_url, item_type, updated_at)
            SELECT alias_name, icon_url, item_type, updated_at FROM ${base}${filter}`, params)
        }
      }
    }

    for (const t of oldTables) {
      if (tableExists(t)) {
        db.run(`DROP TABLE IF EXISTS ${t}`)
      }
    }

    db.run('COMMIT')
    saveDB()
    console.log('[DB] 旧表迁移完成')
  } catch (e) {
    try { db.run('ROLLBACK') } catch (rollbackError) {}
    console.error('[DB] 旧表迁移失败，已保留旧表:', e.message)
  }
}

async function initDB(options = {}) {
  const projectRoot = isPackagedApp() ? path.dirname(process.execPath) : path.join(__dirname, '..')
  dbPath = options.dbPath || path.join(projectRoot, 'data', 'gacha.db')

  const dataDir = path.dirname(dbPath)
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true })
  }

  let wasmPath
  if (isPackagedApp()) {
    wasmPath = path.join(process.resourcesPath, 'sql-wasm.wasm')
  } else {
    wasmPath = path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm')
  }
  const SQL = await initSqlJs({ locateFile: () => wasmPath })

  const isNewDB = !fs.existsSync(dbPath)
  if (isNewDB) {
    db = new SQL.Database()
  } else {
    const fileBuffer = fs.readFileSync(dbPath)
    try {
      db = new SQL.Database(fileBuffer)
      assertDatabaseHealthy()
    } catch (e) {
      // 库损坏时不能让整个程序起不来：备份原文件后重建空库，至少还能继续用
      const backupPath = `${dbPath}.corrupt-${Date.now()}`
      try {
        fs.renameSync(dbPath, backupPath)
        console.error('[DB] 数据库损坏，已备份到', backupPath, '并重建空库:', e.message)
      } catch (renameError) {
        console.error('[DB] 数据库损坏且备份失败:', renameError.message)
      }
      db = new SQL.Database()
    }
  }

  for (const game of GAMES_LIST) {
    for (const [base, schemaFn] of Object.entries(TABLE_SCHEMAS)) {
      const table = tbl(game, base)
      db.run(schemaFn(table))
      ;(TABLE_INDEXES[base](table) || []).forEach(idx => db.run(idx))
    }
  }

  if (!isNewDB) {
    migrateOldTables()
  }

  saveDB()
}

// 截断或损坏的 SQLite 文件可能仍能打开，但读表时才暴露；提前做一次完整性检查
function assertDatabaseHealthy() {
  const result = db.exec('PRAGMA integrity_check')
  const value = result.length > 0 && result[0].values.length > 0 ? result[0].values[0][0] : 'ok'
  if (String(value).toLowerCase() !== 'ok') {
    throw new Error(`integrity_check 未通过: ${value}`)
  }
}

function closeDB() {
  if (db) {
    saveDB()
    db.close()
  }
}

function queryAll(sql, params = []) {
  const stmt = db.prepare(sql)
  if (params.length > 0) stmt.bind(params)
  const results = []
  while (stmt.step()) {
    results.push(stmt.getAsObject())
  }
  stmt.free()
  return results
}

function queryOne(sql, params = []) {
  const results = queryAll(sql, params)
  return results.length > 0 ? results[0] : null
}

function getAccounts(game = 'zzz') {
  return queryAll(`SELECT uid, region, game_biz, last_sync_time FROM ${tbl(game, 'accounts')}`, [])
}

// 用 UPSERT 而非 INSERT OR REPLACE：后者会删行重建，
// 把 last_sync_time 和 created_at 一起丢掉（同步中途失败就再也恢复不回来）。
function upsertAccount(uid, authkey, region, gameBiz, game = 'zzz') {
  const table = tbl(game, 'accounts')
  db.run(`INSERT INTO ${table} (uid, authkey, region, game_biz, last_sync_time, created_at)
    VALUES (?, ?, ?, ?, NULL, CURRENT_TIMESTAMP)
    ON CONFLICT(uid) DO UPDATE SET
      authkey = excluded.authkey,
      region = excluded.region,
      game_biz = excluded.game_biz`,
    [uid, authkey, region, gameBiz])
  saveDB()
}

function upsertIcons(icons, game = 'zzz') {
  const table = tbl(game, 'icons')
  for (const item of icons) {
    db.run(`INSERT OR REPLACE INTO ${table} (alias_name, icon_url, item_type, updated_at)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
      [item.alias_name, item.icon_url, item.item_type])
  }
  saveDB()
}

function insertGachaRecords(records, game = 'zzz') {
  const table = tbl(game, 'gacha_records')
  for (const r of records) {
    db.run(`INSERT OR IGNORE INTO ${table} (id, uid, gacha_type, item_id, item_name, item_type, rank_type, gacha_time)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.id, r.uid, r.gacha_type, r.item_id, r.name, r.item_type, parseInt(r.rank_type), r.time])
  }
  saveDB()
}

function getExistingIds(uid, gachaType, game = 'zzz') {
  const types = gachaTypesFor(game, gachaType)
  const rows = queryAll(
    `SELECT id FROM ${tbl(game, 'gacha_records')} WHERE uid = ? AND gacha_type IN ${inPlaceholders(types.length)}`,
    [uid, ...types]
  )
  return new Set(rows.map(r => r.id))
}

function getGachaStats(uid, gachaType, minRank = 3, game = 'zzz') {
  const types = gachaTypesFor(game, gachaType)
  return queryAll(
    `SELECT item_name, rank_type, COUNT(*) as count
     FROM ${tbl(game, 'gacha_records')}
     WHERE uid = ? AND gacha_type IN ${inPlaceholders(types.length)} AND rank_type >= ?
     GROUP BY item_name, rank_type
     ORDER BY rank_type DESC, count DESC`,
    [uid, ...types, minRank]
  )
}

function getTimeline(uid, gachaType, minRank = 4, game = 'zzz') {
  const types = gachaTypesFor(game, gachaType)
  return queryAll(
    `SELECT item_name, gacha_time, rank_type, gacha_type, id
     FROM ${tbl(game, 'gacha_records')}
     WHERE uid = ? AND gacha_type IN ${inPlaceholders(types.length)} AND rank_type >= ?
     ORDER BY gacha_time ASC, id ASC`,
    [uid, ...types, minRank]
  )
}

function getAllOrderedIds(uid, gachaType, game = 'zzz') {
  const types = gachaTypesFor(game, gachaType)
  return queryAll(
    `SELECT id FROM ${tbl(game, 'gacha_records')}
     WHERE uid = ? AND gacha_type IN ${inPlaceholders(types.length)}
     ORDER BY gacha_time ASC, id ASC`,
    [uid, ...types]
  )
}

function getIconMap(game = 'zzz') {
  const rows = queryAll(`SELECT alias_name, icon_url FROM ${tbl(game, 'icons')}`, [])
  const map = {}
  for (const row of rows) {
    map[row.alias_name] = row.icon_url
    map[`\u300c${row.alias_name}\u300d`] = row.icon_url
  }
  return map
}

function updateSyncTime(uid, game = 'zzz') {
  db.run(`UPDATE ${tbl(game, 'accounts')} SET last_sync_time = CURRENT_TIMESTAMP WHERE uid = ?`, [uid])
  saveDB()
}

function getGachaCountByType(uid, gachaType, game = 'zzz') {
  const types = gachaTypesFor(game, gachaType)
  const row = queryOne(
    `SELECT COUNT(*) as count FROM ${tbl(game, 'gacha_records')} WHERE uid = ? AND gacha_type IN ${inPlaceholders(types.length)}`,
    [uid, ...types]
  )
  return row ? row.count : 0
}

function getGachaCountByRank(uid, gachaType, rankType, game = 'zzz') {
  const types = gachaTypesFor(game, gachaType)
  const row = queryOne(
    `SELECT COUNT(*) as count FROM ${tbl(game, 'gacha_records')} WHERE uid = ? AND gacha_type IN ${inPlaceholders(types.length)} AND rank_type = ?`,
    [uid, ...types, rankType]
  )
  return row ? row.count : 0
}

// 数据驱动的卡池清单：按配置顺序返回该账号有记录的卡池（主类型聚合 typeGroups 成员），
// 并附带配置外、未被分组吸收的类型，避免未来新卡池数据不可见
function getPoolCounts(uid, game = 'zzz') {
  const rows = queryAll(
    `SELECT gacha_type, COUNT(*) as count FROM ${tbl(game, 'gacha_records')} WHERE uid = ? GROUP BY gacha_type`,
    [uid]
  )
  const gameConfig = GAMES[game] || {}
  const typeGroups = gameConfig.typeGroups || {}

  const raw = {}
  for (const row of rows) raw[String(row.gacha_type)] = row.count

  const result = []
  const merged = new Set()
  for (const primary of Object.keys(gameConfig.pools || {})) {
    const members = typeGroups[primary] || [primary]
    let count = 0
    for (const m of members) {
      merged.add(String(m))
      count += raw[String(m)] || 0
    }
    if (count > 0) result.push({ gacha_type: String(primary), count })
  }
  for (const t of Object.keys(raw)) {
    if (!merged.has(t)) result.push({ gacha_type: t, count: raw[t] })
  }
  return result
}

function getCurrentPity(uid, gachaType, minRank, game = 'zzz') {
  const types = gachaTypesFor(game, gachaType)
  const inClause = inPlaceholders(types.length)
  const allIds = queryAll(
    `SELECT id FROM ${tbl(game, 'gacha_records')} WHERE uid = ? AND gacha_type IN ${inClause} ORDER BY gacha_time ASC, id ASC`,
    [uid, ...types]
  )
  if (allIds.length === 0) return 0

  const lastHit = queryOne(
    `SELECT id FROM ${tbl(game, 'gacha_records')}
     WHERE uid = ? AND gacha_type IN ${inClause} AND rank_type >= ?
     ORDER BY gacha_time DESC, id DESC LIMIT 1`,
    [uid, ...types, minRank]
  )
  if (!lastHit) return allIds.length

  const hitIndex = allIds.findIndex(r => r.id === lastHit.id)
  if (hitIndex === -1) return allIds.length
  return allIds.length - hitIndex - 1
}

function getConsecutiveLosses(uid, gachaType, topRank, standardItems, game = 'zzz') {
  if (!standardItems || standardItems.length === 0) return 0
  if (game !== 'genshin') return 0

  const cutoffDate = '2024-08-28'
  const types = gachaTypesFor(game, gachaType)

  const topRecords = queryAll(
    `SELECT item_name, gacha_time FROM ${tbl(game, 'gacha_records')}
     WHERE uid = ? AND gacha_type IN ${inPlaceholders(types.length)} AND rank_type >= ? AND gacha_time > ?
     ORDER BY gacha_time ASC, id ASC`,
    [uid, ...types, topRank, cutoffDate]
  )

  if (topRecords.length === 0) return 0

  const isLoss = (name) => standardItems.includes(name)

  let isGuaranteed = false
  let consecutiveLosses = 0

  for (let i = 0; i < topRecords.length; i++) {
    const isStandard = isLoss(topRecords[i].item_name)

    if (isGuaranteed) {
      if (!isStandard) {
        isGuaranteed = false
      }
    } else {
      if (isStandard) {
        consecutiveLosses++
        isGuaranteed = true
      } else {
        consecutiveLosses = 0
      }
    }
  }

  if (isGuaranteed) return 0

  return consecutiveLosses
}

module.exports = {
  initDB, closeDB, getAccounts, upsertAccount, upsertIcons,
  insertGachaRecords, getExistingIds, getGachaStats, getTimeline, getIconMap,
  updateSyncTime, getGachaCountByType, getGachaCountByRank, getPoolCounts,
  getCurrentPity, getAllOrderedIds, getConsecutiveLosses
}
