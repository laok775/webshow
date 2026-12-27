// Run on the operator's computer. No endpoint, private key or invitation is stored in the repo.
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, mkdirSync, renameSync, unlinkSync } from 'node:fs'
import { resolve, basename } from 'node:path'
import { pipeline } from 'node:stream/promises'
import { once } from 'node:events'
import { runAdmin } from '../live/admin.mjs'
import { isolatedProbe } from '../live/checks.mjs'
import { externalURL, verificationURL } from '../live/probe.mjs'
import { readFrames } from '../live/relay.mjs'

const [target, mode = 'connect'] = process.argv.slice(2)
if (
  !/^[a-z_][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(target ?? '') ||
  !['connect', 'bootstrap', 'invite', 'tunnel', 'time', 'backup', 'status'].includes(mode)
) {
  console.error('node scripts/connect.mjs user@host [connect|bootstrap|invite|tunnel|time|backup|status]')
  process.exit(1)
}
const key = process.env.WEBSHOW_SSH_KEY
const ssh = [
  '-T',
  '-o',
  'BatchMode=yes',
  '-o',
  'StrictHostKeyChecking=yes',
  '-o',
  'ConnectTimeout=6',
  '-o',
  'ExitOnForwardFailure=yes',
  '-o',
  'ServerAliveInterval=10',
  '-o',
  'ServerAliveCountMax=3',
  '-o',
  'ForwardAgent=no',
  '-o',
  'ForwardX11=no',
  ...(key ? ['-o', 'IdentitiesOnly=yes', '-i', key] : []),
]

function remote(command) {
  const result = spawnSync('ssh', [...ssh, target, command], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
  })
  if (result.error || result.status !== 0) throw new Error(result.stderr?.trim() || 'SSH 未完成。')
  return result.stdout.trim()
}

const formatTime = (value) => (value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '暂无')
function checkTime(value) {
  if (Number.isFinite(value) && Math.abs(value - Date.now()) > 120000) {
    console.error('服务器与电脑相差超过两分钟。请先核对两边的时间，再由管理员校时。')
    return false
  }
  return true
}

if (mode === 'status') {
  const status = JSON.parse(remote('sudo -n webshow-admin status'))
  const records = Object.fromEntries(status.maintenance.map(({ key, value }) => [key, value]))
  const services = remote('systemctl is-active webshow webshow-edge webshow-backup.timer || true').split(
    /\r?\n/
  )
  const [app, https, backup] = services
  const clock = checkTime(status.time)
  const heartbeat = records.tick > status.time - 150000 && records.tick < status.time + 120000
  const ready = clock && heartbeat && services.length === 3 && services.every((v) => v === 'active')
  if (process.stdout.isTTY) {
    const count = (items) => items.reduce((sum, item) => sum + item.count, 0)
    console.log('应用 ' + app + '　HTTPS ' + https + '　备份定时器 ' + backup)
    console.log('服务器时间　' + formatTime(status.time))
    console.log('最近调度　　' + formatTime(records.tick))
    console.log('上次备份　　' + formatTime(records.backup))
    console.log(
      '有效账号 ' +
        count(status.users.filter((u) => u.state === 'active')) +
        '　收录中 ' +
        count(status.works.filter((w) => w.status === 'active')) +
        '　待审 ' +
        count(status.works.filter((w) => w.status === 'pending'))
    )
    console.log(
      ready ? '服务运行正常，数据库完整性校验通过。' : '服务状态需要检查，请核对时间、调度和服务日志。'
    )
  } else
    console.log(JSON.stringify({ ...status, services: { app, https, backup }, clock, heartbeat, ready }))
  process.exit(ready ? 0 : 1)
}

if (['connect', 'bootstrap', 'invite', 'backup'].includes(mode)) {
  const now = Number(remote('date -u +%s')) * 1000
  if (!checkTime(now) && mode !== 'connect') process.exit(1)
}

if (mode === 'backup') {
  const dest = resolve('.webshow-live', 'backups')
  mkdirSync(dest, { recursive: true, mode: 0o700 })
  const { backup } = JSON.parse(remote('sudo -n webshow-admin backup /var/backups/webshow'))
  if (!/^\/var\/backups\/webshow\/webshow-\d{13}-[\w-]{7}\.sqlite$/.test(backup))
    throw new Error('备份文件名无效。')
  const path = resolve(dest, basename(backup))
  const temp = path + '.part'
  if (existsSync(path) || existsSync(temp)) throw new Error('本机已有同名文件。')
  const digest = remote('sudo -n sha256sum ' + backup).split(' ')[0]
  const copy = spawn('ssh', [...ssh, target, 'sudo -n cat ' + backup], {
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  })
  try {
    const [[code]] = await Promise.all([
      once(copy, 'close'),
      pipeline(copy.stdout, createWriteStream(temp, { flags: 'wx', mode: 0o600 })),
    ])
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(temp)) hash.update(chunk)
    if (code !== 0 || hash.digest('hex') !== digest) throw new Error('传输校验失败。')
    const { integrity } = await runAdmin(['verify', temp])
    renameSync(temp, path)
    console.log(JSON.stringify({ backup: path, integrity, digest }))
  } finally {
    if (existsSync(temp)) unlinkSync(temp)
  }
  process.exit(0)
}

if (['bootstrap', 'invite', 'time'].includes(mode)) {
  const command =
    mode === 'time'
      ? 'sudo -n date -u -s @' + Math.floor(Date.now() / 1000)
      : 'sudo -n webshow-admin ' + mode
  const result = remote(command)
  if (mode === 'time') console.log(result)
  else {
    const { code, expires } = JSON.parse(result)
    console.log('一次性' + (mode === 'bootstrap' ? '管理员' : '会员') + '邀请码　' + code)
    console.log(
      '有效期至 ' + new Date(expires).toLocaleString('zh-CN') + '。请在登录面板中选择「使用邀请码注册」。'
    )
  }
  process.exit(0)
}

const bridge = mode === 'connect'
const args = [...ssh, '-L', '127.0.0.1:4310:127.0.0.1:4310']
if (bridge)
  args.push(target, 'sudo -n -u webshow /opt/webshow/current/bin/node /opt/webshow/current/live/relay.mjs')
else args.push('-N', target)
const child = spawn('ssh', args, { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true })
let active = 0,
  used = 0,
  start = Date.now(),
  ready = false
function handle(frame) {
  if (frame.ready && !ready) {
    ready = true
    console.log('Webshow · http://127.0.0.1:4310/ · 已连接受限外站检查，关闭窗口即断开。')
    return
  }
  const { id, job } = frame
  if (!ready || !/^[a-f0-9-]{36}$/.test(id) || !job) return child.kill()
  if (Date.now() - start > 60000) {
    start = Date.now()
    used = 0
  }
  const reply = (result) => {
    if (child.stdin.writable) child.stdin.write(JSON.stringify({ id, result }) + '\n')
  }
  if (
    active >= 2 ||
    ++used > 16 ||
    !externalURL(job.url) ||
    (job.proof && (!/^webshow-[\w-]{43}$/.test(job.proof) || job.url !== verificationURL(job.url))) ||
    (job.assertion && (typeof job.assertion !== 'string' || job.assertion.length > 100))
  ) {
    reply(null)
    return
  }
  active++
  void isolatedProbe({ url: job.url, proof: job.proof, assertion: job.assertion })
    .then(reply, () => reply(null))
    .finally(() => active--)
}
if (bridge) readFrames(child.stdout, handle, () => child.kill())
else console.log('转发地址 http://127.0.0.1:4310/ · 不接收外站检查。')
child.on('error', () => {
  console.error('SSH 启动失败。')
  process.exitCode = 1
})
child.stdin.on('error', () => child.kill())
child.on('exit', (code) => {
  process.exitCode = code ?? 1
})
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill())
