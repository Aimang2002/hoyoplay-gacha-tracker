import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import TitleBar from './components/TitleBar'
import GachaPieChart from './components/GachaPieChart'
import STimeline from './components/STimeline'
import ShareExport from './components/ShareExport'
import GameSelector from './components/GameSelector'
import { GAME_CONFIG } from './config'

export default function App() {
  const [currentGame, setCurrentGame] = useState('zzz')
  const [accounts, setAccounts] = useState([])
  const [currentUid, setCurrentUid] = useState(null)
  const [syncing, setSyncing] = useState(false)
  const [syncProgress, setSyncProgress] = useState(null)
  const [activePool, setActivePool] = useState(null)
  const [rankFilter, setRankFilter] = useState(null)
  const [timelineData, setTimelineData] = useState({})
  const [countData, setCountData] = useState({})
  const [poolCountsList, setPoolCountsList] = useState([])
  const [iconMap, setIconMap] = useState({})
  const [pityData, setPityData] = useState({})
  const [rankPityData, setRankPityData] = useState({})
  const [lossData, setLossData] = useState({})

  const [switchingUid, setSwitchingUid] = useState(null)

  // 自动切换游戏时的轻提示
  const [notice, setNotice] = useState(null)
  const noticeTimer = useRef(null)
  const showNotice = useCallback((text) => {
    setNotice(text)
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(null), 6000)
  }, [])
  useEffect(() => () => {
    if (noticeTimer.current) clearTimeout(noticeTimer.current)
  }, [])

  // 网络时间偏移（主进程校时），失败为 0 退化为本地时间；用于卡池相位判定
  const [serverTimeOffset, setServerTimeOffset] = useState(0)
  useEffect(() => {
    let cancelled = false
    const load = async () => {
      try {
        const res = await window.electronAPI.getServerTime()
        if (!cancelled && res && typeof res.offset === 'number') {
          setServerTimeOffset(res.offset)
        }
      } catch (e) {}
    }
    load()
    const timer = setInterval(load, 30 * 60 * 1000)
    return () => { cancelled = true; clearInterval(timer) }
  }, [])

  const gameConfig = GAME_CONFIG[currentGame]
  const GACHA_POOLS = gameConfig.pools
  const RANK_FILTERS = gameConfig.rankFilters

  // Initialize active pool and rank filter when game changes
  useEffect(() => {
    if (GACHA_POOLS.length > 0 && !GACHA_POOLS.find(p => p.type === activePool)) {
      setActivePool(GACHA_POOLS[0].type)
    }
    if (RANK_FILTERS.length > 0 && !RANK_FILTERS.find(f => f.value === rankFilter)) {
      setRankFilter(RANK_FILTERS[0].value)
    }
  }, [currentGame, GACHA_POOLS, RANK_FILTERS])

  const loadAccounts = useCallback(async (game = currentGame) => {
    const accs = await window.electronAPI.getAccounts(game)
    setAccounts(accs)
    return accs
  }, [currentGame])

  const loadIconMap = useCallback(async (game = currentGame) => {
    const map = await window.electronAPI.getIconMap(game)
    setIconMap(map)
  }, [currentGame])

  const loadStats = useCallback(async (overrideUid, game = currentGame, overrideRankFilter) => {
    const uid = overrideUid || currentUid
    const minRank = overrideRankFilter || rankFilter
    if (!uid) return
    // 卡池清单由数据驱动：只加载该账号有记录的卡池
    const poolCounts = await window.electronAPI.getPoolCounts(uid, game)
    setPoolCountsList(poolCounts)

    const newTimeline = {}
    const newCounts = {}

    for (const pc of poolCounts) {
      const type = pc.gacha_type
      const timeline = await window.electronAPI.getTimeline(uid, type, minRank, game)
      newTimeline[type] = timeline

      const counts = await window.electronAPI.getGachaCount(uid, type, game)
      newCounts[type] = counts
    }

    setTimelineData(newTimeline)
    setCountData(newCounts)
  }, [currentUid, rankFilter, currentGame])

  const loadPity = useCallback(async (overrideUid, game = currentGame) => {
    const uid = overrideUid || currentUid
    if (!uid) return
    // 保底计数始终基于最高稀有度，不随筛选条件变化
    const topRank = game === 'genshin' ? 5 : 4
    const newPity = {}
    for (const pool of GAME_CONFIG[game].pools) {
      const pity = await window.electronAPI.getCurrentPity(uid, pool.type, topRank, game)
      newPity[pool.type] = pity
    }
    setPityData(newPity)
  }, [currentUid, currentGame])

  const loadRankPity = useCallback(async (overrideUid, overrideRankFilter, game = currentGame) => {
    const uid = overrideUid || currentUid
    const minRank = overrideRankFilter || rankFilter
    if (!uid || !minRank) return
    const newPity = {}
    for (const pool of GAME_CONFIG[game].pools) {
      const pity = await window.electronAPI.getCurrentPity(uid, pool.type, minRank, game)
      newPity[pool.type] = pity
    }
    setRankPityData(newPity)
  }, [currentUid, rankFilter, currentGame])

  const loadLosses = useCallback(async (overrideUid, game = currentGame) => {
    const uid = overrideUid || currentUid
    if (!uid) return
    const newLoss = {}
    for (const pool of GAME_CONFIG[game].pools) {
      const losses = await window.electronAPI.getConsecutiveLosses(uid, pool.type, game)
      newLoss[pool.type] = losses
    }
    setLossData(newLoss)
  }, [currentUid, currentGame])

  // 启动时探测一次：哪个游戏的会话日志仍在写入，就默认展示哪个游戏
  useEffect(() => {
    let cancelled = false

    const bootstrap = async () => {
      let game = 'zzz'
      let detection = null

      try {
        detection = await window.electronAPI.detectActiveGame()
      } catch (e) {}

      if (!cancelled && detection && detection.game && detection.game !== game) {
        game = detection.game
        setCurrentGame(game)
        setActivePool(GAME_CONFIG[game].pools[0].type)
        setRankFilter(GAME_CONFIG[game].rankFilters[0].value)

        const info = (detection.candidates || []).find(c => c.game === game)
        const gameName = GAME_CONFIG[game].name
        showNotice(info && info.hasAuth
          ? `检测到正在运行《${gameName}》，已自动切换`
          : `检测到正在运行《${gameName}》，请在游戏内打开抽卡历史页面后再同步`)
      }

      if (cancelled) return

      const accs = await window.electronAPI.getAccounts(game)
      if (cancelled) return
      setAccounts(accs)
      if (accs.length > 0) setCurrentUid(accs[0].uid)

      const map = await window.electronAPI.getIconMap(game)
      if (!cancelled) setIconMap(map)
    }

    bootstrap()
    return () => { cancelled = true }
  }, [showNotice])

  useEffect(() => {
    if (currentUid && !switchingUid) loadStats()
  }, [currentUid, rankFilter, loadStats])

  useEffect(() => {
    if (currentUid && !switchingUid) loadPity()
  }, [currentUid, loadPity])

  useEffect(() => {
    if (currentUid && !switchingUid) loadRankPity()
  }, [currentUid, rankFilter, loadRankPity])

  useEffect(() => {
    if (currentUid && !switchingUid) loadLosses()
  }, [currentUid, loadLosses])

  useEffect(() => {
    const cleanup1 = window.electronAPI.onSyncProgress((data) => {
      setSyncProgress(data)
    })
    const cleanup2 = window.electronAPI.onWindowStateChanged(() => {})
    return () => {
      cleanup1()
      cleanup2()
    }
  }, [])

  const handleSync = async () => {
    setSyncing(true)
    setSyncProgress(null)
    // autoGame：交给主进程判断当前在玩哪款游戏，必要时自动切换后同步
    const result = await window.electronAPI.syncData(currentGame, { autoGame: true })
    setSyncing(false)
    setSyncProgress(null)

    const targetGame = (result && result.game) || currentGame
    const targetName = GAME_CONFIG[targetGame].name
    const switchedGame = targetGame !== currentGame

    if (!result || result.error) {
      // 失败时也切到实际检测到的游戏，避免错误信息指向用户并未在玩的那一款
      if (switchedGame) await handleGameSwitch(targetGame, { force: true })
      alert(`同步失败: ${result ? result.error : '未知错误'}`)
      return
    }

    // 切过游戏时，后面的加载必须用新游戏的首个 uid。
    // 不能沿用闭包里的 currentUid —— 那是上一款游戏的 uid，查新游戏的表只会得到空结果。
    let activeUid = currentUid
    if (switchedGame) {
      activeUid = await handleGameSwitch(targetGame, { force: true })
      showNotice(`检测到正在运行《${targetName}》，已自动切换到该游戏并完成同步`)
    }

    const syncUid = result.uid || activeUid
    if (syncUid) {
      setSwitchingUid(syncUid)
      setCurrentUid(syncUid)
    }

    // 切过游戏时，筛选档位要按目标游戏的配置取，不能沿用上一款游戏的
    const rankForLoad = targetGame === currentGame
      ? rankFilter
      : GAME_CONFIG[targetGame].rankFilters[0].value

    await loadAccounts(targetGame)
    await loadIconMap(targetGame)

    // 该游戏没有任何账号可展示：渲染空态即可，不要拿旧 uid 去查新游戏的表
    if (!syncUid) {
      setTimelineData({})
      setCountData({})
      setPoolCountsList([])
      setPityData({})
      setRankPityData({})
      setLossData({})
      setSwitchingUid(null)
      return
    }

    await loadStats(syncUid, targetGame, rankForLoad)
    await loadPity(syncUid, targetGame)
    await loadRankPity(syncUid, rankForLoad, targetGame)
    await loadLosses(syncUid, targetGame)
    setSwitchingUid(null)
  }

  const handleAccountSwitch = async (uid) => {
    if (uid === currentUid) return
    setSwitchingUid(uid)
    setCurrentUid(uid)
    setTimelineData({})
    setCountData({})
    setPoolCountsList([])
    setPityData({})
    setRankPityData({})
    setLossData({})
    await loadStats(uid)
    await loadPity(uid)
    await loadRankPity(uid)
    await loadLosses(uid)
    setSwitchingUid(null)
  }

  const [timelineReady, setTimelineReady] = useState(true)

  // force：同步后自动切换时使用。此时必须完成切换，不能被动画状态拦下
  // 返回切换后该游戏的首个 uid，供调用方避免继续用上一款游戏的旧 uid
  const handleGameSwitch = async (newGame, options = {}) => {
    const force = !!options.force
    if (newGame === currentGame) return currentUid
    if (!force && slidePhase !== 'idle') return currentUid
    const direction = newGame === 'genshin' ? 'left' : 'right'

    setTimelineFade('hidden')
    await new Promise(r => setTimeout(r, 100))

    setSlideDirection(direction)
    setSlidePhase('out')
    setTitleRoll('out')
    setTimelineReady(false)

    await new Promise(r => setTimeout(r, 450))

    setCurrentGame(newGame)
    setTimelineData({})
    setCountData({})
    setPoolCountsList([])
    setPityData({})
    setRankPityData({})
    setLossData({})
    setActivePool(GAME_CONFIG[newGame].pools[0].type)
    setRankFilter(GAME_CONFIG[newGame].rankFilters[0].value)

    const gameAccounts = await window.electronAPI.getAccounts(newGame)
    setAccounts(gameAccounts)

    if (gameAccounts.length > 0) {
      setCurrentUid(gameAccounts[0].uid)
    } else {
      setCurrentUid(null)
    }

    const map = await window.electronAPI.getIconMap(newGame)
    setIconMap(map)

    setSlidePhase('prep')
    setTitleRoll('prep')

    await new Promise(r => setTimeout(r, 30))

    setSlidePhase('in')
    setTitleRoll('in')

    await new Promise(r => setTimeout(r, 500))

    setSlidePhase('idle')
    setSlideDirection(null)
    setTitleRoll('idle')
    setTimelineFade('visible')
    setTimelineReady(true)

    return gameAccounts.length > 0 ? gameAccounts[0].uid : null
  }

  const [uidDropdownOpen, setUidDropdownOpen] = useState(false)
  const uidDropdownRef = useRef(null)
  const [slidePhase, setSlidePhase] = useState('idle')
  const [slideDirection, setSlideDirection] = useState(null)
  const [titleRoll, setTitleRoll] = useState('idle')
  const [timelineFade, setTimelineFade] = useState('visible')

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (uidDropdownRef.current && !uidDropdownRef.current.contains(e.target)) {
        setUidDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  // 当前卡池的保底判定规则（按池区分大小保底可判性、保底上限、是否显示捕获明光）；
  // 原神附带卡池相位表，用于命定值轮换判定
  const basePityRule = (gameConfig.pityRules || {})[activePool]
    || { type: 'up', pityMax: gameConfig.pityMax, standardItems: [] }
  const activePityRule = gameConfig.phaseSchedule
    ? { ...basePityRule, phaseSchedule: gameConfig.phaseSchedule }
    : basePityRule

  // 展示卡池 = 有记录的卡池（顺序按配置数组，配置外类型排在最后并兜底命名）。
  // 必须 memo：这里每次渲染都会产生新数组，若直接传下去会让饼图无条件重建并重播动画。
  const displayPools = useMemo(() => [...poolCountsList]
    .sort((a, b) => {
      const ia = GACHA_POOLS.findIndex(p => p.type === a.gacha_type)
      const ib = GACHA_POOLS.findIndex(p => p.type === b.gacha_type)
      if (ia === -1 && ib === -1) return String(a.gacha_type).localeCompare(String(b.gacha_type))
      if (ia === -1) return 1
      if (ib === -1) return -1
      return ia - ib
    })
    .map(pc => {
      const known = GACHA_POOLS.find(p => p.type === pc.gacha_type)
      return { type: pc.gacha_type, name: known ? known.name : `卡池 ${pc.gacha_type}` }
    }), [poolCountsList, GACHA_POOLS])

  // 当前选中卡池无数据时，自动切到第一个有数据的卡池
  useEffect(() => {
    if (displayPools.length === 0) return
    if (!displayPools.find(p => p.type === activePool)) {
      setActivePool(displayPools[0].type)
    }
  }, [displayPools, activePool])

  const rankColors = gameConfig.rankConfig

  // 每个卡池的计数值对象：稳定引用，避免饼图因对象重建而重播动画
  const poolViewData = useMemo(() => displayPools.map(pool => {
    const poolCounts = countData[pool.type] || {}
    const counts = { total: poolCounts.total || 0 }
    for (const rank of Object.keys(rankColors)) {
      counts[`rank${rank}Count`] = poolCounts[`rank${rank}Count`] || 0
    }
    return { pool, counts }
  }), [displayPools, countData, rankColors])

  const slideStyle = (() => {
    const outDuration = '0.45s'
    const inDuration = '0.5s'
    const outEasing = 'cubic-bezier(0.55, 0, 1, 0.45)'
    const inEasing = 'cubic-bezier(0.16, 1, 0.3, 1)'
    switch (slidePhase) {
      case 'out':
        return {
          transform: slideDirection === 'left'
            ? 'translateX(-105%) scale(0.88) rotate(-2deg)'
            : 'translateX(105%) scale(0.88) rotate(2deg)',
          transition: `transform ${outDuration} ${outEasing}`,
        }
      case 'prep':
        return {
          transform: slideDirection === 'left'
            ? 'translateX(105%) scale(0.88) rotate(2deg)'
            : 'translateX(-105%) scale(0.88) rotate(-2deg)',
          transition: 'none',
        }
      case 'in':
        return {
          transform: 'translateX(0) scale(1) rotate(0deg)',
          transition: `transform ${inDuration} ${inEasing}`,
        }
      default:
        return {}
    }
  })()

  const rollerStyle = (() => {
    const outDuration = '0.25s'
    const inDuration = '0.35s'
    switch (titleRoll) {
      case 'out':
        return {
          transform: 'translateY(-130%) scale(0.85)',
          opacity: 0,
          transition: `transform ${outDuration} cubic-bezier(0.55, 0, 1, 0.45), opacity ${outDuration} ease-in`,
        }
      case 'prep':
        return {
          transform: 'translateY(130%) scale(0.85)',
          opacity: 0,
          transition: 'none',
        }
      case 'in':
        return {
          transform: 'translateY(0) scale(1)',
          opacity: 1,
          transition: `transform ${inDuration} cubic-bezier(0.16, 1, 0.3, 1), opacity ${inDuration} ease-out`,
        }
      default:
        return {}
    }
  })()

  const timelineFadeStyle = (() => {
    switch (timelineFade) {
      case 'hidden':
        return {
          opacity: 0,
          transform: 'translateY(12px)',
          transition: 'opacity 0.1s ease-out, transform 0.1s ease-out',
        }
      default:
        return {
          opacity: 1,
          transform: 'translateY(0)',
          transition: 'opacity 0.2s ease-in, transform 0.2s ease-out',
        }
    }
  })()

  return (
    <div className="app">
      {syncing && (
        <div className="sync-overlay">
          <div className="loader">
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
            <div className="text"><span>SYNCING..</span></div>
          </div>
        </div>
      )}
      <TitleBar />

      {notice && (
        <div className="auto-switch-toast">
          <span className="auto-switch-dot" />
          {notice}
        </div>
      )}

      <div className="toolbar">
        <div className="toolbar-left">
          <GameSelector currentGame={currentGame} onGameChange={handleGameSwitch} />
          <div className="app-title-roller">
            <h1 className="app-title" style={rollerStyle}>{gameConfig.name} · 抽卡统计</h1>
          </div>
          {accounts.length > 0 && (
            <div className="uid-selector" ref={uidDropdownRef}>
              <button
                className={`uid-selector-trigger ${uidDropdownOpen ? 'open' : ''}`}
                onClick={() => setUidDropdownOpen(!uidDropdownOpen)}
              >
                <span className="uid-number-roller">
                  <span className="uid-number" style={rollerStyle}>{currentUid}</span>
                </span>
                <span className="uid-chevron">
                  <svg width="10" height="6" viewBox="0 0 10 6">
                    <path d="M1 1l4 4 4-4" stroke="currentColor" strokeWidth="1.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </span>
              </button>
              {uidDropdownOpen && (
                <div className="uid-selector-menu">
                  <div className="uid-menu-header">切换账号</div>
                  {accounts.map(acc => (
                    <button
                      key={acc.uid}
                      className={`uid-menu-item ${acc.uid === currentUid ? 'active' : ''}`}
                      onClick={() => {
                        handleAccountSwitch(acc.uid)
                        setUidDropdownOpen(false)
                      }}
                    >
                      <span className="uid-menu-dot" />
                      <div className="uid-menu-info">
                        <span className="uid-menu-uid">{acc.uid}</span>
                        {acc.last_sync_time && (
                          <span className="uid-menu-sync">
                            最近同步 {new Date(acc.last_sync_time).toLocaleDateString('zh-CN')}
                          </span>
                        )}
                      </div>
                      {acc.uid === currentUid && (
                        <svg className="uid-menu-check" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
        <div className="toolbar-right">
          <ShareExport
            data={timelineData[activePool] || []}
            iconMap={iconMap}
            pityCount={pityData[activePool]}
            poolName={displayPools.find(p => p.type === activePool)?.name || ''}
            uid={currentUid}
            rankFilter={rankFilter}
            gameTitle={gameConfig.title}
            rankColors={rankColors}
            consecutiveLosses={lossData[activePool] || 0}
            currentGame={currentGame}
            pityMax={activePityRule.pityMax}
            showRadiance={!!activePityRule.radiance && currentGame === 'genshin'}
          />
          <button
            className={`sync-btn ${syncing ? 'syncing' : ''}`}
            onClick={handleSync}
            disabled={syncing}
          >
            {syncing ? (
              <>
                <span className="spinner" />
                {syncProgress ? `${syncProgress.poolName} 第${syncProgress.page}页...` : '同步中...'}
              </>
            ) : '同步数据'}
          </button>
        </div>
      </div>

      <div className="content-area">
        <div className="pie-grid" style={{ ...slideStyle, gridTemplateColumns: `repeat(${Math.max(displayPools.length, 1)}, 1fr)` }}>
          {poolViewData.map(({ pool, counts }) => (
            <GachaPieChart
              key={pool.type}
              pool={pool}
              counts={counts}
              isActive={activePool === pool.type}
              onClick={() => setActivePool(pool.type)}
              rankColors={rankColors}
            />
          ))}
        </div>

        <div className={`timeline-section ${timelineReady ? 'timeline-ready' : 'timeline-pending'}`} style={timelineFadeStyle}>
          <div className="section-header">
            <h2>{gameConfig.recordLabel}</h2>
            <span className="pool-label">
              {displayPools.find(p => p.type === activePool)?.name}
            </span>
            <div className="section-filter">
              {RANK_FILTERS.map(f => (
                <button
                  key={f.value}
                  className={`filter-btn ${rankFilter === f.value ? 'active' : ''}`}
                  onClick={() => setRankFilter(f.value)}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
          <STimeline
            data={timelineData[activePool] || []}
            iconMap={iconMap}
            rankFilter={rankFilter}
            pityCount={pityData[activePool]}
            rankPityCount={rankPityData[activePool]}
            rankColors={rankColors}
            pityRule={activePityRule}
            standardItems={activePityRule.standardItems || []}
            recordLabel={gameConfig.recordLabel}
            consecutiveLosses={lossData[activePool] || 0}
            currentGame={currentGame}
            nowMs={Date.now() + serverTimeOffset}
          />
        </div>
      </div>
    </div>
  )
}
