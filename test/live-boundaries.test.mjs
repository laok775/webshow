import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { fixture, example, approve } from './live-helper.mjs'
import { externalURL, publicAddress, verificationURL, inspectResponse } from '../live/probe.mjs'
import { isolatedProbe, createChecks } from '../live/checks.mjs'
import { configFromEnv } from '../live/server.mjs'
import { limiter } from '../live/api.mjs'
import { sessionCookie } from '../live/auth.mjs'
import { DAY } from '../live/db.mjs'
import { runAdmin } from '../live/admin.mjs'

test('上线配置 · 明确的 HTTPS 来源、回环限制、Cookie 与限流窗口', () => {
  assert.throws(() => configFromEnv({}))
  assert.throws(() => configFromEnv({ NODE_ENV: 'production' }, true))
  for (const host of ['http://local.invalid', 'https://host.invalid/path', 'https://a:b@host.invalid']) {
    assert.throws(() => configFromEnv({ WEBSHOW_LIVE_ORIGIN: host, WEBSHOW_CONTACT: 'support' }))
  }
  const secure = sessionCookie(true, 'secret')
  assert.match(secure, /^__Host-webshow=/)
  for (const s of ['HttpOnly', 'SameSite=Lax', 'Path=/', 'Secure']) assert(secure.includes(s))
  assert(!secure.includes('Domain='))
  let now = 1000
  const count = limiter(() => now)
  count('test', 1, 100)
  assert.throws(() => count('test', 1, 100), { status: 429 })
  now += 101
  count('test', 1, 100)
})

test('外站范围 · 限制目标与响应，目录验证精确匹配，不把跳转当通过', async () => {
  for (const host of [
    '127.0.0.1',
    '100.64.1.1',
    '169.254.169.254',
    '10.0.3.4',
    '192.168.0.17',
    '192.0.2.3',
    '172.16.1.2',
    '168.63.129.16',
    '224.0.0.1',
    '::1',
    '0.0.0.0',
    '::ffff:127.0.0.1',
  ]) {
    assert.equal(publicAddress(host), false)
  }
  for (const url of [
    'http://website.org',
    'file:///index.html',
    'https://127.0.0.1/',
    'https://example.org/',
    'https://app.internal/',
    'https://site.edu.cn:2080',
    'https://site.edu.cn/?token=1',
    'https://site.edu.cn/#password=1',
    'https://a:b@site.edu.cn',
    'https://site.edu.cn/demo%2fprivate',
  ]) {
    assert.equal(externalURL(url), null)
  }
  assert.equal(
    verificationURL(example.url + 'index.html?a=1#key'),
    example.url + 'webshow-verification.txt'
  )
  assert.equal(externalURL('https://SITE.EDU.CN:443/a').href, 'https://site.edu.cn/a')
  const proof = 'webshow-123'
  assert(inspectResponse({ code: 200, body: proof + '\n', type: 'text/plain' }, { proof }).ok)
  assert(!inspectResponse({ code: 200, body: proof, type: 'text/html' }, { proof }).ok)
  assert(!inspectResponse({ code: 302, body: proof, type: 'text/plain' }, { proof }).ok)
  assert(!inspectResponse({ code: 200, body: '<script>abc</script>' }, { assertion: 'abc' }).ok)
  assert(inspectResponse({ code: 200, body: '<b>HELLO</b> World' }, { assertion: 'HELLO World' }).ok)
  assert.equal((await isolatedProbe({ url: 'invalid' })).blocked, true)
})

test('正式服务 · 时间回退时阻止会话和分发，校时后恢复', async (t) => {
  const { db, client, app, origin, dir } = await fixture(t)
  const guest = client()
  db.prepare("INSERT INTO maintenance VALUES('tick',?)").run(Date.now() + DAY)
  await guest('feed', undefined, 503)
  assert.equal((await fetch(origin + '/readyz')).status, 503)
  await assert.rejects(app.checks.tick(), { status: 503 })
  await assert.rejects(runAdmin(['bootstrap'], dir), { status: 503 })
  await assert.rejects(runAdmin(['backup', dir], dir), { status: 503 })
  assert.equal((await runAdmin(['status'], dir)).integrity, 'ok')
  db.prepare("UPDATE maintenance SET value=? WHERE key='tick'").run(Date.now())
  await guest('feed')
})

test('正式服务 · 断开的检查通道不计为网站故障，任务失败不污染审核记录', async (t) => {
  const { db } = await fixture(t)
  let called = 0
  const now = Date.now()
  const get = () => db.prepare("SELECT id,status,failures FROM works WHERE kind!='lab'").get()
  const work = get()
  const checks = createChecks(db, {
    now: () => now,
    connected: () => false,
    probe: async () => {
      called++
    },
  })
  await checks.tick()
  assert.equal(called, 0)
  const down = createChecks(db, {
    probe: async () => {
      throw new Error('unavailable')
    },
  })
  await assert.rejects(down.check(work.id), { status: 503 })
  assert.deepEqual(get(), work)
})

test('正式服务 · 接管他人推荐需核验证明并独立批准，旧申请不能替代新证明', async (t) => {
  let verified = false
  const { account, db, client } = await fixture(t, {
    probe: async () => ({ ok: verified, reason: '核验结果' }),
  })
  const reader = await account('小明')
  const author = await account('张三', 'reviewer')
  const staff = await account('站点运营', 'admin')
  const { id } = await reader('studio', { ...example, role: 'reader' })
  const base = 'works/' + id + '/'
  await staff(base + 'review', { ...(await reader('studio')).items[0], ...approve })
  const data = await author(base + 'challenge', {})
  await author(base + 'verify', {}, 422)
  assert(!(await staff('review')).claims.length)
  verified = true
  assert.equal((await author(base + 'verify', {})).granted, false)
  const claim = (await staff('review')).claims[0]
  assert(!JSON.stringify(claim).includes(data.proof))
  await author('review/claim', { ...claim, approve: true }, 403)
  await staff('review/claim', { ...claim, proved: 1, approve: true }, 409)
  await staff('review/claim', { ...claim, approve: true })
  assert.equal((await reader('studio')).items.length, 0)
  assert.equal((await author('studio')).items[0].id, id)
  const report = await client()('feed')
  assert.equal(report.sites.find((s) => s.id === id).verified, true)
  const { id: feedback } = await reader(base + 'report', { text: '请核实条目' })
  await author('review/report', { id: feedback, note: '处理' }, 403)
  await staff('review/report', { id: feedback, note: '已核实' })
  db.prepare('UPDATE works SET verified_until=? WHERE id=?').run(Date.now() - 1, id)
  await author(base + 'hook', { enable: true }, 403)
})

test('正式服务 · 修正已失效的页面检查条件也不能跳过复检和人工恢复', async (t) => {
  let available = false
  const { app, account, db, client } = await fixture(t, {
    probe: async (job) => ({
      ok: available && job.assertion === '新标题',
      reason: '文字巡检',
    }),
  })
  const review = await account('检测员', 'admin')
  const guest = client()
  const row = async () => (await review('review')).works[0]
  const { id } = await row()
  const path = 'works/' + id + '/review'
  await review(path, { ...(await row()), ...approve, assertion: '旧标题' })
  for (let n = 0; n < 3; n++) await app.checks.check(id)
  assert.equal((await row()).status, 'paused')
  await review(path, { ...(await row()), decision: 'assertion', assertion: '新标题', note: '原站更新标题' })
  await review(path, { ...(await row()), ...approve }, 409)
  available = true
  await app.checks.check(id)
  assert(!(await guest('feed')).sites.some((site) => site.id === id))
  await review(path, { ...(await row()), ...approve })
  assert((await guest('feed')).sites.some((site) => site.id === id))
  assert.equal(db.prepare('SELECT assertion FROM works WHERE id=?').get(id).assertion, '新标题')
})

test('正式服务 · 操作必须来自本站，正式入口无演示发布和文件下载权限', async (t) => {
  const { client, origin } = await fixture(t)
  const guest = client()
  await guest('auth/login', {}, 403, { Origin: 'https://elsewhere.invalid' })
  await guest('auth/register', { name: 'abc' }, 415, { 'Content-Type': 'text/plain' })
  await guest('auth/login', { name: 'x'.repeat(18000) }, 413)
  for (const path of ['/Webshow.html', '/server.mjs', '/webshow.sqlite', '/live/admin.mjs']) {
    assert.equal((await fetch(origin + path)).status, 404)
  }
  await guest('demo/orbit/break', {}, 401)
  const res = await fetch(origin)
  assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
  assert.equal((await fetch(origin, { headers: { 'If-None-Match': res.headers.get('etag') } })).status, 304)
})
