import { expect, test, type Page } from '@playwright/test'
import type { Camera, Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

const [BEAM, CORNER] = ['228-2500-026', '228-2500-134']
const camera: Camera = { position: [69.85, 31.6, 500], target: [69.85, 31.6, 0], aspect: 1.5 }
/** From the front: a corner connector, a long beam, and another corner connector that the beam hides. */
const project = {
  version: 1,
  kit: 'vexiq',
  parts: [
    { id: 1, part: BEAM, position: [69.85, 31.6, 0], rotation: [0, 0, 0, 1] },
    { id: 2, part: CORNER, position: [69.85, 31.6, -60], rotation: [0, 0, 0, 1] },
    { id: 3, part: CORNER, position: [69.85, 31.6, 60], rotation: [0, 0, 0, 1] },
  ],
  steps: [
    { piece: 0, parts: [1], camera },
    { piece: 0, parts: [2], camera },
    { piece: 0, parts: [3], camera },
  ],
} as Project

/** The first row is the whole robot. */
const step = (page: Page, number: number) => page.locator('#steps button').nth(number)
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function open(page: Page) {
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  return studio
}

test('see through fades what hides the selected or new parts', async ({ page }, info) => {
  const studio = await open(page)
  const see = button(page, 'See through')
  const view = page.locator('#view')
  await expect(see).toHaveAttribute('aria-pressed', 'false')
  await button(page, 'Steps').click()
  await step(page, 2).click()
  await page.mouse.move(5, 5)
  for (const style of ['standard', 'instructions', 'blueprint', 'vex']) {
    await page.getByLabel('Style').selectOption(style)
    const solid = await view.screenshot()
    await see.click()
    await page.mouse.move(5, 5)
    await expect.poll(studio.faded).toEqual([1])
    expect((await view.screenshot()).equals(solid), style).toBe(false)
    await see.click()
    await page.mouse.move(5, 5)
    expect(await studio.faded()).toEqual([])
    expect((await view.screenshot()).equals(solid), style).toBe(true)
  }

  // It follows the step and the camera, and is kept after a reload.
  await see.click()
  await expect.poll(studio.faded).toEqual([1])
  await step(page, 3).click()
  await expect.poll(studio.faded).toEqual([])
  const half = (await view.boundingBox())!.height / 2 // turns the camera around
  await studio.orbit(half, 0)
  await expect.poll(studio.faded).toEqual([1, 2])
  await page.reload()
  await studio.ready()
  await expect(see).toHaveAttribute('aria-pressed', 'true')

  // While building, it is about the selected part.
  expect(await studio.faded()).toEqual([])
  await studio.hover(3, [0, 0, 3.175])
  await studio.click()
  await studio.orbit(half, -60) // also lower, or the connector shows under the beam
  await page.screenshot({ path: info.outputPath('build.png') })
  await expect.poll(studio.faded).toContain(1)
  await page.keyboard.press('Escape')
  await expect.poll(studio.faded).toEqual([])
})

for (const style of ['instructions', 'vex'])
  test(`a manual page with hidden parts has a see through switch of its own (${style})`, async ({ page }, info) => {
    const studio = await open(page)
    await page.getByLabel('Style').selectOption(style)
    await button(page, 'Manual').click()
    const print = button(page, 'Print or save as PDF')
    await expect(print).toBeEnabled({ timeout: 20_000 })
    const own = page.locator('.page .see-through')
    const pictures = () => page.locator('.page').evaluateAll((all) => all.map((p) => [...p.querySelectorAll<HTMLImageElement>('.shot img')].map((i) => i.src).join()))
    await expect(own).toHaveCount(1)
    await expect(own).toHaveAttribute('aria-pressed', 'false')
    const blocked = page.locator('.page', { has: page.locator('.see-through') })
    await expect(blocked.locator('.shot img').last()).toHaveAttribute('alt', /after step 2/)
    const at = await blocked.evaluate((e) => [...e.parentElement!.querySelectorAll('.page')].indexOf(e))
    const [before, text] = [await pictures(), await page.locator('.page').allTextContents()]
    await blocked.screenshot({ path: info.outputPath('off.png') })

    // It draws only its own page again.
    await own.click()
    await expect(own).toHaveAttribute('aria-pressed', 'true')
    await expect(own).toBeFocused()
    await expect(print).toBeEnabled()
    await blocked.screenshot({ path: info.outputPath('on.png') })
    const after = await pictures()
    expect(after.flatMap((src, i) => (src === before[i] ? [] : [i]))).toEqual([at])
    expect(await page.locator('.page').allTextContents()).toEqual(text)
    const settings = async () => (await studio.project()).steps!.map((s) => s.seeThrough)
    expect((await settings())[1]).toBe(true)
    expect((await settings())[2]).toBe(undefined)

    // It can be undone, isn't printed, and wins over the switch for everything.
    await own.click()
    await expect(own).toHaveAttribute('aria-pressed', 'false')
    expect((await settings())[1]).toBe(false)
    await page.locator('#see-through').click()
    await expect(print).toBeEnabled({ timeout: 20_000 })
    await expect(own).toHaveAttribute('aria-pressed', 'false')
    await page.emulateMedia({ media: 'print' })
    await expect(own).toBeHidden()
  })
