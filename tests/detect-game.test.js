const fs = require('fs')
const path = require('path')
const os = require('os')
const { execFileSync } = require('child_process')

// 检测逻辑依赖真实路径（LocalLow），因此每个用例都在临时目录里伪造一套游戏日志，
// 通过 LOCALAPPDATA 环境变量把解析器指过去，不触碰用户真实日志。

const KEY = 'A'.repeat(240)
const DETECTORS = path.join(__dirname, '..', 'electron', 'detectors.js')

// 把 Date 格式化成原神日志里的时间戳格式（本地时间，毫秒精度）
function logStamp(date) {
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}.${pad(date.getMilliseconds(), 3)}`
}

function writeLogs(root, o) {
  const localLow = path.join(root, 'AppData', 'LocalLow')
  const zzzDir = path.join(localLow, 'miHoYo', '绝区零')
  const gsDir = path.join(localLow, 'miHoYo', '原神')
  fs.mkdirSync(zzzDir, { recursive: true })
  fs.mkdirSync(gsDir, { recursive: true })

  const zzzUrl = `web: 2 url: https://webstatic.mihoyo.com/nap/event/e20230424gacha-v3/index.html?authkey_ver=1&sign_type=2&auth_appid=webview_gacha&authkey=${KEY}&game_biz=nap_cn&region=prod_gf_cn#/info`
  const zzzLog = path.join(zzzDir, 'Player.log')
  fs.writeFileSync(zzzLog, o.zzzHasAuth === false ? 'nothing\n' : `log\n${zzzUrl}\n`)
  fs.utimesSync(zzzLog, o.zzzMtime, o.zzzMtime)

  // 日志行里的时间必须跟着 mtime 走：写死的时间戳在别的时区/日期下会变成未来时间，
  // 从而让"新鲜度"判定失去意义（CI 上就因此失败过）
  const gsStamp = logStamp(o.gsMtime)
  const gsUrl = `https://webstatic.mihoyo.com/hk4e/event/e20190909gacha-df01aea2/index.html?win_mode=fullscreen&authkey_ver=1&sign_type=2&auth_appid=webview_gacha&authkey=${KEY}&game_biz=hk4e_cn&region=cn_gf01`
  const gsLog = path.join(gsDir, 'output_log.txt')
  fs.writeFileSync(gsLog, o.gsHasAuth === false
    ? `[${gsStamp}] noise\n`
    : `[${gsStamp}] noise\n[${gsStamp}] web: 2 url: ${gsUrl}\n`)
  fs.utimesSync(gsLog, o.gsMtime, o.gsMtime)
}

const min = m => new Date(Date.now() - m * 60 * 1000)

const CASES = [
  {
    name: '只玩绝区零，界面在绝区零',
    log: { zzzMtime: min(1), gsMtime: min(120) },
    requested: 'zzz',
    expect: { detected: 'zzz', switched: false },
  },
  {
    name: '只玩原神，界面停在绝区零 → 自动切换',
    log: { zzzMtime: min(120), gsMtime: min(1) },
    requested: 'zzz',
    expect: { detected: 'genshin', switched: true },
  },
  {
    name: '玩原神，界面也在原神',
    log: { zzzMtime: min(120), gsMtime: min(1) },
    requested: 'genshin',
    expect: { detected: 'genshin', switched: false },
  },
  {
    name: '刚关掉原神 5 分钟，仍视为刚玩过',
    log: { zzzMtime: min(120), gsMtime: min(5) },
    requested: 'zzz',
    expect: { detected: 'genshin', switched: true },
  },
  {
    name: '原神 25 分钟无动静 → 不切换',
    log: { zzzMtime: min(180), gsMtime: min(25) },
    requested: 'zzz',
    expect: { detected: null, switched: false },
  },
  {
    name: '两款都活跃但只差 1 分钟 → 判为存疑不乱切',
    log: { zzzMtime: min(1), gsMtime: min(2) },
    requested: 'zzz',
    expect: { detected: null, switched: false },
  },
  {
    name: '两款都活跃但一款明显更新 → 跟随较新的那款',
    log: { zzzMtime: min(1), gsMtime: min(11) },
    requested: 'genshin',
    expect: { detected: 'zzz', switched: true },
  },
  {
    name: '两款都没活跃，绝区零无凭证 → 回退原神',
    log: { zzzMtime: min(120), gsMtime: min(60), zzzHasAuth: false },
    requested: 'zzz',
    expect: { detected: null, switched: true },
  },
  {
    // 时钟回拨或换时区时，日志里的时间戳可能比"现在"还新。
    // 必须按"刚活动过"处理，且不能因此让另一款游戏永远判不活跃。
    name: '日志时间戳位于未来（时钟回拨）也不会失衡',
    log: { zzzMtime: new Date(Date.now() + 30 * 60 * 1000), gsMtime: min(120) },
    requested: 'zzz',
    expect: { detected: 'zzz', switched: false },
  },
]

let pass = 0
let fail = 0

CASES.forEach((c, i) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `hoyo-detect-${i}-`))
  writeLogs(root, c.log)

  const env = { ...process.env, LOCALAPPDATA: path.join(root, 'AppData', 'Local') }
  const script = `
    const { resolveSyncTarget } = require(${JSON.stringify(DETECTORS)})
    const t = resolveSyncTarget(${JSON.stringify(c.requested)}, { autoGame: true })
    console.log(JSON.stringify({
      detected: t.detection.game,
      confidence: t.detection.confidence,
      reason: t.detection.reason,
      target: t.target,
      switched: t.switched,
    }))
  `

  let res
  try {
    const out = execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8' })
    res = JSON.parse(out.trim().split('\n').pop())
  } catch (e) {
    console.log(`FAIL ${c.name} (执行失败: ${e.message.split('\n')[0]})`)
    fail++
    fs.rmSync(root, { recursive: true, force: true })
    return
  }

  const ok = res.detected === c.expect.detected && res.switched === c.expect.switched
  if (ok) pass++
  else fail++

  console.log(`${ok ? 'PASS' : 'FAIL'} ${c.name}`)
  console.log(`     ${JSON.stringify(res)}`)
  if (!ok) console.log(`     期望 ${JSON.stringify(c.expect)}`)

  fs.rmSync(root, { recursive: true, force: true })
})

console.log(`\n${pass} passed, ${fail} failed`)
process.exit(fail === 0 ? 0 : 1)
