import { copyFileSync, cpSync, mkdirSync } from 'node:fs'

const root = new URL('../', import.meta.url)
const output = new URL('dist/', root)
mkdirSync(output, { recursive: true })
copyFileSync(new URL('index.html', root), new URL('index.html', output))
cpSync(new URL('src/', root), new URL('src/', output), { recursive: true })
