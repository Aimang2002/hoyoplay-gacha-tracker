import React, { useRef, useCallback, useState } from 'react'
import html2canvas from 'html2canvas'
import { formatTime, formatDate, getPityColor, groupByDate, getCaptureRadianceProb } from '../utils'

const DEFAULT_RANK_CONFIG = {
  4: { label: 'S', fullLabel: 'S级', color: '#f59e0b' },
  3: { label: 'A', fullLabel: 'A级', color: '#8b5cf6' },
  2: { label: 'B', fullLabel: 'B级', color: '#94a3b8' },
}

const EXPORT_WIDTH = 1080
const EXPORT_MIN_HEIGHT = 1920
// Chromium 的画布在高度上有限制（16384px），超过就会静默失败只得到空白图。
// 因此导出只取最近的一批记录，并在此基础上按高度自适应缩放。
const MAX_EXPORT_ITEMS = 100
const MAX_EXPORT_HEIGHT = 12000

export default function ShareExport({ data, iconMap, pityCount, poolName, uid, rankFilter, gameTitle = '绝区零 · 抽卡统计', rankColors, pityMax = 90, consecutiveLosses = 0, currentGame = 'zzz', showRadiance = false }) {
  const exportRef = useRef(null)
  const [exporting, setExporting] = useState(false)
  // 图标 CDN 没有 CORS 头，必须用主进程转好的 data URL，否则导出图里没有图标
  const [iconDataUrls, setIconDataUrls] = useState({})
  const config = rankColors || DEFAULT_RANK_CONFIG

  const itemsToShow = groupByDate(data || [])
  const exportItems = itemsToShow.slice(0, MAX_EXPORT_ITEMS)
  const omittedCount = itemsToShow.length - exportItems.length

  const resolveIcon = (item) => iconDataUrls[iconMap[item.item_name] || item.icon] || null

  const handleExport = useCallback(async () => {
    if (!exportRef.current || exporting) return
    setExporting(true)

    try {
      // 先把这轮要用的图标转成 data URL，再渲染一次由它驱动的离屏节点
      const urls = [...new Set(exportItems
        .map(item => iconMap[item.item_name] || item.icon)
        .filter(Boolean))]
      let map = iconDataUrls

      if (urls.length > 0) {
        const fetched = await window.electronAPI.getIconDataUrls(urls)
        map = { ...iconDataUrls, ...fetched }
        setIconDataUrls(map)

        // 等 React 把新的 src 提交到 DOM，再等图片真正解码完成
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        const imgs = [...exportRef.current.querySelectorAll('img')]
        await Promise.all(imgs.map(img => (img.complete
          ? Promise.resolve()
          : new Promise(r => {
            img.onload = r
            img.onerror = r
          }))))
      }

      // 记录多时按高度自适应缩放，保证不超出画布上限
      const nodeHeight = exportRef.current.scrollHeight
      const scale = nodeHeight > MAX_EXPORT_HEIGHT
        ? Math.max(0.35, MAX_EXPORT_HEIGHT / nodeHeight)
        : 1

      // 不传 height：让 html2canvas 按元素实际高度截图，记录多时不会被截断
      const canvas = await html2canvas(exportRef.current, {
        width: EXPORT_WIDTH,
        scale,
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#f8fafc',
        scrollX: 0,
        scrollY: 0,
      })

      const gamePrefix = gameTitle.includes('原神') ? 'Genshin' : 'ZZZ'
      const link = document.createElement('a')
      link.download = `${gamePrefix}_${poolName}_${new Date().toISOString().slice(0, 10)}.png`
      link.href = canvas.toDataURL('image/png')
      link.click()
    } catch (e) {
      console.error('导出失败:', e)
      alert(`导出失败: ${e.message}`)
    } finally {
      setExporting(false)
    }
  }, [poolName, gameTitle, itemsToShow, iconMap, iconDataUrls, exporting])

  const pityColor = getPityColor(pityCount || 0, pityMax)
  const isGenshinSmallPity = currentGame === 'genshin' && showRadiance && consecutiveLosses > 0
  const captureRadianceProb = isGenshinSmallPity ? getCaptureRadianceProb(consecutiveLosses) : 0

  return (
    <>
      <button className="share-btn" onClick={handleExport} disabled={exporting} title="导出分享图片">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
          <polyline points="16 6 12 2 8 6" />
          <line x1="12" y1="2" x2="12" y2="15" />
        </svg>
        {exporting ? '导出中...' : '分享'}
      </button>

      <div ref={exportRef} style={{
        position: 'absolute',
        left: '-9999px',
        top: 0,
        width: EXPORT_WIDTH,
        minHeight: EXPORT_MIN_HEIGHT,
        background: '#f8fafc',
        padding: '60px 48px',
        boxSizing: 'border-box',
        fontFamily: '-apple-system, "SF Pro Display", "Segoe UI", "Microsoft YaHei", sans-serif',
      }}>
        <div style={{
          fontSize: 36,
          fontWeight: 800,
          color: '#0f172a',
          marginBottom: 8,
          letterSpacing: '-0.5px',
        }}>
          {gameTitle}
        </div>
        <div style={{
          fontSize: 20,
          color: '#64748b',
          marginBottom: 32,
          display: 'flex',
          gap: 16,
          alignItems: 'center',
        }}>
          <span style={{
            background: '#e0f2fe',
            color: '#0ea5e9',
            padding: '4px 16px',
            borderRadius: 20,
            fontWeight: 600,
            fontSize: 16,
          }}>
            {poolName}
          </span>
          {uid && <span>UID: {uid}</span>}
        </div>

        {pityCount !== undefined && pityCount !== null && (
          <div style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: 16,
            padding: '24px 32px',
            marginBottom: 32,
          }}>
            <div style={{
              width: '100%',
              height: 12,
              background: 'linear-gradient(90deg, #22c55e, #eab308, #ef4444)',
              borderRadius: 6,
              position: 'relative',
              marginBottom: 16,
            }}>
              <div style={{
                position: 'absolute',
                right: 0,
                top: 0,
                bottom: 0,
                width: `${Math.max(0, (1 - pityCount / pityMax) * 100)}%`,
                background: '#f1f5f9',
                borderRadius: '0 6px 6px 0',
              }} />
            </div>
            <div style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
            }}>
              <span style={{ fontSize: 20, fontWeight: 500, color: '#64748b' }}>当前祈愿数</span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                {isGenshinSmallPity && captureRadianceProb > 0 && (
                  <span style={{
                    fontSize: 14,
                    fontWeight: 700,
                    color: '#e879f9',
                    background: 'rgba(232, 121, 249, 0.1)',
                    padding: '4px 12px',
                    borderRadius: 8,
                  }}>
                    明光 {captureRadianceProb === 100 ? '100%' : `${captureRadianceProb}%`}
                  </span>
                )}
                <span style={{ fontSize: 36, fontWeight: 800, color: pityColor, letterSpacing: '-1px' }}>
                  {pityCount}<span style={{ fontSize: 18, fontWeight: 500, color: '#94a3b8' }}>/{pityMax}</span>
                </span>
              </div>
            </div>
          </div>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {exportItems.map((item, index) => {
            const iconUrl = resolveIcon(item)
            const rankConfig = config[item.rank_type] || { label: '?', fullLabel: '?', color: '#94a3b8' }
            const rankColor = rankConfig.color
            const rankLabel = rankConfig.label

            return (
              <div key={item.id || index}>
                {item.showDateHeader && (
                  <div style={{
                    fontSize: 18,
                    fontWeight: 700,
                    color: '#0f172a',
                    marginBottom: 12,
                    marginTop: index > 0 ? 16 : 0,
                  }}>
                    {formatDate(item.gacha_time)}
                  </div>
                )}
                <div style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 20,
                  padding: '20px 28px',
                  background: '#ffffff',
                  border: '1px solid #e2e8f0',
                  borderRadius: 16,
                  position: 'relative',
                  overflow: 'hidden',
                }}>
                  <div style={{
                    position: 'absolute',
                    left: 0,
                    top: 0,
                    bottom: 0,
                    width: 6,
                    background: rankColor,
                    opacity: 0.6,
                  }} />
                  {iconUrl && (
                    <img
                      src={iconUrl}
                      alt=""
                      style={{
                        width: 72,
                        height: 72,
                        borderRadius: 16,
                        background: '#f1f5f9',
                        objectFit: 'cover',
                        flexShrink: 0,
                      }}
                      onError={(e) => { e.target.style.visibility = 'hidden' }}
                    />
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 24, fontWeight: 700, color: rankColor, lineHeight: 1.4 }}>
                      {item.item_name}
                    </div>
                    <div style={{ fontSize: 18, color: '#94a3b8', marginTop: 4 }}>
                      {formatTime(item.gacha_time)}
                      {item.pullsSinceLast !== null && item.pullsSinceLast !== undefined && (
                        <span style={{ color: rankColor, fontWeight: 700, marginLeft: 16 }}>
                          {item.pullsSinceLast}抽
                        </span>
                      )}
                    </div>
                  </div>
                  <div style={{
                    fontSize: 20,
                    fontWeight: 800,
                    color: rankColor,
                    background: `${rankColor}0d`,
                    border: `2px solid ${rankColor}20`,
                    padding: '6px 20px',
                    borderRadius: 12,
                    flexShrink: 0,
                  }}>
                    {rankLabel}级
                  </div>
                </div>
              </div>
            )
          })}
        </div>

        {omittedCount > 0 && (
          <div style={{
            marginTop: 32,
            fontSize: 18,
            color: '#94a3b8',
            textAlign: 'center',
          }}>
            仅展示最近 {exportItems.length} 条，另有 {omittedCount} 条未展示
          </div>
        )}
      </div>
    </>
  )
}
