import { chromium } from '@playwright/test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'vite'
import type { Part } from '../../src/core/part.ts'

/** Few enough shapes to hold in the page at once. */
const BATCH = 20

/** Draws every part with the app's own renderer and saves it as <id>.png, so the app can list parts without loading them. */
export async function saveThumbnails(ids: string[], folder: string) {
  const server = await createServer({ logLevel: 'error' })
  const browser = await chromium.launch()
  try {
    await server.listen()
    const page = await browser.newPage()
    await page.goto(server.resolvedUrls!.local[0])
    for (let i = 0; i < ids.length; i += BATCH) {
      const parts: Part[] = ids.slice(i, i + BATCH).map((id) => JSON.parse(readFileSync(join(folder, `${id}.json`), 'utf8')))
      const pictures = await page.evaluate(async (parts) => {
        const renderer = '/src/app/view.ts'
        const { drawThumbnails } = await import(renderer)
        return [...drawThumbnails(parts)] as [string, string][]
      }, parts)
      for (const [id, url] of pictures) writeFileSync(join(folder, `${id}.png`), Buffer.from(url.split(',')[1], 'base64'))
    }
  } finally {
    await browser.close()
    await server.close()
  }
}
