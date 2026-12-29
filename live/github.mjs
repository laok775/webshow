import { digest, input, token, signIn } from './auth.mjs'
import { atomic, fail } from './db.mjs'
import { positiveId } from './community.mjs'

const api = 'https://api.github.com'
const oauth = 'https://github.com/login/oauth/'
const validLogin = (name) => typeof name === 'string' && /^[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?$/i.test(name)

async function send(fetcher, url, options, status = 200) {
  try {
    const res = await fetcher(url, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(7000),
      headers: { Accept: 'application/json', 'User-Agent': 'Webshow', ...options.headers },
    })
    if (res.status === status) return status === 204 ? true : await res.json()
  } catch { /* Never return upstream bodies, OAuth codes or credentials. */ }
  fail(502, 'GitHub 请求未完成，请检查授权、账号与连接。')
}

function linked(db, id) {
  return db.prepare(`SELECT g.login,g.github_id FROM github_profiles g
    JOIN users u ON g.user=u.id WHERE g.user=? AND u.state='active'`).get(id)
}

// Each exchange is bound to one browser session and one action. Credentials
// live only in memory, never in the database, URLs or browser storage.
export function githubActions(db, config, fetcher = fetch) {
  const pending = new Map()
  function put(key, item, ms) {
    if (pending.size >= 500 && !pending.has(key)) fail(429, '请稍后再试。')
    const state = token()
    pending.set(key, { ...item, state, expires: Date.now() + ms })
    setTimeout(() => {
      if (pending.get(key)?.state === state) pending.delete(key)
    }, ms).unref()
    return state
  }

  return async (user, action, body, stillSignedIn) => {
    const key = user.csrf
    if (user.name?.startsWith('@') && (action === 'unlink' || (action === 'start' && body.id == null)))
      fail(409, 'GitHub 是当前账号的登录方式。')
    if (action === 'unlink') {
      pending.delete(key)
      db.prepare('DELETE FROM github_profiles WHERE user=?').run(user.id)
      return { ok: true }
    }
    if (!config.github) fail(503, '此服务尚未配置 GitHub 授权。')
    const { clientId, secret } = config.github
    const redirect = config.origin + '/github/callback'
    if (action === 'start') {
      const verifier = token()
      const target = user.guest || body.id == null ? null : positiveId(body.id)
      const profile = target && linked(db, target)
      if (target && (!profile || target === user.id || profile.login !== body.login))
        fail(409, '对方的 GitHub 绑定已变化，请刷新。')
      const state = put(key, { verifier, target, profile }, 600000)
      const params = new URLSearchParams({
        client_id: clientId, redirect_uri: redirect, state,
        scope: target ? 'user:follow' : '', code_challenge: digest(verifier), code_challenge_method: 'S256',
      })
      return { url: oauth + 'authorize?' + params }
    }
    const item = pending.get(key)
    if (!item || item.expires <= Date.now() || item.state !== body.state)
      fail(409, '此授权已失效，请重新发起。')
    pending.delete(key)
    if (action === 'cancel') return { ok: true }
    const { target, profile } = item
    if (action === 'exchange' && item.verifier) {
      const result = await send(fetcher, oauth + 'access_token', {
        method: 'POST',
        body: new URLSearchParams({
          client_id: clientId, client_secret: secret, code: input(body.code, '授权码', 256),
          redirect_uri: redirect, code_verifier: item.verifier,
        }),
      })
      if (!result.access_token || (target && !result.scope?.split(/[, ]+/).includes('user:follow')))
        fail(403, 'GitHub 未授予本次操作所需的权限。')
      const headers = { Authorization: 'Bearer ' + result.access_token }
      const { id, login } = await send(fetcher, api + '/user', { headers })
      if (!validLogin(login) || !Number.isSafeInteger(id) || id <= 0 || !stillSignedIn())
        fail(409, '登录状态已变化，请重新授权。')
      if (profile?.github_id === id) fail(400, '不能关注自己的 GitHub 账号。')
      const state = put(key, { target, profile, id, login, headers: target ? headers : null }, 120000)
      return { state, login, follow: profile?.login ?? null }
    }
    if (action !== 'confirm' || !item.login) fail(409, '请重新授权。')
    if (user.guest) return atomic(db, () => {
      if (body.accept !== true) fail(400, '请确认使用 GitHub 身份。')
      const account = db.prepare(`SELECT u.* FROM users u JOIN github_profiles g ON g.user=u.id
        WHERE g.github_id=?`).get(item.id)
      if (account && (account.state !== 'active' || account.role !== 'member'))
        fail(403, '此账号不可通过 GitHub 登录，请联系管理员。')
      if (db.prepare('SELECT user FROM github_profiles WHERE login=? AND github_id<>?').get(item.login, item.id))
        fail(409, 'GitHub 用户名已变更，请联系管理员核对。')
      const name = '@' + item.login
      if (account) {
        db.prepare('UPDATE github_profiles SET login=? WHERE user=?').run(item.login, account.id)
        if (account.name.startsWith('@')) {
          db.prepare('UPDATE users SET name=? WHERE id=?').run(name, account.id)
          account.name = name
        }
        return signIn(db, account)
      }
      const id = db.prepare("INSERT INTO users(name,password,created,role) VALUES(?,'',?,'member')")
        .run(name, Date.now()).lastInsertRowid
      db.prepare('INSERT INTO github_profiles(user,github_id,login) VALUES(?,?,?)').run(id,item.id,item.login)
      return signIn(db, {id,name,role:'member'})
    })
    if (!target) {
      return atomic(db, () => {
        if (db.prepare('SELECT user FROM github_profiles WHERE (github_id=? OR login=?) AND user<>?')
          .get(item.id, item.login, user.id)) fail(409, '该 GitHub 账号已关联其他用户。')
        db.prepare(`INSERT INTO github_profiles(user,github_id,login) VALUES(?,?,?)
          ON CONFLICT(user) DO UPDATE SET github_id=excluded.github_id,login=excluded.login`)
          .run(user.id, item.id, item.login)
        return { ok: true }
      })
    }
    const headers = item.headers
    const current = await send(fetcher, api + '/users/' + profile.login, { headers })
    const live = linked(db, target)
    if (!stillSignedIn() || current.id !== profile.github_id || live?.github_id !== profile.github_id ||
        live.login !== profile.login || current.login !== profile.login)
      fail(409, '账号或绑定已变化，未执行关注。')
    await send(fetcher, api + '/user/following/' + profile.login, { method: 'PUT', headers, body: '' }, 204)
    return { ok: true }
  }
}
