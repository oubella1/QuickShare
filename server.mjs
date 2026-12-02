import { randomBytes, randomInt } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'

const sessionLifetime = 15 * 60 * 1000
const maxSessions = 256
const maxSdpBytes = 64 * 1024
const sessions = new Map()

const frontend = {
  '/': ['index.html', 'text/html'],
  '/src/styles.css': ['src/styles.css', 'text/css'],
  '/src/app.js': ['src/app.js', 'text/javascript'],
  '/src/transfer.js': ['src/transfer.js', 'text/javascript'],
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
  res.end(JSON.stringify(data))
}

function sendEmpty(res, status) {
  res.writeHead(status, { 'Cache-Control': 'no-store' }).end()
}

async function readJson(req, res, limit) {
  const chunks = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > limit) {
      req.resume()
      sendEmpty(res, 413)
      return
    }
    chunks.push(chunk)
  }

  let body
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    sendEmpty(res, 400)
    return
  }

  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    sendEmpty(res, 400)
    return
  }
  return body
}

function eraseExpiredSessions() {
  const now = Date.now()
  for (const [code, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(code)
  }
}

setInterval(eraseExpiredSessions, 60 * 1000).unref()

function createSession(res) {
  eraseExpiredSessions()
  if (sessions.size >= maxSessions) {
    sendEmpty(res, 503)
    return
  }

  let code
  do {
    code = String(randomInt(100000, 1000000))
  } while (sessions.has(code))

  const token = randomBytes(32).toString('base64url')
  sessions.set(code, {
    expiresAt: Date.now() + sessionLifetime,
    senderToken: token,
    receiverToken: null,
    senderSignals: [],
    receiverSignals: [],
    nextSignal: 'offer',
  })
  sendJson(res, 201, { code, token })
}

function findSession(res, code) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) {
    sendEmpty(res, 400)
    return
  }

  const session = sessions.get(code)
  if (!session || session.expiresAt <= Date.now()) {
    sessions.delete(code)
    sendEmpty(res, 404)
    return
  }
  return session
}

function joinSession(res, session) {
  if (session.receiverToken) {
    sendEmpty(res, 409)
    return
  }
  session.receiverToken = randomBytes(32).toString('base64url')
  sendJson(res, 200, { token: session.receiverToken })
}

function getRole(req, res, session) {
  const authorization = req.headers.authorization
  if (authorization === 'Bearer ' + session.senderToken) return 'sender'
  if (session.receiverToken && authorization === 'Bearer ' + session.receiverToken) return 'receiver'
  sendEmpty(res, 401)
}

function readSignals(res, session, role) {
  const mailbox = role === 'sender' ? session.senderSignals : session.receiverSignals
  sendJson(res, 200, { paired: Boolean(session.receiverToken), signals: mailbox.splice(0) })
}

function postSignal(res, session, role, signal) {
  if ((signal?.type !== 'offer' && signal?.type !== 'answer')
      || typeof signal.sdp !== 'string' || !signal.sdp.trim()
      || Buffer.byteLength(signal.sdp, 'utf8') > maxSdpBytes) {
    sendEmpty(res, 400)
    return
  }

  const permittedSignal = role === 'sender' ? 'offer' : 'answer'
  if (signal.type !== permittedSignal) {
    sendEmpty(res, 403)
    return
  }

  if (!session.receiverToken || session.nextSignal !== signal.type) {
    sendEmpty(res, 409)
    return
  }

  const mailbox = role === 'sender' ? session.receiverSignals : session.senderSignals
  mailbox.push({ type: signal.type, sdp: signal.sdp })
  session.nextSignal = signal.type === 'offer' ? 'answer' : null
  sendEmpty(res, 204)
}

async function handleRequest(req, res) {
  const host = req.headers.host
  if (!host || !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host)
      || !req.url?.startsWith('/') || req.url.startsWith('//')) {
    sendEmpty(res, 400)
    return
  }

  const origin = new URL('http://' + host)
  const url = new URL(req.url, origin)
  if (url.origin !== origin.origin) {
    sendEmpty(res, 400)
    return
  }

  if (url.pathname.startsWith('/sessions') && req.headers.origin && req.headers.origin !== origin.origin) {
    sendEmpty(res, 403)
    return
  }

  if (req.method === 'POST' && url.pathname === '/sessions') {
    createSession(res)
    return
  }

  if (req.method === 'POST' && url.pathname === '/sessions/join') {
    const body = await readJson(req, res, 1024)
    if (!body) return
    const session = findSession(res, body.code)
    if (session) joinSession(res, session)
    return
  }

  if (url.pathname === '/sessions/events' && (req.method === 'GET' || req.method === 'POST')) {
    const body = req.method === 'POST' ? await readJson(req, res, maxSdpBytes * 6 + 1024) : null
    if (req.method === 'POST' && !body) return
    const session = findSession(res, body ? body.code : url.searchParams.get('code'))
    if (!session) return
    const role = getRole(req, res, session)
    if (!role) return
    if (body) postSignal(res, session, role, body.signal)
    else readSignals(res, session, role)
    return
  }

  if (req.method === 'GET' && Object.hasOwn(frontend, url.pathname)) {
    const [file, contentType] = frontend[url.pathname]
    const content = readFileSync(new URL(file, import.meta.url))
    res.writeHead(200, { 'Content-Type': contentType + '; charset=utf-8' })
    res.end(content)
    return
  }

  res.writeHead(404).end('Not found')
}

const server = createServer(async (req, res) => {
  try {
    await handleRequest(req, res)
  } catch (error) {
    if (req.destroyed || res.destroyed) return
    console.error(error)
    if (!res.headersSent) sendEmpty(res, 500)
    else res.end()
  }
})

const port = Number(process.env.QUICKSHARE_PORT ?? 3000)
server.listen(port, '127.0.0.1', () => {
  console.log('QuickShare API: http://127.0.0.1:' + server.address().port)
})
