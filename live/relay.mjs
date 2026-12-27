// Optional private-network mode. A verified SSH session carries fixed-format jobs.
import { createServer, createConnection } from 'node:net'
import { join } from 'node:path'
import { chmodSync, lstatSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { dataRoot } from './db.mjs'

export function readFrames(stream, onMessage, onError) {
  let line = ''
  stream.setEncoding('utf8')
  stream.on('data', (chunk) => {
    try {
      line += chunk
      while (line.includes('\n')) {
        const at = line.indexOf('\n')
        if (at > 16384) throw new Error('frame too large')
        const frame = line.slice(0, at)
        line = line.slice(at + 1)
        onMessage(JSON.parse(frame))
      }
      if (line.length > 16384) throw new Error('frame too large')
    } catch {
      onError()
    }
  })
}

function outcome(result) {
  if (
    !result ||
    typeof result.ok !== 'boolean' ||
    typeof result.reason !== 'string' ||
    result.reason.length > 100 ||
    (result.digest && !/^[a-f0-9]{64}$/.test(result.digest))
  )
    return null
  return {
    ok: result.ok,
    reason: result.reason,
    blocked: result.blocked === true,
    digest: result.digest || null,
  }
}

export async function relayServer(dir = dataRoot()) {
  const path = join(dir, 'probe.sock')
  const existing = lstatSync(path, { throwIfNoEntry: false })
  if (existing) {
    if (!existing.isSocket()) throw new Error('Unknown file at probe.sock')
    const client = createConnection(path)
    try {
      await once(client, 'connect')
      throw new Error('已有运行中的巡检服务。')
    } catch (error) {
      if (error.code !== 'ECONNREFUSED') throw error
    } finally {
      client.destroy()
    }
    unlinkSync(path)
  }
  const pending = new Map()
  let peer
  const server = createServer((socket) => {
    if (peer) {
      socket.destroy()
      return
    }
    peer = socket
    socket.on('error', () => socket.destroy())
    socket.on('close', () => {
      if (socket !== peer) return
      peer = null
      for (const p of pending.values()) p.reject(new Error('检查连接已关闭'))
      pending.clear()
    })
    readFrames(
      socket,
      (frame) => {
        const job = pending.get(frame.id)
        if (!job) return
        const result = outcome(frame.result)
        if (result) job.resolve(result)
        else job.reject(new Error('检查未完成'))
      },
      () => socket.destroy()
    )
    socket.write('{"ready":true}\n')
  })
  server.listen(path)
  await once(server, 'listening')
  chmodSync(path, 0o600)
  async function probe(job) {
    if (!peer || peer.destroyed || pending.size >= 2) throw new Error('检查通道尚未就绪')
    const id = randomUUID()
    let timeout
    try {
      return await new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        timeout = setTimeout(() => reject(new Error('检查通道超时')), 16000)
        peer.write(JSON.stringify({ id, job }) + '\n')
      })
    } finally {
      clearTimeout(timeout)
      pending.delete(id)
    }
  }
  return {
    probe,
    connected: () => Boolean(peer && !peer.destroyed),
    close: async () => {
      peer?.destroy()
      await new Promise((resolve) => server.close(resolve))
    },
  }
}

if (import.meta.main) {
  const socket = createConnection('/var/lib/webshow/probe.sock')
  socket.on('error', () => {
    process.exitCode = 1
  })
  socket.pipe(process.stdout)
  process.stdin.pipe(socket)
  socket.on('close', () => {
    process.stdin.unpipe(socket)
    process.stdin.pause()
  })
}
