#!/usr/bin/env node

import { main } from '../public/thumbnail-render.mjs'

try {
    await main()
} catch (error) {
    console.error(`Thumbnail generation failed: ${error.message}`)
    process.exitCode = 1
}
