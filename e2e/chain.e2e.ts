import { expect, test } from '@playwright/test'
import type { Vec3 } from '../src/core/vec.ts'
import { Studio } from './studio.ts'

/** Where a chain hinge sits in a sprocket's gap, counted from the one along x. */
const gap = (teeth: number, i: number): Vec3 => {
  const [turned, radius] = [(2 * Math.PI * i) / teeth, 3.175 / Math.sin(Math.PI / teeth)]
  return [radius * Math.cos(turned), radius * Math.sin(turned), 0]
}
const EYES: Vec3 = [0, 0, -6.35]

async function placeSprocket(studio: Studio) {
  await studio.open()
  await studio.take('8 Tooth Sprocket')
  await studio.page.mouse.move(640, 420)
  await studio.click()
  await studio.press('Escape')
  const id = await studio.lastId()
  await studio.take('Chain Link')
  return id
}

test('chain bends around a sprocket until it closes', async ({ page }) => {
  const studio = new Studio(page)
  await studio.hover(await placeSprocket(studio), gap(8, 0))
  await studio.click()
  // The far end of each link is where the next one goes. It has to follow the sprocket all the way back to the start.
  for (let i = 1; i < 8; i++) {
    await studio.hover(await studio.lastId(), EYES)
    await studio.click()
  }
  expect((await studio.project()).parts).toHaveLength(9)
  expect(await studio.joints()).toHaveLength(8 * 3)
  expect(await studio.pieces()).toBe(1)
})

test('R lets chain leave a sprocket straight, and only for that link', async ({ page }) => {
  const studio = new Studio(page)
  const sprocket = await placeSprocket(studio)
  await studio.hover(sprocket, gap(8, 2)) // the top one
  await studio.press('r')
  await studio.click()
  await studio.hover(await studio.lastId(), EYES)
  await studio.click()
  const [, first, second] = (await studio.project()).parts
  expect(second.position[1]).toBeCloseTo(first.position[1])
  expect(second.rotation).toEqual(first.rotation)

  await studio.hover(sprocket, gap(8, 4))
  await studio.click()
  const joints = (await studio.joints()).filter((j) => [j.male[0], j.female[0]].includes(sprocket))
  expect(joints).toHaveLength(1 + 2) // the straight link touches with one end, the bent one with both
})

test('Shift-drag lays chain around a sprocket, either way, up to where it began', async ({ page }, info) => {
  const studio = new Studio(page)
  const sprocket = await placeSprocket(studio)
  const links = async () => (await studio.project()).parts.length - 1
  const goTo = async (...gaps: number[]) => {
    for (const i of gaps) await studio.hover(sprocket, gap(8, i))
  }

  for (const way of [1, -1]) {
    await goTo(0)
    await expect(page.locator('#hint')).toContainText('Shift-drag')
    await page.keyboard.down('Shift')
    await page.mouse.down()
    await goTo(way, 2 * way, 3 * way, 4 * way, 3 * way) // too far, and back
    expect(await links()).toBe(0) // only shown until the button is let go
    await page.screenshot({ path: info.outputPath(`around${way}.png`) })
    await page.mouse.up()
    expect(await links()).toBe(3)
    expect(await studio.joints()).toHaveLength(3 * 2 + 2) // both ends of each link sit in a gap

    // On from the end. It goes no further than the first link, and doesn't turn back over the last one.
    await page.mouse.down()
    await goTo(2 * way, way)
    await goTo(2 * way, 3 * way, 4 * way, 5 * way, 6 * way, 7 * way, 8 * way, 9 * way)
    await page.mouse.up()
    await page.keyboard.up('Shift')
    expect(await links()).toBe(8)
    expect(await studio.joints()).toHaveLength(8 * 3)
    expect(await studio.pieces()).toBe(1)
    await studio.press('ControlOrMeta+z', 'ControlOrMeta+z')
    expect(await links()).toBe(0)
    await studio.take('Chain Link')
  }
})

test('Shift can be pressed and let go in the middle of a drag', async ({ page }) => {
  const studio = new Studio(page)
  const sprocket = await placeSprocket(studio)
  await studio.hover(sprocket, gap(8, 2))
  await page.mouse.down()
  await studio.hover(sprocket, gap(8, 4))
  await page.keyboard.down('Shift')
  await page.keyboard.up('Shift')
  await page.keyboard.down('Shift')
  await studio.press('r') // does nothing until the row is laid
  await page.mouse.up()
  await page.keyboard.up('Shift')
  expect((await studio.project()).parts).toHaveLength(1 + 2)
  expect(await studio.joints()).toHaveLength(2 * 2 + 1)
})

test('clicks and two drags close a loop around two sprockets', async ({ page }) => {
  const studio = new Studio(page)
  await studio.open()
  // Ten links apart.
  const parts = [0, 63.5].map((x, i) => ({ id: i + 1, part: '228-2500-232', position: [x, 20, 0], rotation: [0, 0, 0, 1] }))
  const project = { ...(await studio.project()), parts }
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')

  await studio.take('Chain Link')
  await studio.hover(1, gap(8, 2))
  for (const [to, bottomOrTop] of [[2, 6], [1, 2]]) {
    for (let i = 0; i < 4; i++) {
      await studio.click()
      await studio.hover(await studio.lastId(), EYES)
    }
    await page.mouse.down()
    await studio.hover(to, gap(8, bottomOrTop))
    await page.mouse.up()
    await studio.hover(await studio.lastId(), EYES)
  }
  expect((await studio.project()).parts).toHaveLength(2 + 8 + 20)
  expect(await studio.pieces()).toBe(1)
  // 28 hinges. On each sprocket, five of them sit in a gap with a bar and a pair of eyes.
  expect(await studio.joints()).toHaveLength(28 + 2 * 5 * 2)
})
