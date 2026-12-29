import { strict as assert } from 'node:assert'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { issueInvite, setAccess } from '../live/auth.mjs'
import { openDB } from '../live/db.mjs'
import { configFromEnv, start } from '../live/server.mjs'

export const example = {
  consent: true,
  name: '光的折射',
  author: '物理学社',
  url: 'https://lab.school.edu.cn/science/light/',
  role: 'author',
  type: '科研演示',
  description: '用棱镜观察光的折射。',
  device: '手机与桌面',
  login: '无需登录',
  task: '调整入射角',
  expected: '右侧显示折射角',
}
export const approve = {
  decision: 'approve',
  content: true,
  functional: true,
  note: '核对了来源。拖动滑块可看到读数变化。',
}

export function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'webshow-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

export async function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'webshow-live-'))
  const db = openDB(dir, { init: true })
  // Keep synthetic test dates independent from the editorial review's real expiry.
  db.prepare("UPDATE works SET reviewed=? WHERE kind!='lab'").run(Date.now() - 86400000)
  const config = { ...configFromEnv({ WEBSHOW_LIVE_PORT: '0' }, true), enabled: true, ...options.config }
  const probe = options.probe ?? (async () => ({ ok: true, reason: '测试通过', digest: 'initial' }))
  const app = await start({ dir, config, probe, githubFetch: options.githubFetch, auto: false })
  t.after(async () => {
    await app.stop()
    db.close()
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  })
  const { origin } = app
  function client() {
    const state = { cookie: '', csrf: '' }
    async function request(path, body, status = 200, extra = {}) {
      const write = body !== undefined
      const res = await fetch(origin + '/api/' + path, {
        method: write ? 'POST' : 'GET',
        headers: {
          'Content-Type': 'application/json',
          'X-Webshow': '1',
          Origin: origin,
          ...(state.cookie ? { Cookie: state.cookie, 'X-Webshow-CSRF': state.csrf } : {}),
          ...extra,
        },
        body: write ? JSON.stringify(body) : undefined,
      })
      const data = await res.json()
      assert.equal(res.status, status, path + ' → ' + res.status + ' ' + (data.error ?? ''))
      if (res.headers.has('set-cookie')) {
        state.cookie = res.headers.get('set-cookie').split(';')[0]
        state.csrf = ''
        await request('session')
      }
      if (path === 'session') state.csrf = data.user?.csrf ?? ''
      return data
    }
    return Object.assign(request, { state })
  }
  async function account(name, role = 'member') {
    const { code } = issueInvite(db, null, role === 'admin' ? 'admin' : 'member')
    const c = client()
    const password = crypto.randomUUID()
    const registration = await c('auth/register', { name, code, password, accept: true })
    if (role === 'reviewer') {
      setAccess(db, name, role)
      await c('auth/login', { name, password })
    }
    return Object.assign(c, { password, ...registration })
  }
  return { db, dir, app, client, origin, account }
}
