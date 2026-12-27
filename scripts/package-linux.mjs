// Create an offline kit only from the verified application manifest, unmodified runtime
// downloads and the named operator files. No database, keys or host config are included.
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [version, cpu, source] = process.argv.slice(2)
if (!/^[0-9a-f]{16}$/.test(version ?? '') || !['arm64', 'amd64'].includes(cpu) || !source) {
  throw new Error('用法：npm run bundle -- <16位版本> <arm64|amd64> <存有原始运行时压缩包的目录>')
}
const root = fileURLToPath(new URL('../', import.meta.url))
const output = realpathSync(join(root, '.release'))
const app = join(output, version)
const id = 'webshow-' + version + '-linux-' + cpu
const archive = join(output, id + '.tar')
const sha = (data) => createHash('sha256').update(data).digest('hex')
function read(file) {
  if (!lstatSync(file).isFile()) throw new Error('只允许普通文件：' + basename(file))
  return readFileSync(file)
}
function records(data) {
  const map = new Map()
  for (const line of data.toString('utf8').trimEnd().split(/\r?\n/)) {
    const [, hash, file] = line.match(/^([0-9a-f]{64})  ([\w./-]+)$/) || []
    if (!file || file.split('/').some((part) => !part || part === '.' || part === '..') || map.has(file)) {
      throw new Error('无效的校验清单')
    }
    map.set(file, hash)
  }
  return map
}
const manifest = read(join(app, 'SHA256SUMS'))
if (!sha(manifest).startsWith(version)) throw new Error('应用版本不一致')
const files = records(manifest)
const runtimeManifest = read(join(app, 'deploy/runtime.sha256'))
const runtimes = [...records(runtimeManifest)].filter(
  ([name]) =>
    name.endsWith('-linux-' + (cpu === 'arm64' ? 'arm64' : 'x64') + '.tar.xz') ||
    name.endsWith('_linux_' + cpu + '.tar.gz')
)
if (runtimes.length !== 2) throw new Error('运行时清单不完整')
const install = `Webshow ${version} · Linux ${cpu} 单机离线包

适用于带 systemd 的 Debian。请先阅读 docs/deployment.md 的主机要求。
核对包来源和 SHA-256 后，在仅运维人员可写的新目录解包。使用本机稳定的私网 IPv4。
在当前目录运行以下命令。把地址占位符改成服务器实际的内网地址。

  sha256sum --check --quiet BUNDLE.sha256
  ip=替换为主机内网IPv4
  sudo bash deploy/install.sh "$PWD/runtime" "$ip"
  sudo webshow-admin status
  sudo webshow-admin verify

首次安装默认关闭第三方连接。无独立出口且使用运维电脑中继时，在安装命令末尾加 --relay。
升级保留原配置和业务库。请在安装前制作独立备份，保留上一个发布包。
仅在没有管理员时，在可信终端运行 sudo webshow-admin bootstrap 获取一次性邀请码。
运维电脑安装 Node.js 24 后可以运行 node scripts/connect.mjs user@host tunnel 建立 SSH 转发。
使用 --relay 时将 tunnel 替换为 connect。先核验 SSH 主机指纹并配置密钥。
默认访问地址为 http://127.0.0.1:4310/ 。只开放私网，未设置公共证书或公网转发。

应用授权见 LICENSE，运行时原始归档位于 runtime/，上游来源见 docs/deployment.md。
使用手册见 docs/live-guide.md，验收条件见 docs/validation.md。
`
const staging = mkdtempSync(join(output, '.bundle-'))
try {
  const sums = new Map()
  function put(name, data, expected) {
    const hash = sha(data)
    if (expected && expected !== hash) throw new Error('文件校验失败：' + name)
    const dest = join(staging, id, name)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, data, { flag: 'wx' })
    sums.set(name, hash)
  }
  for (const [name, expected] of files) put(name, read(join(app, name)), expected)
  put('SHA256SUMS', manifest)
  for (const [name, expected] of runtimes) put('runtime/' + name, read(resolve(source, name)), expected)
  for (const name of [
    'docs/deployment.md',
    'docs/live-guide.md',
    'docs/validation.md',
    'scripts/connect.mjs',
  ]) {
    put(name, read(join(root, name)).toString('utf8').replaceAll('\r\n', '\n'))
  }
  put('INSTALL.txt', install)
  put('BUNDLE.sha256', [...sums].map(([name, hash]) => hash + '  ' + name + '\n').join(''))
  const names = [...sums.keys()].sort().map((n) => id + '/' + n)
  const tmp = join(staging, 'kit.tar')
  execFileSync('tar', ['-cf', tmp, '-C', staging, ...names])
  const listed = execFileSync('tar', ['-tf', tmp], { encoding: 'utf8' }).trim().split(/\r?\n/).sort()
  if (listed.join('\n') !== names.join('\n')) throw new Error('离线包内容不符')
  const hash = sha(read(tmp))
  // Verify a round trip, including the two runtime downloads, before publishing the kit.
  const check = join(staging, 'verify')
  mkdirSync(check)
  execFileSync('tar', ['-xf', tmp, '-C', check])
  for (const [name, checksum] of sums) {
    if (sha(read(join(check, id, name))) !== checksum) throw new Error('解包校验失败：' + name)
  }
  if (existsSync(archive)) {
    const prev = execFileSync('tar', ['-xOf', archive, id + '/BUNDLE.sha256'])
    if (
      sha(prev) !== sums.get('BUNDLE.sha256') ||
      read(archive + '.sha256')
        .toString()
        .trim() !==
        sha(read(archive)) + '  ' + basename(archive)
    )
      throw new Error('同名归档已存在且内容不同，请先保留旧包并移出发布目录。')
    console.log(JSON.stringify({ archive, hash: sha(read(archive)), files: names.length, reused: true }))
  } else {
    if (existsSync(archive + '.sha256')) throw new Error('已有同名校验文件，请核对历史归档。')
    renameSync(tmp, archive)
    writeFileSync(archive + '.sha256', hash + '  ' + basename(archive) + '\n', { flag: 'wx' })
    console.log(JSON.stringify({ archive, hash, files: names.length }))
  }
} finally {
  const dir = realpathSync(staging)
  if (dirname(dir) === output && basename(dir).startsWith('.bundle-'))
    rmSync(dir, { recursive: true, force: true })
}
