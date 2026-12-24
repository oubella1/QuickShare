const byId = id => document.getElementById(id)
const fileInput = byId('files')
const folderInput = byId('folder')
const browseFolder = byId('browse-folder')
const fileList = byId('file-list')
const clearFiles = byId('clear-files')
const dropZone = byId('drop-zone')
const codeInput = byId('receive-code')
const submitButton = byId('submit')
const pairLink = byId('pair-link')
const localAddress = ['127.0.0.1', 'localhost', '[::1]'].includes(location.hostname)

let direction = 'send'
let files = []
let transfer = initialTransfer
let busy = false
let dragDepth = 0
let renderedDownloads = initialTransfer.downloads
let archiveUrl
let renderedPairingCode = ''

function setTheme(theme) {
  document.documentElement.dataset.theme = theme
  byId('theme').textContent = theme === 'dark' ? 'Light mode' : 'Dark mode'
}

const systemTheme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
let savedTheme
try { savedTheme = localStorage.getItem('quickshare-theme') } catch {}
setTheme(['light', 'dark'].includes(savedTheme) ? savedTheme : systemTheme)

byId('theme').addEventListener('click', () => {
  const theme = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'
  setTheme(theme)
  try { localStorage.setItem('quickshare-theme', theme) } catch {}
})

function showNotice(message = '') {
  const directionHint = direction === 'send'
    ? 'Files are sent directly to the receiver.'
    : 'Enter the six-digit code from the sender.'
  const hint = location.protocol === 'file:'
    ? 'Run the QuickShare server and open its address in your browser.'
    : directionHint
  byId('notice').textContent = message || hint
}

function updateButton() {
  const sending = direction === 'send'
  submitButton.textContent = sending ? 'Create pairing code' : 'Join with code'
  submitButton.disabled = busy || (sending ? files.length === 0 : codeInput.value.length !== 6)
  browseFolder.disabled = busy
  clearFiles.disabled = busy
}

function selectDirection(next) {
  direction = next
  for (const mode of ['send', 'receive']) {
    byId(mode).setAttribute('aria-pressed', String(mode === next))
    byId(mode + '-fields').hidden = mode !== next
  }
  updateButton()
  showNotice()
}

byId('send').addEventListener('click', () => selectDirection('send'))
byId('receive').addEventListener('click', () => selectDirection('receive'))
codeInput.addEventListener('input', () => {
  codeInput.value = codeInput.value.replace(/[^0-9]/g, '').slice(0, 6)
  updateButton()
  showNotice()
})

function formatSize(bytes) {
  if (bytes < 1024) return bytes + ' B'
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), 3)
  return new Intl.NumberFormat('en', { maximumFractionDigits: 1 }).format(bytes / 1024 ** unit)
    + ' ' + ['B', 'KB', 'MB', 'GB'][unit]
}

function renderFiles() {
  fileList.replaceChildren()
  files.forEach((file, index) => {
    const row = document.createElement('li')
    row.className = 'file-row'
    const details = document.createElement('div')
    const name = document.createElement('div')
    name.textContent = file.name
    const size = document.createElement('small')
    size.className = 'muted'
    size.textContent = formatSize(file.size)
    details.append(name, size)

    const removeButton = document.createElement('button')
    removeButton.type = 'button'
    removeButton.className = 'icon-button'
    removeButton.textContent = '×'
    removeButton.setAttribute('aria-label', 'Remove ' + file.name)
    removeButton.addEventListener('click', () => {
      files.splice(index, 1)
      filesChanged()
      const nextRow = fileList.children[Math.min(index, files.length - 1)]
      const nextButton = nextRow?.querySelector('button') ?? byId('browse')
      nextButton.focus()
    })
    row.append(details, removeButton)
    fileList.append(row)
  })
  fileList.hidden = files.length === 0
  byId('selection-actions').hidden = fileList.hidden
  const totalBytes = files.reduce((total, file) => total + file.size, 0)
  const label = files.length === 1 ? 'file' : 'files'
  byId('selection-summary').textContent = files.length
    ? `${files.length} ${label} selected · ${formatSize(totalBytes)}`
    : ''
}

function renderDownloads(downloads) {
  if (downloads === renderedDownloads) return
  renderedDownloads = downloads
  if (archiveUrl) URL.revokeObjectURL(archiveUrl)
  archiveUrl = undefined
  const downloadAll = byId('download-all')
  downloadAll.hidden = downloads.length < 2 || typeof fflate === 'undefined'
  downloadAll.disabled = false
  byId('download-feedback').hidden = true
  const list = byId('download-list')
  for (const link of list.querySelectorAll('a')) URL.revokeObjectURL(link.href)
  list.replaceChildren()
  for (const { name, blob } of downloads) {
    const row = document.createElement('li')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = name
    link.textContent = name
    row.append(link)
    list.append(row)
  }
  byId('downloads').hidden = downloads.length === 0
}

byId('download-all').addEventListener('click', async event => {
  const button = event.currentTarget
  const feedback = byId('download-feedback')
  const downloads = renderedDownloads
  button.disabled = true
  feedback.hidden = true
  try {
    if (!archiveUrl) {
      const entries = Object.create(null)
      const usedNames = new Set()
      for (const { name, blob } of downloads) {
        const base = name.replace(/[<>:"/\\|?*\x00-\x1f\x7f]/g, '_').replace(/^[ .]+|[ .]+$/g, '') || 'file'
        const safeName = /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(base) ? '_' + base : base
        let entryName = safeName
        for (let suffix = 2; usedNames.has(entryName.toLowerCase()); suffix += 1) {
          entryName = suffix + '-' + safeName
        }
        usedNames.add(entryName.toLowerCase())
        entries[entryName] = new Uint8Array(await blob.arrayBuffer())
      }
      if (downloads !== renderedDownloads) return
      const zip = fflate.zipSync(entries, { level: 0 })
      archiveUrl = URL.createObjectURL(new Blob([zip], { type: 'application/zip' }))
    }
    const link = document.createElement('a')
    link.href = archiveUrl
    link.download = 'QuickShare.zip'
    link.click()
  } catch {
    if (downloads !== renderedDownloads) return
    feedback.textContent = 'Could not prepare the ZIP. Download the files individually.'
    feedback.hidden = false
  } finally {
    if (downloads === renderedDownloads) button.disabled = false
  }
})

function renderPairing(code) {
  if (code === renderedPairingCode) return
  renderedPairingCode = code
  byId('pair-code').textContent = code
  byId('pair-code').hidden = !code
  byId('pair-hint').hidden = Boolean(code)
  byId('pair-share').hidden = !code
  byId('pair-feedback').textContent = ''
  byId('manual-pair-link').hidden = true
  pairLink.value = ''
  const canvas = byId('pair-qr')
  canvas.hidden = true
  if (!code) return

  const url = new URL(location.href)
  url.search = ''
  url.hash = ''
  url.searchParams.set('code', code)
  pairLink.value = url.href
  byId('local-pair-hint').hidden = !localAddress
  byId('share-pair-link').hidden = typeof navigator.share !== 'function'

  if (typeof qrcode !== 'function') return
  const qr = qrcode(0, 'M')
  qr.addData(url.href)
  qr.make()
  const cellSize = 5
  const margin = 4 * cellSize
  canvas.width = canvas.height = qr.getModuleCount() * cellSize + 2 * margin
  const context = canvas.getContext('2d')
  if (!context) return
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)
  context.translate(margin, margin)
  qr.renderTo2dContext(context, cellSize)
  canvas.hidden = false
}

function showManualPairLink() {
  byId('manual-pair-link').hidden = false
  pairLink.focus()
  pairLink.select()
  byId('pair-feedback').textContent = 'Copy the selected link.'
}

byId('copy-pair-link').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(pairLink.value)
    byId('pair-feedback').textContent = 'Link copied.'
  } catch {
    showManualPairLink()
  }
})

byId('share-pair-link').addEventListener('click', async () => {
  try {
    await navigator.share({ title: 'QuickShare pairing link', url: pairLink.value })
  } catch (error) {
    if (error.name !== 'AbortError') showManualPairLink()
  }
})

byId('confirm-send').addEventListener('click', async () => {
  try {
    await confirmSend()
  } catch {
    showNotice('Could not start sending. Create a new code and try again.')
  }
})

byId('cancel-transfer').addEventListener('click', () => {
  closeTransfer()
  updateTransfer(initialTransfer)
  showNotice('Transfer canceled.')
})

function renderTransfer() {
  renderPairing(transfer.session?.code || '')
  byId('confirm-send').hidden = !transfer.canSend
  byId('cancel-transfer').hidden = !transfer.cancelable
  byId('connection').textContent = transfer.connection
  byId('phase').textContent = transfer.phase === 'Idle' ? 'Waiting to start' : transfer.phase
  byId('percent').textContent = transfer.progress + '%'
  byId('transfer-progress').value = transfer.progress
  renderDownloads(transfer.downloads)
}

function updateTransfer(next) {
  const wasActive = transfer.cancelable
  transfer = typeof next === 'function' ? next(transfer) : next
  renderTransfer()
  if (wasActive && !transfer.cancelable) showNotice()
}

function filesChanged() {
  closeTransfer()
  updateTransfer(initialTransfer)
  renderFiles()
  updateButton()
  showNotice()
}

function addFiles(incoming) {
  if (!incoming.length) return
  if (files.length + incoming.length > maxFiles) {
    showNotice(`You can send up to ${maxFiles} files at a time. Remove some files and try again.`)
    return
  }
  const totalBytes = [...files, ...incoming].reduce((total, file) => total + file.size, 0)
  if (totalBytes > maxTransferBytes) {
    showNotice(`The selection exceeds the ${maxTransferBytes / 1024 ** 2} MiB transfer limit. Remove some files and try again.`)
    return
  }
  files.push(...incoming)
  filesChanged()
}

byId('browse').addEventListener('click', () => fileInput.click())
clearFiles.addEventListener('click', () => {
  files = []
  filesChanged()
  byId('browse').focus()
})
fileInput.addEventListener('change', () => {
  addFiles(fileInput.files)
  fileInput.value = ''
})

document.addEventListener('paste', event => {
  if (direction !== 'send' || busy || transfer.cancelable || event.defaultPrevented) return
  if (event.target.isContentEditable || event.target.closest?.('input, textarea')) return
  const pastedFiles = event.clipboardData?.files
  if (!pastedFiles?.length) return
  event.preventDefault()
  addFiles(pastedFiles)
})

function exceedsSelectionLimit(extraBytes) {
  return files.length >= maxFiles
    || files.reduce((total, file) => total + file.size, extraBytes) > maxTransferBytes
}

async function addFolder() {
  const selected = Array.from(folderInput.files)
  folderInput.value = ''
  if (busy) return
  if (!selected.length) {
    showNotice('Choose a folder that contains files.')
    return
  }
  if (selected.length > maxFiles) {
    showNotice('Choose a folder with up to 100 files.')
    return
  }

  const folderName = selected[0].webkitRelativePath.split('/')[0]
  const pathEncoder = new TextEncoder()
  const paths = new Set()
  for (const file of selected) {
    const path = file.webkitRelativePath
    const segments = path.split('/')
    if (segments.length < 2 || segments[0] !== folderName || folderName.length > 251
        || segments.some(segment => !segment || /[\\:\x00-\x1f\x7f]|[ .]$/.test(segment))
        || pathEncoder.encode(path).length > 65535 || paths.has(path)) {
      showNotice('The folder contains unsupported file paths.')
      return
    }
    paths.add(path)
  }
  if (exceedsSelectionLimit(selected.reduce((total, file) => total + file.size, 0))) {
    showNotice('Choose up to 100 files and 50 MiB total.')
    return
  }

  busy = true
  updateButton()
  showNotice('Preparing folder ZIP…')
  try {
    const entries = Object.create(null)
    for (const file of selected) entries[file.webkitRelativePath] = new Uint8Array(await file.arrayBuffer())
    const archive = fflate.zipSync(entries, { level: 0 })
    if (exceedsSelectionLimit(archive.byteLength)) {
      if (direction === 'send') showNotice('This ZIP would exceed the 100-file or 50 MiB transfer limit.')
      return
    }
    addFiles([new File([archive], folderName + '.zip', { type: 'application/zip' })])
    if (direction === 'send') showNotice('Folder ZIP added.')
  } catch {
    if (direction === 'send') showNotice('Could not prepare the folder. Check that its files are readable and try again.')
  } finally {
    busy = false
    updateButton()
  }
}

if ('webkitdirectory' in folderInput && typeof fflate !== 'undefined') {
  browseFolder.hidden = false
  byId('folder-help').hidden = false
  browseFolder.addEventListener('click', () => folderInput.click())
  folderInput.addEventListener('change', addFolder)
}

dropZone.addEventListener('dragenter', event => {
  event.preventDefault()
  if (!event.dataTransfer.types.includes('Files')) return
  dragDepth += 1
  dropZone.classList.add('dragging')
})
dropZone.addEventListener('dragover', event => event.preventDefault())
dropZone.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1)
  if (!dragDepth) dropZone.classList.remove('dragging')
})
dropZone.addEventListener('drop', event => {
  event.preventDefault()
  dragDepth = 0
  dropZone.classList.remove('dragging')
  if (Array.from(event.dataTransfer.items || []).some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
    showNotice('Use Browse folder to share a folder.')
    return
  }
  addFiles(event.dataTransfer.files)
})

byId('sharing').addEventListener('submit', async event => {
  event.preventDefault()
  if (submitButton.disabled) return
  const submittedDirection = direction
  busy = true
  updateButton()
  showNotice()

  try {
    let result
    if (submittedDirection === 'send') {
      result = await startSend([...files], updateTransfer)
    } else {
      result = await startReceive(codeInput.value, updateTransfer)
    }
    if (direction === submittedDirection) showNotice(result.message)
  } catch (error) {
    if (error.name === 'AbortError') return
    if (direction === submittedDirection) showNotice('Could not reach the QuickShare server at this address. Check that the server is running and try again.')
  } finally {
    busy = false
    updateButton()
  }
})

const linkedCode = new URLSearchParams(location.search).get('code')
if (linkedCode && /^\d{6}$/.test(linkedCode)) {
  codeInput.value = linkedCode
  selectDirection('receive')
  showNotice('Code filled from the link. Select Join with code when ready.')
} else {
  selectDirection('send')
}

async function checkServer() {
  if (location.protocol === 'file:') return
  try {
    const response = await fetch('/sessions/status', { cache: 'no-store' })
    if (response.status === 204) return
  } catch {}
  byId('server-unavailable').hidden = false
}

checkServer()

window.addEventListener('pagehide', closeTransfer)
window.addEventListener('pageshow', event => {
  if (event.persisted) updateTransfer(initialTransfer)
})



