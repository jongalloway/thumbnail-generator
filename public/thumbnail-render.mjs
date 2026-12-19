#!/usr/bin/env node

import { spawn, spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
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
                if (message.error) pending.reject(new Error(message.error.message))
                else pending.resolve(message.result)
            } else {
                this.events.push(message)
            }
        })
        socket.addEventListener('close', () => {
            for (const pending of this.pending.values()) pending.reject(new Error('Browser connection closed'))
            this.pending.clear()
        })
    }

    send(method, params = {}, sessionId) {
        const id = ++this.nextId
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject })
            this.socket.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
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
                await new Promise((resolve, reject) => {
                  socket.addEventListener('open', resolve, { once: true })
                  socket.addEventListener('error', () => reject(new Error('Failed to connect to browser')), { once: true })
                })
            } catch {
                socket.close()
                await sleep(100)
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
        await sleep(100)
    }
    throw new Error('Timed out waiting for the browser to start')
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
    const profile = await mkdtemp(path.join(os.tmpdir(), 'thumbnail-render-'))
    let browser
    let devtools
    try {
        browser = spawn(browserPath, [
            '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
            '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank',
        ], { stdio: 'ignore' })
        const deadline = Date.now() + timeout
        devtools = await connectBrowser(browser, profile, deadline)
        await devtools.send('Browser.setDownloadBehavior', { behavior: 'allowAndName', downloadPath: profile, eventsEnabled: true })
        const { targetId } = await devtools.send('Target.createTarget', { url: 'about:blank' })
        const { sessionId } = await devtools.send('Target.attachToTarget', { targetId, flatten: true })
        await devtools.send('Page.enable', {}, sessionId)
        const navigation = await devtools.send('Page.navigate', { url: url.toString() }, sessionId)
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
            }, sessionId)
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
                }, sessionId)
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
                await rename(path.join(profile, downloadId), output)
                console.log(JSON.stringify({ output, ...status }, null, 2))
                return
            }
            await sleep(100)
        }
        throw new Error(`Timed out after ${timeout} ms waiting for the thumbnail download`)
    } finally {
        if (devtools) {
            await devtools.send('Browser.close').catch(error => {
                console.warn(`Could not close the browser cleanly: ${error.message}`)
            })
            devtools.socket.close()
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
