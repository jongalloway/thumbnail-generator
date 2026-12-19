#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const BASE_URL = 'https://jongalloway.github.io/thumbnail-generator/'
const TOPIC_TEMPLATES = new Set([
    'dotnet-community-standup', 'azure-developers-live', 'azure-developers-on-demand',
])
const CLIENT_OPTIONS = new Set(['base-url', 'browser', 'format', 'output', 'template', 'timeout', 'title', 'topic'])

export function buildHostedRenderUrl(args, baseUrl = BASE_URL) {
    const template = args.template || 'dotnet-blog'
    const url = new URL(baseUrl)
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error('The base URL must use HTTP or HTTPS')
    url.searchParams.set('render', '1')
    url.searchParams.set('template', template)
    url.searchParams.set('format', (args.format || 'png').toLowerCase())
    if (args.title) url.searchParams.set(TOPIC_TEMPLATES.has(template) ? 'topic' : 'title', args.title)
    if (args.topic) url.searchParams.set('topic', args.topic)
    for (const [name, value] of Object.entries(args)) {
        if (!CLIENT_OPTIONS.has(name) && value) url.searchParams.set(name, value)
    }
    return url
}

function readArgs(argv) {
    const args = {}
    for (let i = 0; i < argv.length; i++) {
        const token = argv[i]
        if (token === '--help' || token === '-h') return { help: true }
        if (!token.startsWith('--') || token.length === 2 || !argv[i + 1] || argv[i + 1].startsWith('--')) {
            throw new Error(`Expected --name value, got ${token}`)
        }
        args[token.slice(2)] = argv[++i]
    }
    return args
}

function findBrowser(explicit) {
    if (explicit) {
        if (!existsSync(explicit)) throw new Error(`Browser not found: ${explicit}`)
        return explicit
    }
    const windows = [
        process.env.PROGRAMFILES, process.env['PROGRAMFILES(X86)'], process.env.LOCALAPPDATA,
    ].filter(Boolean).flatMap(dir => [
        path.join(dir, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(dir, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    ])
    const mac = [
        '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        '/Applications/Chromium.app/Contents/MacOS/Chromium',
    ]
    for (const candidate of process.platform === 'win32' ? windows : process.platform === 'darwin' ? mac : []) {
        if (existsSync(candidate)) return candidate
    }
    const lookup = process.platform === 'win32' ? 'where.exe' : 'which'
    for (const name of ['microsoft-edge', 'microsoft-edge-stable', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'msedge']) {
        const result = spawnSync(lookup, [name], { encoding: 'utf8' })
        if (result.status === 0) return result.stdout.trim().split(/\r?\n/)[0]
    }
    throw new Error('Edge, Chrome, or Chromium not found. Specify its executable with --browser.')
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function remainingTime(deadline) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('Timed out waiting for the hosted thumbnail')
    return remaining
}

function waitForSocketOpen(socket, timeoutMs) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            socket.close()
            reject(new Error('Timed out connecting to the browser'))
        }, timeoutMs)
        const finish = callback => value => {
            clearTimeout(timer)
            socket.removeEventListener('open', onOpen)
            socket.removeEventListener('error', onError)
            socket.removeEventListener('close', onClose)
            callback(value)
        }
        const onOpen = finish(resolve)
        const onError = finish(() => reject(new Error('Failed to connect to browser')))
        const onClose = finish(() => reject(new Error('Browser connection closed before opening')))
        socket.addEventListener('open', onOpen, { once: true })
        socket.addEventListener('error', onError, { once: true })
        socket.addEventListener('close', onClose, { once: true })
    })
}

class DevTools {
    constructor(socket) {
        this.socket = socket
        this.nextId = 0
        this.pending = new Map()
        this.events = []
        socket.addEventListener('message', event => {
            const message = JSON.parse(event.data)
            if (message.id) {
                const pending = this.pending.get(message.id)
                if (!pending) return
                this.pending.delete(message.id)
                clearTimeout(pending.timer)
                if (message.error) pending.reject(new Error(message.error.message))
                else pending.resolve(message.result)
            } else {
                this.events.push(message)
            }
        })
        socket.addEventListener('close', () => {
            for (const pending of this.pending.values()) {
                clearTimeout(pending.timer)
                pending.reject(new Error('Browser connection closed'))
            }
            this.pending.clear()
        })
    }

    send(method, params = {}, sessionId, timeoutMs) {
        const id = ++this.nextId
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id)
                reject(new Error(`Timed out waiting for browser command: ${method}`))
            }, timeoutMs)
            this.pending.set(id, { resolve, reject, timer })
            try {
                this.socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
            } catch (error) {
                clearTimeout(timer)
                this.pending.delete(id)
                reject(error)
            }
        })
    }
}

async function connectBrowser(browser, profile, deadline) {
    const processError = { value: null }
    browser.once('error', error => { processError.value = error })
    let launcherExitTime
    while (Date.now() < deadline) {
        if (processError.value) throw processError.value
        try {
            const activePort = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')
            const [port, endpoint] = activePort.trim().split(/\r?\n/)
            const socket = new WebSocket(`ws://127.0.0.1:${port}${endpoint}`)
            try {
                await waitForSocketOpen(socket, remainingTime(deadline))
            } catch {
                socket.close()
                if (Date.now() >= deadline) throw new Error('Timed out connecting to the browser')
                await sleep(Math.min(100, remainingTime(deadline)))
                continue
            }
            return new DevTools(socket)
        } catch (error) {
            if (error.code !== 'ENOENT') throw error
            if (browser.exitCode !== null) {
                launcherExitTime ??= Date.now()
                if (Date.now() - launcherExitTime > 5000) {
                    throw new Error(
                        `Browser exited with code ${browser.exitCode} before opening DevTools`,
                        { cause: error },
                    )
                }
            }
        }
        await sleep(Math.min(100, remainingTime(deadline)))
    }
    throw new Error('Timed out waiting for the browser to start')
}

function waitForExit(child, timeoutMs) {
    if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
    return new Promise(resolve => {
        const timer = setTimeout(() => finish(false), timeoutMs)
        const finish = result => {
            clearTimeout(timer)
            child.removeListener('exit', onExit)
            child.removeListener('error', onError)
            resolve(result)
        }
        const onExit = () => finish(true)
        const onError = () => finish(false)
        child.once('exit', onExit)
        child.once('error', onError)
    })
}

async function terminateProcessTree(browser) {
    if (!browser.pid) return
    if (process.platform === 'win32') {
        const script = `$processes = @(Get-CimInstance Win32_Process); $ids = @(${browser.pid}); for ($i = 0; $i -lt $ids.Count; $i++) { $ids += @($processes | Where-Object { $_.ParentProcessId -eq $ids[$i] } | ForEach-Object { $_.ProcessId }) }; for ($i = $ids.Count - 1; $i -ge 0; $i--) { Stop-Process -Id $ids[$i] -Force -ErrorAction SilentlyContinue }`
        const killer = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
            stdio: 'ignore',
            windowsHide: true,
        })
        if (!await waitForExit(killer, 10000)) {
            killer.kill()
            await waitForExit(killer, 500)
            console.warn('Timed out stopping the browser process tree')
        }
        return
    }

    try { process.kill(-browser.pid, 'SIGTERM') } catch (error) {
        if (error.code !== 'ESRCH') console.warn(`Could not stop browser process group: ${error.message}`)
    }
    await sleep(500)
    try { process.kill(-browser.pid, 'SIGKILL') } catch (error) {
        if (error.code !== 'ESRCH') console.warn(`Could not force-stop browser process group: ${error.message}`)
    }
}

async function run(args) {
    if (typeof WebSocket === 'undefined') throw new Error('Node.js 22 or later is required')
    const format = (args.format || 'png').toLowerCase()
    if (!['png', 'jpg', 'webp', 'svg'].includes(format)) throw new Error(`Unsupported format: ${format}`)
    const timeout = Number(args.timeout || 30000)
    if (!Number.isFinite(timeout) || timeout <= 0) throw new Error('--timeout must be a positive number of milliseconds')
    const url = buildHostedRenderUrl(args, args['base-url'] || BASE_URL)
    const browserPath = findBrowser(args.browser)
    const output = path.resolve(args.output || `thumbnail.${format}`)
    const deadline = Date.now() + timeout
    const profile = await mkdtemp(path.join(os.tmpdir(), 'thumbnail-render-'))
    let browser
    let devtools
    try {
        browser = spawn(browserPath, [
            '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
            '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
        ], { stdio: 'ignore', detached: process.platform !== 'win32' })
        devtools = await connectBrowser(browser, profile, deadline)
        await devtools.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: profile, eventsEnabled: true }, undefined, remainingTime(deadline))
        const { targetId } = await devtools.send('Target.createTarget', { url: 'about:blank' }, undefined, remainingTime(deadline))
        const { sessionId } = await devtools.send('Target.attachToTarget', { targetId, flatten: true }, undefined, remainingTime(deadline))
        await devtools.send('Page.enable', {}, sessionId, remainingTime(deadline))
        const navigation = await devtools.send('Page.navigate', { url: url.toString() }, sessionId, remainingTime(deadline))
        if (navigation.errorText) throw new Error(`Navigation failed: ${navigation.errorText}`)

        let status
        let downloadId
        let completed = false
        while (Date.now() < deadline) {
            for (const event of devtools.events.splice(0)) {
                if (event.method === 'Browser.downloadWillBegin' && event.params.url.startsWith('blob:')) {
                    downloadId = event.params.guid
                }
                if (event.method === 'Browser.downloadProgress' && event.params.guid === downloadId) {
                    if (event.params.state === 'canceled') throw new Error('Browser download was canceled')
                    if (event.params.state === 'completed') completed = true
                }
            }
            const result = await devtools.send('Runtime.evaluate', {
                expression: 'window.thumbnailGeneratorStatus || null',
                returnByValue: true,
            }, sessionId, remainingTime(deadline))
            status = result.result.value
            if (status?.status === 'error') throw new Error('The hosted page reported a rendering error')
            if (status?.status === 'complete' && status.imageUrl) {
                const imageResult = await devtools.send('Runtime.evaluate', {
                    expression: `(async () => {
                        const result = window.thumbnailGeneratorResult;
                        if (!result?.imageUrl) return null;
                        const response = await fetch(result.imageUrl);
                        if (!response.ok) throw new Error('Failed to read generated image');
                        const bytes = new Uint8Array(await response.arrayBuffer());
                        let binary = '';
                        for (let offset = 0; offset < bytes.length; offset += 0x8000) {
                            binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
                        }
                        return { ...result, base64: btoa(binary) };
                    })()`,
                    awaitPromise: true,
                    returnByValue: true,
                }, sessionId, remainingTime(deadline))
                const image = imageResult.result.value
                if (!image?.base64) throw new Error('The hosted page did not expose the generated image bytes')
                const bytes = Buffer.from(image.base64, 'base64')
                if (!isExpectedImage(bytes, format)) throw new Error('The hosted page returned data that is not the requested image format')
                await mkdir(path.dirname(output), { recursive: true })
                await writeFile(output, bytes)
                console.log(JSON.stringify({ output, ...status }, null, 2))
                return
            }
            if (status?.status === 'complete' && completed && downloadId) {
                await mkdir(path.dirname(output), { recursive: true })
                await copyFile(path.join(profile, downloadId), output)
                console.log(JSON.stringify({ output, ...status }, null, 2))
                return
            }
            await sleep(Math.min(100, remainingTime(deadline)))
        }
        throw new Error(`Timed out after ${timeout} ms waiting for the thumbnail download`)
    } finally {
        if (devtools) {
            await devtools.send('Browser.close', {}, undefined, 2000).catch(error => {
                console.warn(`Could not close the browser cleanly: ${error.message}`)
            })
            devtools.socket.close()
        }
        if (browser && (!devtools || !await waitForExit(browser, 2000))) {
            await terminateProcessTree(browser)
            if (!await waitForExit(browser, 2000)) browser.kill('SIGKILL')
        }
        await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
}

function isExpectedImage(bytes, format) {
    if (format === 'png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    if (format === 'jpg') return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
    if (format === 'webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
    return bytes.toString('utf8', 0, Math.min(bytes.length, 256)).includes('<svg')
}

export async function main(argv = process.argv.slice(2)) {
    const args = readArgs(argv)
    if (args.help) {
        console.log(`Usage: node thumbnail-render.mjs --title "My title" [--output thumbnail.png]

Uses the hosted site and a locally installed Edge, Chrome, or Chromium.
Requires Node.js 22+. No repository checkout or npm packages are needed.

Options: --template, --title, --topic, --subtitle, --pill, --background,
  --logos, --resolution, --format (png/jpg/webp/svg), --output, --browser,
  --timeout (milliseconds), --base-url. Other --name value pairs become URL fields.`)
        return
    }
    await run(args)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    try {
        await main()
    } catch (error) {
        console.error(`Thumbnail generation failed: ${error.message}`)
        process.exitCode = 1
    }
}
