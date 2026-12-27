import { DAY, fail, logEvent, notify } from './db.mjs'
import { input, reviewer, admin, issueInvite, setAccess } from './auth.mjs'
import { publicWork, reviewQueue } from './works.mjs'

export function positiveId(value) {
  if (!Number.isSafeInteger(value) || value < 1) fail(400, '无效编号。')
  return value
}

export function preferences(db, user) {
  const result = { likes: [], saves: [], unread: 0 }
  if (!user) return result
  for (const row of db.prepare('SELECT work,kind FROM reactions WHERE user=? ORDER BY at DESC').all(user.id)) {
    result[row.kind + 's'].push(row.work)
  }
  result.unread = db.prepare('SELECT count(*) n FROM notices WHERE user=? AND seen=0').get(user.id).n
  return result
}

export function interaction(db, user, id, action, body) {
  const work = publicWork(db, id)
  if (action === 'open') {
    db.prepare(
      `INSERT INTO visits(work,day,opens) VALUES(?,?,1)
      ON CONFLICT(work,day) DO UPDATE SET opens=opens+1`
    ).run(id, Math.floor(Date.now() / DAY))
    return { ok: true }
  }
  if (action === 'like' || action === 'save') {
    if (typeof body.on !== 'boolean') fail(400, '请选择操作。')
    if (body.on)
      db.prepare('INSERT OR IGNORE INTO reactions(user,work,kind,at) VALUES (?,?,?,?)').run(
        user.id,
        id,
        action,
        Date.now()
      )
    else db.prepare('DELETE FROM reactions WHERE user=? AND work=? AND kind=?').run(user.id, id, action)
    return preferences(db, user)
  }
  const target = body.comment == null ? null : positiveId(body.comment)
  if (
    target &&
    !db.prepare("SELECT id FROM comments WHERE id=? AND work=? AND status='active'").get(target, id)
  ) {
    fail(409, '这条评论已不可用。')
  }
  if (action === 'comment') {
    if (db.prepare("SELECT COUNT(*) n FROM comments WHERE user=? AND status='pending'").get(user.id).n >= 12) {
      fail(429, '有较多评论等待审核，请稍后再试。')
    }
    const text = input(body.text, '评论', 500)
    const created = db
      .prepare(
        `INSERT INTO comments(user,work,body,at,status,parent)
      VALUES(?,?,?,?,'pending',?)`
      )
      .run(user.id, id, text, Date.now(), target)
    return { id: created.lastInsertRowid }
  }
  if (action === 'report') {
    if (
      db
        .prepare('SELECT id FROM reports WHERE user=? AND work=? AND comment IS ? AND resolution IS NULL')
        .get(user.id, id, target)
    )
      fail(409, '已有同一对象的反馈待处理。')
    const result = db
      .prepare('INSERT INTO reports(user,work,comment,at,note) VALUES(?,?,?,?,?)')
      .run(user.id, id, target, Date.now(), input(body.text, '反馈原因', 300))
    if (!target && work.kind !== 'lab')
      db.prepare('UPDATE works SET next_check=min(next_check,?) WHERE id=?').run(
        Math.max(Date.now(), work.checked + 3600000),
        id
      )
    return { id: result.lastInsertRowid }
  }
  fail(404, '操作不存在。')
}

export function discussion(db, user, work, before) {
  publicWork(db, work)
  const rows = db
    .prepare(
      `SELECT c.id,c.at,c.body,c.parent,c.status,u.name,c.user=?
    AS mine,CASE WHEN p.status='active' THEN pu.name END AS replyTo FROM comments c JOIN users u ON u.id=c.user
    LEFT JOIN comments p ON c.parent=p.id LEFT JOIN users pu ON pu.id=p.user
    WHERE c.work=? AND c.id<? AND (c.status='active' OR (c.user=? AND c.status='pending'))
    ORDER BY c.id DESC LIMIT 31`
    )
    .all(user?.id ?? null, work, before, user?.id ?? null)
  return { comments: rows.slice(0, 30), more: rows.length > 30 }
}

export function removeComment(db, user, id) {
  const result = db
    .prepare(
      `UPDATE comments SET body='',status='deleted',reason=NULL
    WHERE id=? AND user=? AND status!='deleted'`
    )
    .run(positiveId(id), user.id)
  if (!result.changes) fail(404, '评论不可用。')
  return { ok: true }
}

export function moderation(db, user) {
  reviewer(user)
  const works = reviewQueue(db, user)
  const comments = db
    .prepare(
      `SELECT c.id,c.at,c.body,c.work,u.name,u.id=? AS self,
    json_extract(w.data,'$.name') AS title,p.body AS reply FROM comments c JOIN users u ON u.id=c.user
    JOIN works w ON w.id=c.work LEFT JOIN comments p ON p.id=c.parent AND p.status='active'
    WHERE c.status='pending' ORDER BY c.id LIMIT 100`
    )
    .all(user.id)
  const reports = db
    .prepare(
      `SELECT r.id,r.at,r.note,r.work,r.comment,c.body,c.status,
    (r.user=? OR coalesce(c.user,w.owner,0)=?) AS self,
    json_extract(w.data,'$.name') AS title,w.url FROM reports r JOIN works w ON w.id=r.work
    LEFT JOIN comments c ON r.comment=c.id WHERE r.resolution IS NULL ORDER BY r.id LIMIT 100`
    )
    .all(user.id, user.id)
  const claims = db
    .prepare(
      `SELECT c.work,c.user,c.proved,c.expires,u.name,w.url,json_extract(w.data,'$.name') AS title
    FROM claims c JOIN users u ON u.id=c.user JOIN works w ON c.work=w.id
    WHERE c.proved IS NOT NULL AND c.expires>? AND w.status IN ('active','paused') AND u.state='active'`
    )
    .all(Date.now())
  const events = db
    .prepare(
      `SELECT e.at,e.action,e.target,e.detail,u.name,json_extract(w.data,'$.name') AS title
    FROM events e LEFT JOIN users u ON u.id=e.actor LEFT JOIN works w ON w.id=e.target
    ORDER BY e.id DESC LIMIT 50`
    )
    .all()
  return {
    works,
    comments,
    reports,
    claims,
    events,
    maintenance: Object.fromEntries(
      db
        .prepare('SELECT * FROM maintenance')
        .all()
        .map((r) => [r.key, r.value])
    ),
  }
}

export function resolveReport(db, user, body) {
  reviewer(user)
  const report = db.prepare('SELECT * FROM reports WHERE id=? AND resolution IS NULL').get(positiveId(body.id))
  if (!report) fail(409, '已经处理过此反馈。')
  const note = input(body.note, '处理结果', 240)
  const subject = report.comment
    ? db.prepare('SELECT user FROM comments WHERE id=?').get(report.comment).user
    : db.prepare('SELECT owner FROM works WHERE id=?').get(report.work).owner
  if (report.user === user.id || subject === user.id) fail(403, '请由其他审核员处理涉及本人的反馈。')
  if (body.hide === true && report.comment) {
    moderateComment(db, user, { id: report.comment, approve: false, note })
  }
  db.prepare('UPDATE reports SET resolution=? WHERE id=?').run(note, report.id)
  logEvent(db, user.id, '处理反馈', report.work, '#' + report.id)
  notify(db, report.user, '反馈已处理。' + note, report.work)
  return { ok: true }
}

export function moderateComment(db, user, body) {
  reviewer(user)
  const comment = db.prepare('SELECT * FROM comments WHERE id=?').get(positiveId(body.id))
  const approve = body.approve === true
  if (
    !comment ||
    !['pending', 'active'].includes(comment.status) ||
    (approve && comment.status !== 'pending')
  ) {
    fail(409, '这条评论已处理。')
  }
  if (comment.user === user.id) fail(403, '请由其他审核员处理本人评论。')
  const note = approve ? '' : input(body.note, '处理理由', 240)
  const work = approve
    ? publicWork(db, comment.work)
    : db.prepare('SELECT * FROM works WHERE id=?').get(comment.work)
  const title = '《' + JSON.parse(work.data).name + '》'
  db.prepare('UPDATE comments SET status=?,reason=? WHERE id=?').run(
    approve ? 'active' : 'hidden',
    note,
    comment.id
  )
  notify(db, comment.user, title + (approve ? '评论已发布。' : '评论未展示。' + note), comment.work)
  if (approve) {
    const target =
      comment.parent &&
      db.prepare("SELECT user FROM comments WHERE id=? AND status='active'").get(comment.parent)
    for (const recipient of new Set([target?.user, work.owner])) {
      if (recipient && recipient !== comment.user) notify(db, recipient, title + '有新留言。', comment.work)
    }
  }
  logEvent(db, user.id, approve ? '发布评论' : '隐藏评论', comment.work, '#' + comment.id)
  return { ok: true }
}

export function manage(db, user, action, body) {
  admin(user)
  if (action === 'invite') return issueInvite(db, user)
  if (action === 'revoke') {
    const id = input(body.id, '编号', 40)
    const result = db
      .prepare(
        `UPDATE invites SET revoked=1 WHERE id=? AND role='member'
      AND used_by IS NULL AND revoked=0`
      )
      .run(id)
    if (!result.changes) fail(409, '邀请已失效。')
    logEvent(db, user.id, '撤销邀请', id)
    return { ok: true }
  }
  if (action === 'access') return setAccess(db, input(body.name, '用户名', 24), body.action, user)
  const users = db
    .prepare("SELECT name,role,state,created FROM users WHERE state!='deleted' ORDER BY id DESC")
    .all()
  const invites = db
    .prepare(
      `SELECT id,expires FROM invites WHERE role='member' AND used_by IS NULL
    AND revoked=0 AND expires>? ORDER BY expires DESC`
    )
    .all(Date.now())
  return { users, invites }
}
