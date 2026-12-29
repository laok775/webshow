import {
  $, state, el, button, row, group, hint, text, field, form, modal, close, request,
  link, icon, toast, prettyDate, warn, copyBox,
} from './ui.js'
import { login } from './account.js'
import { showWork, artwork } from './discovery.js'
import { discuss } from './community.js'

let tab = '动态'
let refresh
export function setupCircle(update) {
  refresh = update
}
const relation = (id) => state.circle?.people.find((p) => p.id === id)
const worksBy = (person) => state.sites.filter((s) => s.creator?.id === person.id)

function paintFollow(node) {
  const p = relation(Number(node.dataset.follow))
  node.ariaPressed = String(Boolean(p?.following))
  node.title = p?.following ? '取消站内关注' : '在 Webshow 关注'
  node.textContent = p?.following ? (p.follower ? '互相关注' : '已关注') : (p?.follower ? '回关' : '关注')
  if (!p?.following) node.prepend(icon('plus'))
}

export function followButton(person) {
  if (person.id === state.user?.id) return el('span', 'tag', '我')
  const node = button('', async () => {
    if (!state.user) return login()
    const on = node.ariaPressed !== 'true'
    const { circle } = await request('/api/follow', { id: person.id, name: person.name, on })
    state.circle = circle
    for (const other of document.querySelectorAll('[data-follow]')) paintFollow(other)
    if (location.hash === '#circle') await refresh()
    if (!$('dialog').open)
      toast(!on ? '已取消关注' : relation(person.id)?.follower ? '你们已成为朋友' : '已关注，在「朋友」里看新作品')
  }, 'follow')
  node.dataset.follow = person.id
  paintFollow(node)
  return node
}

export function personButton(person) {
  return button(person.name, () => profile(person), 'link person-name')
}

function personRow(person) {
  return el('div', 'row person', el('span', 'avatar', person.name[0].toUpperCase()),
    personButton(person), followButton(person))
}

function workCard(site, byline = true) {
  const open = button('', () => showWork(site.id), 'circle-cover')
  open.append(artwork(site), el('span', 'stack',
    el('small', 'muted', site.type + ' · ' + prettyDate(site.reviewed)),
    el('strong', '', site.name), el('span', 'muted', site.task)), icon('arrow'))
  const comments = button('评论 ' + site.replies, () => discuss(site, refresh), 'link')
  comments.prepend(icon('comment'))
  return el('article', 'panel circle-work', open,
    row(byline ? personRow(site.creator) : hint(site.device), comments))
}

async function startGithub(person = null) {
  if (!state.user) return login()
  const { url } = await request('/api/github/start', person ? { id: person.id, login: person.github } : {})
  location.assign(url)
}

function profile(person) {
  const works = worksBy(person)
  const github = person.github && row(link('GitHub @' + person.github, 'https://github.com/' + person.github),
    state.githubEnabled && state.user?.id !== person.id
      ? button('在 GitHub 关注', () => startGithub(person)) : null)
  modal('个人主页', row(el('strong', '', person.name), followButton(person)), github,
    hint(works.length ? '公开作品 · ' + works.length : '暂时没有公开作品。'),
    ...works.map((s) => workCard(s, false)))
}

function find() {
  const result = group()
  result.setAttribute('role', 'status')
  modal('找同学', hint('输入完整的 Webshow 用户名，或在已绑定的 GitHub 账号前加 @。'),
    form([field('用户名或 @GitHub 账号', 'query', { max: 40 })], '查找', async (body) => {
      const { person } = await request('/api/people', body)
      result.replaceChildren(person ? personRow(person) : hint('没有找到这个账号，请核对完整用户名。'))
    }), result)
}

function githubSettings() {
  const github = state.circle.github
  if (state.user.name.startsWith('@')) return modal('我的 GitHub',
    link('@' + github, 'https://github.com/' + github), hint('此账号用于登录 Webshow。'))
  modal('我的 GitHub',
    github ? link('@' + github, 'https://github.com/' + github) : hint('尚未关联 GitHub。'),
    hint('绑定后，其他人可在你的个人主页查看 GitHub 账号，也能通过 @账号 找到你。站内关注与 GitHub 关注相互独立。'),
    state.githubEnabled
      ? button(github ? '重新授权绑定' : '授权绑定 GitHub', () => startGithub(), 'primary')
      : hint('此服务尚未配置 GitHub 授权。你仍可用 Webshow 用户名交朋友。'),
    github ? button('解除绑定', async () => {
      await request('/api/github/unlink', {})
      close()
      await refresh()
    }, 'danger') : null)
}

export async function finishGithub(params) {
  try {
    if (!params.get('code')) throw new Error('本次 GitHub 授权未完成。')
    const base = state.user ? '/api/github/' : '/api/github/login/'
    const result = await request(base + 'exchange', {
      code: params.get('code'), state: params.get('state'),
    })
    const payload = { state: result.state }
    if (!state.user) return modal('使用 GitHub 登录',
      text('以 @' + result.login + ' 参与评论和互关。首次登录将保存 GitHub 编号并展示用户名，无需另设密码。'),
      button('同意使用规则并登录', async () => {
        await request(base + 'confirm', { ...payload, accept: true })
        location.reload()
      }, 'primary'))
    const follow = result.follow
    modal('确认 GitHub 操作',
      text(follow ? '使用 @' + result.login + ' 在 GitHub 上关注 @' + follow + '？'
        : '将 GitHub @' + result.login + ' 公开关联到 Webshow 用户「' + state.user.name + '」？'),
      hint('两分钟内有效。此操作不会改变 Webshow 的关注关系。'),
      row(button(follow ? '确认关注' : '确认绑定', async () => {
        await request('/api/github/confirm', payload)
        close()
        toast(follow ? '已在 GitHub 关注 @' + follow : 'GitHub 账号已绑定')
        await refresh()
      }, 'primary'), button('取消', async () => {
        await request('/api/github/cancel', payload)
        close()
      })))
  } catch (err) { warn(err) }
}

export function renderCircle(data) {
  const { people } = data
  const following = people.filter((p) => p.following)
  const friends = following.filter((p) => p.follower)
  const followers = people.filter((p) => p.follower)
  const ids = new Set(following.map((p) => p.id))
  const works = state.sites.filter((site) => ids.has(site.creator?.id))
  const sections = { 动态: works, 朋友: friends, 关注: following, 粉丝: followers }
  const empty = {
    动态: following.length ? '关注的人还没有公开作品。' : '去找一位同学，或在作品和评论旁点「关注」。',
    朋友: '互相关注后，你们就会出现在这里。', 关注: '还没有关注任何人。', 粉丝: '还没有人关注你。',
  }
  const share = button('分享名片', () => modal('我的好友名片',
    hint('把这段话发给同学。对方登录后可以找到你并关注。'),
    copyBox('来 Webshow 找我，打开「朋友 → 找同学」，搜索「' + state.user.name + '」 ' + location.origin + '/#circle')))
  const intro = el('div', 'intro', el('div', '', el('h1', '', '我的圈子'),
    hint('互相关注就能成为朋友。在这里看你关注的人发布的作品。')),
    row(share, button('我的 GitHub', githubSettings), button('找同学', find, 'primary')))
  const tabs = row()
  const body = group()
  function paint() {
    tabs.replaceChildren(...Object.keys(sections).map((name) => {
      const node = button(name === '动态' ? '关注动态' : name + ' ' + sections[name].length, () => {
        tab = name
        paint()
      }, 'chip')
      node.ariaPressed = String(tab === name)
      return node
    }))
    const entries = sections[tab]
    if (!entries.length) {
      const discover = Object.assign(el('a', 'link', '去发现作品', icon('right')), { href: '#discover' })
      body.replaceChildren(el('div', 'empty', hint(empty[tab]), discover))
    } else if (tab === '动态') {
      body.replaceChildren(...entries.map((site) => workCard(site)))
    } else {
      body.replaceChildren(...entries.map((p) =>
        el('div', 'panel member', personRow(p),
          button('作品 ' + worksBy(p).length, () => profile(p), 'link'))))
    }
  }
  paint()
  return [intro, tabs, body]
}
