import { expect, test, type Page } from '@playwright/test'
import { EMPTY, type PlacedPart, type Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

const [LEFT, RIGHT, ASIDE, STANDOFF, PIN, BEAM] = [1, 2, 3, 4, 5, 6]
const place = (id: number, part: string, position: PlacedPart['position']): PlacedPart => ({ id, part, position, rotation: [0, 0, 0, 1] })
const [PULLEY, BELT, BAND] = ['228-2500-165', '228-2500-223', '228-2500-468']
const robot: Project = {
  ...EMPTY,
  parts: [
    place(LEFT, PULLEY, [0, 60, 0]),
    place(RIGHT, PULLEY, [38.1, 60, 0]),
    place(ASIDE, PULLEY, [90, 60, 25.4]), // not in line with the others
    place(STANDOFF, '228-2500-067', [0, 130, 0]),
    place(PIN, '228-2500-060', [101.6, 130, 0]),
    place(BEAM, '228-2500-003', [101.6, 130, -3.175]),
  ],
}

async function open(page: Page, project: Project = robot) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  return { studio, errors }
}

async function take(page: Page, name: string) {
  await page.getByLabel('Search parts').fill(name)
  await page.getByRole('button', { name, exact: true }).click()
}

test('a belt goes around two pulleys in line, with a click on each', async ({ page }, info) => {
  const { studio, errors } = await open(page)
  const hint = page.locator('#hint')
  await take(page, '2x50mm Rubber Belt')
  await expect(hint).toContainText('Click the first pulley')
  await page.screenshot({ path: info.outputPath('spots.png') })
  // Anywhere on the pulley will do, such as one of its holes.
  await studio.hover(LEFT, [-6.35, -6.35, 0])
  await studio.click()
  await expect(hint).toContainText('Now click the other pulley')
  await studio.hover(ASIDE, [0, 0, 0])
  await studio.click()
  expect((await studio.project()).cables).toBeUndefined()
  await studio.hover(RIGHT, [0, 0, 0])
  await page.screenshot({ path: info.outputPath('preview.png') })
  await studio.click()
  expect((await studio.project()).cables).toMatchObject([{ rope: BELT, ends: [{ part: LEFT, port: 0 }, { part: RIGHT, port: 0 }] }])
  await studio.press('Tab', 'Enter')
  await expect(hint).toContainText('fits around no other pulley')
  await studio.press('Escape')

  // Picked with a click halfway between the pulleys, on top of the belt, and removed.
  const [left, right] = [await studio.between(LEFT, [0, 0, 0], [0, 0, 0]), await studio.between(RIGHT, [0, 0, 0], [0, 0, 0])]
  const x = (left.x + right.x) / 2
  for (let y = (left.y + right.y) / 2; !(await hint.textContent())!.includes('remove this belt'); y -= 3) {
    expect(y).toBeGreaterThan(0)
    await page.mouse.click(x, y)
  }
  await studio.press('Delete')
  expect((await studio.project()).cables).toBeUndefined()
  expect(errors).toEqual([])
})

test('a rubber band stretches between a standoff and a pin, and follows them', async ({ page }, info) => {
  const { studio, errors } = await open(page)
  await take(page, 'Silicone Rubber Band #32')
  const hint = page.locator('#hint')
  await expect(hint).toContainText('Click a free pin or a standoff')
  const middle = await studio.between(STANDOFF, [0, 0, -28.575], [0, 0, 3.175])
  await page.mouse.move(middle.x, middle.y, { steps: 3 })
  await studio.click()
  await expect(hint).toContainText('for the other end')
  await studio.hover(PIN, await studio.freeEnd(PIN))
  await page.screenshot({ path: info.outputPath('preview.png') })
  await studio.click()
  await studio.press('Escape')
  const [band] = (await studio.project()).cables!
  expect(band).toMatchObject({ rope: BAND, ends: [{ part: STANDOFF }, { part: PIN, port: 1 }] })
  expect(band.ends[0].port).toBeGreaterThan(1) // on its side, not on the pins at its ends

  const shapes = () => page.evaluate(() => [...(window as any).studio.library.keys()].filter((id: string) => id.startsWith('cable ')))
  const before = await shapes()
  await studio.hover(STANDOFF, [0, 0, 3.175])
  await studio.click()
  await studio.press('e')
  expect(await shapes()).not.toEqual(before)
  await studio.press('ControlOrMeta+z')
  expect(await shapes()).toEqual(before)
  const saved = await studio.project()
  await expect(page.locator('#saved')).toContainText('Saved in')
  await page.reload()
  await studio.ready()
  await expect.poll(() => studio.project()).toEqual(saved)
  expect(errors).toEqual([])
})

const cables: Project['cables'] = [
  { id: 8, ends: [{ part: LEFT, port: 0 }, { part: RIGHT, port: 0 }], rope: BELT },
  { id: 9, ends: [{ part: STANDOFF, port: 4 }, { part: PIN, port: 1 }], rope: BAND },
]

test('steps, the manual and gravity know belts and bands', async ({ page }, info) => {
  const steps = [{ piece: 0, parts: [LEFT, RIGHT] }, { piece: 0, parts: [ASIDE, STANDOFF] }, { piece: 0, parts: [PIN, BEAM] }]
  const { errors } = await open(page, { ...robot, cables, steps })
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#steps')).toContainText('1 × 2x50mm Rubber Belt')
  await expect(page.locator('#steps')).toContainText('1 × Silicone Rubber Band #32')
  await page.getByRole('button', { name: 'Manual', exact: true }).click()
  await expect(page.locator('#manual-note')).toContainText('4 pages.', { timeout: 30_000 })
  await expect(page.locator('.page.all')).toContainText('1 ×2x50mm Rubber Belt')
  await page.getByRole('button', { name: 'Build', exact: true }).click()
  await page.getByRole('button', { name: 'Gravity', exact: true }).click()
  await page.waitForTimeout(3000)
  await page.screenshot({ path: info.outputPath('fallen.png') })
  expect(errors).toEqual([])
})

test('a belt or band that no longer fits is pointed out', async ({ page }) => {
  const parts = robot.parts.map((p) => (p.id === RIGHT ? { ...p, position: [38.1, 60, 12.7] as PlacedPart['position'] } : p.id === PIN || p.id === BEAM ? { ...p, position: [600, 130, 0] as PlacedPart['position'] } : p))
  await open(page, { ...robot, parts, cables })
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#problems')).toContainText('The 2x50mm Rubber Belt would come off, because its pulleys are not in line.')
  await expect(page.locator('#problems')).toContainText('The Silicone Rubber Band #32 would have to stretch too far.')
})
