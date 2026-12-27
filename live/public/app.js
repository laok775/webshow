import { $, state, canReview, button, el, hint, request, toast, close } from './ui.js'
import { bindAccount, paintUser, login } from './account.js'
import { display, setupDiscovery, showWork } from './discovery.js'
import { renderStudio, heading } from './studio.js'
import { renderReview, renderAdmin } from './review.js'

const views = { studio: renderStudio, review: renderReview, manage: renderAdmin }
let sequence = 0,
  last,
  loggedIn,
  first = true,
  disconnected = false,
  lastAreaData
async function refresh(quiet = false) {
  if (state.savingRecovery) return
  const key = ++sequence
  const tab = location.hash.slice(1) || 'discover'
  const area = Object.hasOwn(views, tab)
  const root = $('workspace')
  const changed = last !== tab
  if (changed) {
    close()
    root.replaceChildren(hint('正在加载…'))
    $('discover-page').hidden = area
    root.hidden = !area
    for (const a of document.querySelectorAll('nav a')) {
      if (a.hash === '#' + tab) a.setAttribute('aria-current', 'page')
      else a.removeAttribute('aria-current')
    }
    if (last) window.scrollTo(0, 0)
    last = tab
    lastAreaData = undefined
  }
  try {
    const [session, feed] = await Promise.all([request('/api/session'), request('/api/feed')])
    if (key !== sequence || state.savingRecovery) return
    if (!first && loggedIn !== session.user?.csrf) {
      location.reload()
      return
    }
    loggedIn = session.user?.csrf
    first = false
    Object.assign(state, session, feed)
    paintUser()
    $('review-link').hidden = !canReview()
    $('manage-link').hidden = state.user?.role !== 'admin'
    if (disconnected) {
      toast('连接已恢复。')
      disconnected = false
    }
    if (!area) {
      display(tab === 'saved')
      return
    }
    if (!state.user) {
      root.replaceChildren(
        heading('登录后再继续', '登录后可以投稿、参与讨论和查看处理结果。'),
        el(
          'div',
          'row',
          button('登录', () => login(), 'primary'),
          button('邀请码注册', () => login('register'))
        )
      )
      return
    }
    if ((tab === 'review' && !canReview()) || (tab === 'manage' && state.user.role !== 'admin')) {
      root.replaceChildren(hint('当前账号没有此权限。'))
      return
    }
    if (quiet && !changed && $('dialog').open) return
    const data = await request('/api/' + tab)
    if (key !== sequence || state.savingRecovery) return
    const encoded = JSON.stringify(data)
    if (quiet && encoded === lastAreaData) return
    lastAreaData = encoded
    root.replaceChildren(...views[tab](tab === 'studio' ? data.items : data, () => refresh()))
  } catch (err) {
    if (key !== sequence || state.savingRecovery) return
    disconnected = true
    lastAreaData = undefined
    const retry = button('重新连接', () => refresh())
    if (area) root.replaceChildren(hint(err.message), retry)
    else {
      $('loading').hidden = false
      $('loading').replaceChildren(hint(err.message), retry)
      $('feature').hidden = true
      $('browse').hidden = true
      $('frame').replaceChildren()
      delete $('frame').dataset.key
    }
    toast(err.message)
  }
}
setupDiscovery(() => refresh())
bindAccount(showWork)
window.addEventListener('hashchange', () => refresh())
window.addEventListener('pageshow', (event) => {
  if (event.persisted) void refresh()
})
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) void refresh(true)
})
window.addEventListener('storage', (event) => {
  if (event.key?.startsWith('webshow/live/')) void refresh(true)
})
setInterval(() => {
  if (!document.hidden && !$('dialog').open) void refresh(true)
}, 30000)
void refresh()
