#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'playwright'

const BASE_URL = 'https://jongalloway.github.io/thumbnail-generator/'

function readArgs(argv) {
    const args = {}
    for (let index = 2; index < argv.length; index += 1) {
        const token = argv[index]
        if (token === '--help' || token === '-h') {
            args.help = true
        } else if (token.startsWith('--')) {
            const name = token.slice(2)
            args[name] = argv[++index] || ''
        }
    }
    return args
}

function printHelp() {
    console.log(`
Download a thumbnail rendered by the hosted Thumbnail Generator.

Usage:
  node scripts/hosted-render.mjs --template dotnet-blog --title "My Title" [options]

Options:
  --template     Template ID (default: dotnet-blog)
  --title        Template title or topic field
  --subtitle     Subtitle text
  --pill         Pill/badge text
  --background   Background ID; omit to choose randomly
  --logos        Comma-separated preset logo IDs
  --resolution   1200x630, 1920x1080, or 1280x720
  --format       jpg, png, webp, or svg (default: png)
  --output       Output file path
  --base-url     Hosted app URL (default: ${BASE_URL})
  --timeout      Browser render timeout in milliseconds (default: 30000)

Any other --name value is passed to the page as a query parameter.
`)
}

const args = readArgs(process.argv)
if (args.help) {
    printHelp()
    process.exit(0)
}

const baseUrl = args['base-url'] || BASE_URL
const format = (args.format || 'png').toLowerCase()
const template = args.template || 'dotnet-blog'
const timeout = Number(args.timeout || 30000)
const knownArgs = new Set([
    'base-url',
    'format',
    'template',
    'title',
    'subtitle',
    'pill',
    'background',
    'logos',
    'resolution',
    'output',
    'timeout',
])

const url = new URL(baseUrl)
url.searchParams.set('render', '1')
url.searchParams.set('template', template)
url.searchParams.set('format', format)

if (args.title) url.searchParams.set('title', args.title)
if (args.subtitle) url.searchParams.set('subtitle', args.subtitle)
if (args.pill) url.searchParams.set('pill', args.pill)
if (args.background) url.searchParams.set('background', args.background)
if (args.logos) url.searchParams.set('logos', args.logos)
if (args.resolution) url.searchParams.set('resolution', args.resolution)

for (const [name, value] of Object.entries(args)) {
    if (!knownArgs.has(name) && value) {
        url.searchParams.set(name, value)
    }
}

const output = args.output
    ? path.resolve(args.output)
    : path.resolve(`thumbnail.${format}`)

fs.mkdirSync(path.dirname(output), { recursive: true })

const browser = await chromium.launch({ headless: true })
try {
    const context = await browser.newContext({ acceptDownloads: true })
    const page = await context.newPage()
    const downloadPromise = page.waitForEvent('download', { timeout })

    await page.goto(url.toString(), { waitUntil: 'networkidle', timeout })
    await page.waitForFunction(
        () => window.thumbnailGeneratorStatus?.status === 'complete'
            || window.thumbnailGeneratorStatus?.status === 'error',
        { timeout },
    )

    const status = await page.evaluate(() => window.thumbnailGeneratorStatus)
    if (status?.status !== 'complete') {
        throw new Error(`Thumbnail rendering failed for ${url.toString()}`)
    }

    const download = await downloadPromise
    await download.saveAs(output)

    console.log(JSON.stringify({
        output,
        template: status.template,
        background: status.background,
        resolution: status.resolution,
        format: status.format,
    }, null, 2))
} finally {
    await browser.close()
}
