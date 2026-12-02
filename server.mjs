import { randomBytes, randomInt } from 'node:crypto'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { BlockList } from 'node:net'
import { networkInterfaces } from 'node:os'

const sessionLifetime = 15 * 60 * 1000
const maxSessions = 256
const maxSdpBytes = 64 * 1024
const sessions = new Map()
const joinAttempts = new Map()
const lanMode = process.argv.includes('--lan')
const lanAddresses = new Map()

if (lanMode) {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || !entry.cidr
        || !/^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(entry.address)) continue
      const subnet = new BlockList()
      subnet.addSubnet(entry.address, Number(entry.cidr.split('/')[1]))
      lanAddresses.set(entry.address, subnet)
    }
  }
}

const frontend = {
  '/': ['index.html', 'text/html'],
  '/src/styles.css': ['src/styles.css', 'text/css'],
  '/src/app.js': ['src/app.js', 'text/javascript'],
  '/src/transfer.js': ['src/transfer.js', 'text/javascript'],
  '/src/vendor/qrcode.js': ['src/vendor/qrcode.js', 'text/javascript'],
  '/src/vendor/fflate.js': ['src/vendor/fflate.js', 'text/javascript'],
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
  for (const [address, attempts] of joinAttempts) {
    if (attempts.resetAt <= now) joinAttempts.delete(address)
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

function allowJoinAttempt(address) {
  const now = Date.now()
  let attempts = joinAttempts.get(address)
  if (!attempts || attempts.resetAt <= now) {
    attempts = { count: 0, resetAt: now + 60_000 }
    joinAttempts.set(address, attempts)
  }
  attempts.count += 1
  return attempts.count <= 12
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
  if (!host || !/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?$/i.test(host)
      || !URL.canParse('http://' + host)
      || !req.url?.startsWith('/') || req.url.startsWith('//')) {
    sendEmpty(res, 400)
    return
  }

  const origin = new URL('http://' + host)
  const url = new URL(req.url, origin)
  const { localAddress, remoteAddress } = req.socket
  const trustedHosts = localAddress === '127.0.0.1' ? ['localhost', localAddress] : [localAddress]
  const localClient = localAddress === '127.0.0.1' && remoteAddress === '127.0.0.1'
  const lanClient = Boolean(lanAddresses.get(localAddress)?.check(remoteAddress))
  if (url.origin !== origin.origin || !trustedHosts.includes(origin.hostname) || (!localClient && !lanClient)) {
    sendEmpty(res, 400)
    return
  }

  if (url.pathname.startsWith('/sessions') && req.headers.origin && req.headers.origin !== origin.origin) {
    sendEmpty(res, 403)
    return
  }

  if (req.method === 'GET' && url.pathname === '/sessions/status') {
    sendEmpty(res, 204)
    return
  }

  if (req.method === 'POST' && url.pathname === '/sessions') {
    createSession(res)
    return
  }

  if (req.method === 'POST' && url.pathname === '/sessions/join') {
    if (!allowJoinAttempt(remoteAddress)) {
      res.setHeader('Retry-After', '60')
      sendEmpty(res, 429)
      return
    }
    const body = await readJson(req, res, 1024)
    if (!body) return
    const session = findSession(res, body.code)
    if (session) joinSession(res, session)
    return
  }

  if (url.pathname === '/sessions/events' && ['GET', 'POST', 'DELETE'].includes(req.method)) {
    const body = req.method === 'POST' ? await readJson(req, res, maxSdpBytes * 6 + 1024) : null
    if (req.method === 'POST' && !body) return
    const session = findSession(res, body ? body.code : url.searchParams.get('code'))
    if (!session) return
    const role = getRole(req, res, session)
    if (!role) return
    if (req.method === 'DELETE') {
      sessions.delete(url.searchParams.get('code'))
      sendEmpty(res, 204)
    } else if (body) postSignal(res, session, role, body.signal)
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
server.listen(port, lanMode ? '0.0.0.0' : '127.0.0.1', () => {
  const address = server.address()
  console.log('QuickShare: http://127.0.0.1:' + address.port)
  for (const ip of lanAddresses.keys()) {
    console.log('Same-network URL: http://' + ip + ':' + address.port)
  }
  if (lanMode && !lanAddresses.size) console.log('No private IPv4 network address found.')
})
