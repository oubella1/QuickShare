const initialTransfer = {
  connection: 'Disconnected',
  phase: 'Idle',
  progress: 0,
  session: null,
  downloads: [],
  canSend: false,
  cancelable: false,
}

const chunkSize = 16 * 1024
const maxTransferBytes = 50 * 1024 * 1024
const maxFiles = 100
const maxBufferedBytes = 256 * 1024
let activeTransfer

function closeTransfer() {
  const transfer = activeTransfer
  activeTransfer = null
  transfer?.controller.abort()
}

function confirmSend() {
  activeTransfer?.send?.()
}

function beginTransfer(updateTransfer) {
  closeTransfer()
  const attempt = { controller: new AbortController(), send: null }
  activeTransfer = attempt
  const { signal } = attempt.controller
  updateTransfer(initialTransfer)
  return {
    signal,
    update(fields) {
      if (!signal.aborted) updateTransfer(current => ({ ...current, ...fields }))
    },
    setSend(send) {
      attempt.send = send
    },
  }
}

function postJson(body) {
  return { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
}

async function startSend(files, updateTransfer) {
  if (files.length > maxFiles || files.reduce((bytes, file) => bytes + file.size, 0) > maxTransferBytes) {
    return { message: 'Choose up to 100 files and 50 MiB total.' }
  }
  const attempt = beginTransfer(updateTransfer)
  const response = await fetch('/sessions', { method: 'POST', signal: attempt.signal })
  if (!response.ok) throw new Error('Could not create the session')
  const { code, token } = await response.json()
  attempt.update({
    connection: 'Waiting for receiver',
    session: { code },
    phase: 'Share the code to connect',
    cancelable: true,
  })
  if (!attempt.signal.aborted) connectTransfer({ code, token, files, ...attempt })
  return { message: 'Keep this tab open until the transfer completes.' }
}

async function startReceive(code, updateTransfer) {
  const attempt = beginTransfer(updateTransfer)
  const response = await fetch('/sessions/join', { ...postJson({ code }), signal: attempt.signal })
  if (response.status === 400) return { message: 'Enter a six-digit code.' }
  if (response.status === 404) return { message: 'Code not found or expired.' }
  if (response.status === 409) return { message: 'Someone has already joined this code.' }
  if (response.status === 429) return { message: 'Too many attempts. Try again in a minute.' }
  if (!response.ok) throw new Error('Could not check the code')
  const { token } = await response.json()
  if (!attempt.signal.aborted) connectTransfer({ code, token, ...attempt })
  return { message: 'Received files will appear in the download list.' }
}

function waitForEvent(target, event, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    function cleanup() {
      target.removeEventListener(event, onEvent)
      signal.removeEventListener('abort', onAbort)
    }
    function onEvent() {
      cleanup()
      resolve()
    }
    function onAbort() {
      cleanup()
      reject(signal.reason)
    }
    target.addEventListener(event, onEvent, { once: true })
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function sendDescription(peer, endpoint, code, token, signal) {
  await peer.setLocalDescription()
  // Exchange one complete description per peer, including its ICE candidates.
  while (peer.iceGatheringState !== 'complete') {
    await waitForEvent(peer, 'icegatheringstatechange', signal)
  }
  const response = await fetch(endpoint, {
    ...postJson({ code, signal: peer.localDescription.toJSON() }),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    signal,
  })
  if (!response.ok) throw new Error('Signaling failed')
}

async function exchangeDescriptions(peer, code, token, sending, connected, signal) {
  const endpoint = '/sessions/events'
  let offered = false
  while (!signal.aborted) {
    const response = await fetch(endpoint + '?code=' + code, {
      headers: { Authorization: 'Bearer ' + token },
      signal,
    })
    if (response.status === 404) throw new Error('Pairing session ended. Try a new code.')
    if (!response.ok) throw new Error('Signaling failed')
    const { paired, signals } = await response.json()
    if (sending && paired && !offered) {
      connected()
      await sendDescription(peer, endpoint, code, token, signal)
      offered = true
    }
    const description = signals[0]
    if (description) {
      await peer.setRemoteDescription(description)
      if (!sending) await sendDescription(peer, endpoint, code, token, signal)
      return
    }
    await new Promise(resolve => setTimeout(resolve, 350))
  }
}

function transferPercent(bytes, total) {
  return total ? Math.min(99, Math.floor(bytes * 100 / total)) : 0
}

async function sendFiles(channel, files, signal, onProgress) {
  const total = files.reduce((bytes, file) => bytes + file.size, 0)
  let sent = 0
  channel.bufferedAmountLowThreshold = maxBufferedBytes / 2
  channel.send(JSON.stringify({ type: 'start', count: files.length, total }))

  for (const file of files) {
    channel.send(JSON.stringify({ type: 'file', name: file.name.slice(0, 255), size: file.size }))
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      if (channel.bufferedAmount > maxBufferedBytes) {
        await waitForEvent(channel, 'bufferedamountlow', signal)
      }
      const chunk = await file.slice(offset, offset + chunkSize).arrayBuffer()
      signal.throwIfAborted()
      channel.send(chunk)
      sent += chunk.byteLength
      onProgress(transferPercent(sent, total))
    }
    channel.send(JSON.stringify({ type: 'file-end' }))
  }
  channel.send(JSON.stringify({ type: 'done' }))
}

function receiveFiles(onProgress, onComplete) {
  const downloads = []
  let total
  let count
  let received = 0
  let file

  function invalid() {
    throw new Error('Invalid file data')
  }

  return function receive(data) {
    if (data instanceof ArrayBuffer) {
      if (!file || file.bytes === file.size || data.byteLength !== Math.min(chunkSize, file.size - file.bytes)) invalid()
      file.chunks.push(data)
      file.bytes += data.byteLength
      received += data.byteLength
      onProgress(transferPercent(received, total))
      return
    }

    if (typeof data !== 'string' || data.length > 4096) invalid()
    const message = JSON.parse(data)
    switch (message.type) {
      case 'start':
        if (count !== undefined || !Number.isInteger(message.count) || message.count < 1 || message.count > maxFiles
          || !Number.isInteger(message.total) || message.total < 0 || message.total > maxTransferBytes) invalid()
        count = message.count
        total = message.total
        break
      case 'file':
        if (count === undefined || file || downloads.length >= count || typeof message.name !== 'string'
          || !message.name.length || message.name.length > 255 || !Number.isInteger(message.size)
          || message.size < 0 || message.size > total - received) invalid()
        file = { name: message.name, size: message.size, bytes: 0, chunks: [] }
        break
      case 'file-end':
        if (!file || file.bytes !== file.size) invalid()
        downloads.push({ name: file.name, blob: new Blob(file.chunks, { type: 'application/octet-stream' }) })
        file = null
        break
      case 'done':
        if (file || downloads.length !== count || received !== total) invalid()
        onComplete(downloads)
        break
      default:
        invalid()
    }
  }
}

function connectTransfer({ code, token, files, signal, update, setSend }) {
  const sending = Boolean(files)
  const peer = new RTCPeerConnection()
  const lifetime = new AbortController()
  let timer
  let finished = false
  let progress = 0

  function stop() {
    if (lifetime.signal.aborted) return
    clearTimeout(timer)
    setSend(null)
    lifetime.abort()
    peer.close()
    fetch('/sessions/events?code=' + code, {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + token },
      keepalive: true,
    }).catch(() => {})
  }

  function fail(phase) {
    if (lifetime.signal.aborted) return
    if (!finished) update({ connection: 'Disconnected', phase, session: null, canSend: false, cancelable: false })
    stop()
  }

  function refreshDeadline(duration = 45_000) {
    clearTimeout(timer)
    timer = setTimeout(() => fail('Transfer timed out. Try a new code.'), duration)
  }

  function onPaired() {
    update({ connection: 'Paired', phase: 'Connecting to peer', cancelable: true })
    refreshDeadline()
  }

  function onProgress(nextProgress) {
    if (nextProgress !== progress) {
      progress = nextProgress
      update({ progress })
    }
    refreshDeadline()
  }

  function complete(downloads = []) {
    finished = true
    update({ connection: 'Disconnected', phase: 'Complete', progress: 100, session: null, downloads, cancelable: false })
  }

  function bindChannel(channel) {
    channel.binaryType = 'arraybuffer'
    let awaitingReceipt = false
    const receive = receiveFiles(onProgress, downloads => {
      channel.send(JSON.stringify({ type: 'received' }))
      complete(downloads)
      refreshDeadline()
    })

    channel.addEventListener('open', () => {
      refreshDeadline(120_000)
      if (sending) {
        update({ connection: 'Connected', phase: 'Receiver ready. Confirm to send.', canSend: true })
        setSend(() => {
          setSend(null)
          refreshDeadline()
          update({ phase: 'Sending files', canSend: false })
          sendFiles(channel, files, lifetime.signal, onProgress)
            .then(() => {
              awaitingReceipt = true
              update({ phase: 'Waiting for confirmation' })
              refreshDeadline()
            })
            .catch(() => fail('Could not send files. Try a new code.'))
        })
      } else {
        update({ connection: 'Connected', phase: 'Waiting for sender to confirm' })
      }
    }, { once: true })

    channel.addEventListener('message', event => {
      if (finished) return
      try {
        if (!sending) {
          receive(event.data)
          return
        }
        if (!awaitingReceipt || JSON.parse(event.data).type !== 'received') throw new Error('Invalid receipt')
        complete()
        stop()
      } catch {
        fail('Invalid transfer data. Try a new code.')
      }
    })
    channel.addEventListener('close', () => fail('Peer disconnected. Try a new code.'))
    channel.addEventListener('error', () => fail('Connection failed. Try a new code.'))
  }

  signal.addEventListener('abort', stop, { signal: lifetime.signal })
  peer.addEventListener('connectionstatechange', () => {
    if (peer.connectionState === 'failed') fail('Connection failed. Try a new code.')
  })

  if (sending) {
    bindChannel(peer.createDataChannel('quickshare'))
  } else {
    onPaired()
    peer.addEventListener('datachannel', event => bindChannel(event.channel), { once: true })
  }

  exchangeDescriptions(peer, code, token, sending, onPaired, lifetime.signal)
    .catch(error => fail(error.message === 'Pairing session ended. Try a new code.' ? error.message : 'Could not connect. Try a new code.'))
}
