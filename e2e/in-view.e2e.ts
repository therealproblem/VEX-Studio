import { expect, test, type Page } from '@playwright/test'
import type { Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

declare const studio: { locate(id: number, connector: number): { x: number; y: number; visible: boolean } }

const [BEAM, PLATE, CORNER] = ['228-2500-026', '228-2500-059', '228-2500-134']
const UPRIGHT = [0, 0, 0, 1]

async function open(page: Page, parts: object[]) {
  const studio = new Studio(page)
  await studio.open()
  const project = { version: 1, kit: 'vexiq', parts } as Project
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  return studio
}
const pick = (page: Page, style: string) => page.getByLabel('Style').selectOption(style)
/** The middle of the view, where no tooltips come. */
const view = (page: Page) => page.screenshot({ clip: { x: 400, y: 150, width: 800, height: 550 } })
const placeOf = async (studio: Studio, id: number) => (await studio.project()).parts.find((p) => p.id === id)!.position

test('a pin goes in a beam that was turned, and nothing disappears', async ({ page }) => {
  // Half a turn around a diagonal, as rounded by the app.
  const studio = await open(page, [{ id: 1, part: BEAM, position: [0, 76.05, 0], rotation: [0.707106781, 0.707106781, 0, 0] }])
  await pick(page, 'instructions')
  const pin = await studio.attach('1x1 Connector Pin', 1, [-6.35, 6.35, 0])
  expect((await placeOf(studio, pin)).every(Number.isFinite)).toBe(true)
  const before = await studio.project()
  await expect(page.locator('#saved')).toContainText('Saved')
  await page.reload()
  await studio.ready()
  expect(await studio.project()).toEqual(before)
})

for (const style of ['standard', 'instructions'])
  test(`a held part stays in front of what the pointer is over (${style})`, async ({ page }) => {
    const wall = { id: 1, part: PLATE, position: [0, 76.2, 0], rotation: UPRIGHT }
    const studio = await open(page, [wall, { id: 2, part: BEAM, position: [0, 12.55, 120], rotation: UPRIGHT }])
    await pick(page, style)
    // A new part.
    await studio.take('2x12 Beam')
    await studio.hover(1, [6.35, 6.35, 0])
    await studio.click()
    await studio.press('Escape')
    expect((await placeOf(studio, await studio.lastId()))[2]).toBeGreaterThan(5)
    await studio.press('Delete')
    // One that was there already.
    const solid = await studio.between(2, [-6.35, 6.35, 0], [6.35, 6.35, 0])
    await page.mouse.move(solid.x, solid.y)
    await page.mouse.down()
    await studio.hover(1, [6.35, 44.45, 0])
    await page.mouse.up()
    expect((await placeOf(studio, 2))[2]).toBeGreaterThan(5)
    expect((await placeOf(studio, 2))[1]).toBeGreaterThan(12.55)
  })

test('what is in view stays there when the style changes', async ({ page }) => {
  // One part far ahead and one behind the camera, once it is close to the middle between them.
  await open(page, [
    { id: 1, part: CORNER, position: [-111, 15, -333], rotation: UPRIGHT },
    { id: 2, part: CORNER, position: [111, 415, 333], rotation: UPRIGHT },
  ])
  const box = (await page.locator('#view').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
  for (let i = 0; i < 14; i++) await page.mouse.wheel(0, -500)
  const isIn = async () => {
    const { x, y, visible } = await page.evaluate(() => studio.locate(1, 0))
    return visible && x > 0 && x < box.width && y > 0 && y < box.height
  }
  expect(await isIn()).toBe(true)
  for (const style of ['realistic', 'instructions', 'standard', 'blueprint', 'vex', 'realistic']) {
    await pick(page, style)
    expect(await isIn(), style).toBe(true)
  }
})

test('a two-finger click and drag moves the view along, and no parts', async ({ page }) => {
  const app = await open(page, [{ id: 1, part: PLATE, position: [0, 76.2, 0], rotation: UPRIGHT }])
  await pick(page, 'instructions') // drawn flat, so near and far move alike
  const before = await app.project()
  const spot = () => page.evaluate(() => studio.locate(1, 0))
  const from = await spot()
  await app.pan(150, 100)
  const to = await spot()
  expect([to.x - from.x, to.y - from.y].map(Math.round)).toEqual([150, 100])
  expect(await app.project()).toEqual(before)
})

test('leaving the manual before it is drawn leaves the view alone', async ({ page }) => {
  let goOn = () => {}
  const isBack = new Promise<void>((resolve) => (goOn = resolve))
  await page.route(/steps\.worker/, async (route) => {
    await isBack
    await route.continue()
  })
  await open(page, [{ id: 1, part: BEAM, position: [0, 12.55, 0], rotation: UPRIGHT }])
  await pick(page, 'vex')
  const before = await view(page)
  await page.getByRole('button', { name: 'Manual', exact: true }).click()
  await page.getByRole('button', { name: 'Build', exact: true }).click()
  await page.mouse.move(5, 5)
  await expect.poll(async () => (await view(page)).equals(before)).toBe(true)
  goOn()
  await page.waitForTimeout(1500) // the steps are worked out, and then nothing should happen
  expect((await view(page)).equals(before)).toBe(true)
})
