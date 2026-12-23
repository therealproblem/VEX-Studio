import { expect, test, type Page } from '@playwright/test'
import { EMPTY, type PlacedPart, type Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

const [BEAM, PIN, SPOOL, HOOK, HOOK_PIN] = [1, 2, 3, 4, 5]
const ROPE = '228-2500-430'
const place = (id: number, part: string, position: PlacedPart['position']): PlacedPart => ({ id, part, position, rotation: [0, 0, 0, 1] })
// A beam up high with a pin in its first hole, and a spool and another pinned beam below it.
const robot: Project = {
  ...EMPTY,
  parts: [
    place(BEAM, '228-2500-003', [0, 150, 0]),
    place(PIN, '228-2500-060', [-19.05, 150, 3.175]),
    place(SPOOL, '228-2500-420', [60, 60, 0]),
    place(HOOK, '228-2500-003', [-19.05, 70, 0]),
    place(HOOK_PIN, '228-2500-060', [-38.1, 70, 3.175]),
  ],
}

async function open(page: Page, project: Project = robot) {
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  return studio
}

async function takeRope(page: Page) {
  await page.getByLabel('Search parts').fill('12x Pitch Rope')
  await page.getByRole('button', { name: /^12x Pitch Rope/ }).click()
}

const ropes = (page: Page) => page.evaluate(() => [...(window as any).studio.library.keys()].filter((id: string) => id.startsWith('cable ')))

test('a rope is tied to two points like a cable, follows its parts and can be removed', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = await open(page)
  await takeRope(page)
  const hint = page.locator('#hint')
  await expect(hint).toContainText('Click a free pin or a spool')
  await page.screenshot({ path: info.outputPath('spots.png') })
  await studio.hover(PIN, await studio.freeEnd(PIN))
  await studio.click()
  await expect(hint).toContainText('for the other end')
  await studio.hover(HOOK_PIN, await studio.freeEnd(HOOK_PIN))
  await page.screenshot({ path: info.outputPath('preview.png') })
  await studio.click()
  const tied = (await studio.project()).cables!
  expect(tied).toHaveLength(1)
  expect(tied[0]).toMatchObject({ rope: ROPE, ends: [{ part: PIN }, { part: HOOK_PIN }] })

  // Only the spool is left, and nothing to go with it.
  await studio.press('Tab', 'Enter')
  await expect(hint).toContainText('reaches no other free pin or spool')
  await studio.press('Escape', 'f')
  await page.screenshot({ path: info.outputPath('tied.png') })

  const before = await ropes(page)
  const grip = await studio.between(BEAM, [6.35, 0, 0], [19.05, 0, 0]) // solid, unlike the middle
  await page.mouse.click(grip.x, grip.y)
  await studio.press('e')
  expect(await ropes(page)).not.toEqual(before)
  await studio.press('ControlOrMeta+z')
  expect(await ropes(page)).toEqual(before)

  // It is still there after a reload.
  const saved = await studio.project()
  await expect(page.locator('#saved')).toContainText('Saved in')
  await page.reload()
  await studio.ready()
  await expect.poll(() => studio.project()).toEqual(saved)
  expect(await ropes(page)).toHaveLength(1)
  expect(errors).toEqual([])
})

test('steps, the manual and gravity know the rope', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const cables: Project['cables'] = [{ id: 9, ends: [{ part: PIN, port: 1 }, { part: SPOOL, port: 0 }], rope: ROPE }]
  const steps = [{ piece: 0, parts: [BEAM, PIN] }, { piece: 0, parts: [SPOOL] }, { piece: 0, parts: [HOOK, HOOK_PIN] }]
  await open(page, { ...robot, cables, steps })
  await page.screenshot({ path: info.outputPath('spool.png') })
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#steps button').nth(2)).toContainText('1 × 12x Pitch Rope')
  await page.getByRole('button', { name: 'Manual', exact: true }).click()
  await expect(page.locator('#manual-note')).toContainText('4 pages.', { timeout: 30_000 })
  await expect(page.locator('.page.all')).toContainText('1 ×12x Pitch Rope')
  await page.getByRole('button', { name: 'Build', exact: true }).click()
  await page.getByRole('button', { name: 'Gravity', exact: true }).click()
  await page.waitForTimeout(3000)
  await page.screenshot({ path: info.outputPath('fallen.png') })
  expect(errors).toEqual([])
})

test('a rope whose ends moved too far apart is pointed out', async ({ page }) => {
  const cables: Project['cables'] = [{ id: 9, ends: [{ part: PIN, port: 1 }, { part: SPOOL, port: 0 }], rope: ROPE }]
  const parts = robot.parts.map((p) => (p.id === SPOOL ? { ...p, position: [300, 60, 0] as PlacedPart['position'] } : p))
  await open(page, { ...robot, parts, cables })
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#problems')).toContainText(/The 12x Pitch Rope.* is too short\. Its ends are \d+ mm apart, but it is only 140 mm long/)
})
