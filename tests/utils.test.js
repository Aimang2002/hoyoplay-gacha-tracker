// 直接对渲染层的时间工具做校验。
// utils.js 是 ESM，这里用动态 import 加载，避免依赖打包器。
const assert = require('assert')

let pass = 0
let fail = 0

function check(name, actual, expected) {
  if (actual === expected) {
    pass++
    console.log(`PASS ${name}`)
  } else {
    fail++
    console.log(`FAIL ${name} — 期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`)
  }
}

async function main() {
  const utils = await import('../src/utils.js')

  // 2026-11-10 是周二
  check('formatTime 取出服务器时分', utils.formatTime('2026-11-10 22:23:00'), '22:23')
  check('formatDate 取日期与星期', utils.formatDate('2026-11-10 22:23:00'), '11月10日 周二')
  check('formatDate 处理周日', utils.formatDate('2026-12-06 15:01:00'), '12月6日 周日')
  check('formatDate 处理周一', utils.formatDate('2026-12-07 01:00:00'), '12月7日 周一')

  // 跨零点：23:59 不能因为时区换算变成次日
  check('formatTime 不跨时区偏移', utils.formatTime('2026-12-31 23:59:59'), '23:59')
  check('formatDate 不跨时区偏移', utils.formatDate('2026-12-31 23:59:59'), '12月31日 周四')

  check('空值不抛错', utils.formatTime(''), '')
  check('非法值不抛错', utils.formatDate('garbage'), '')

  // 日期分组键应保持服务器日期
  check('getDateKey 取服务器日期', utils.getDateKey('2026-11-10 22:23:00'), '2026-11-10')

  const grouped = utils.groupByDate([
    { gacha_time: '2026-11-10 22:23:00' },
    { gacha_time: '2026-11-10 08:00:00' },
    { gacha_time: '2026-11-09 23:00:00' },
  ])
  check('groupByDate 只在日期变化处打头', grouped.map(i => i.showDateHeader).join(','), 'true,false,true')

  check('getCaptureRadianceProb 边界', utils.getCaptureRadianceProb(0), 0)
  check('getCaptureRadianceProb 连歪 1 次', utils.getCaptureRadianceProb(1), 4.55)
  check('getCaptureRadianceProb 连歪 3 次', utils.getCaptureRadianceProb(3), 100)

  // 相位：锚点 2026-08-12 11:00 起，42 天一版本，下半场 +487h
  const schedule = { anchor: '2026-08-12T11:00:00+08:00', versionDays: 42, phaseTwoOffsetHours: 487 }
  const anchorMs = Date.parse(schedule.anchor)
  check('相位-上半场起始', utils.getGenshinPhaseIndex(anchorMs, schedule), 0)
  check('相位-下半场起始', utils.getGenshinPhaseIndex(anchorMs + 487 * 3600000, schedule), 1)
  check('相位-下一版本上半场', utils.getGenshinPhaseIndex(anchorMs + 42 * 86400000, schedule), 2)
  check('相位-早于锚点返回 null', utils.getGenshinPhaseIndex(anchorMs - 86400000, schedule), null)

  console.log(`\n${pass} passed, ${fail} failed`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch(e => {
  console.error('测试异常:', e)
  process.exit(1)
})
