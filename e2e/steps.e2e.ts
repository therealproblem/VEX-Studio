import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { PlacedPart, Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const rows = (page: Page) => page.locator('#steps button')
const shown = (page: Page): Promise<PlacedPart[]> => page.evaluate(() => (window as any).studio.steps().shown)
const slide = (page: Page, to: number) => page.getByLabel('Split apart').fill(String(to))

async function openProject(page: Page, project: Project) {
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  return studio
}
const drivetrain = async (): Promise<Project> => JSON.parse(await readFile('e2e/drivetrain.json', 'utf8'))

test('shows the drivetrain step by step and splits it apart', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const project = await drivetrain()
  const studio = await openProject(page, project)
  await button(page, 'Steps').click()
  await expect(rows(page)).toHaveCount(11)
  await expect(rows(page).nth(0)).toHaveText('Whole robot31 parts')
  await expect(rows(page).nth(1)).toHaveText('Step 11 × 2x12 Beam')
  await expect(rows(page).nth(10)).toHaveText('Step 104 × Tire (200 mm Travel)')
  await expect(page.locator('#problems')).toBeEmpty()
  await expect(button(page, 'Delete')).toBeHidden()

  const byId = (parts: PlacedPart[]) => new Map(parts.map((p) => [p.id, p.position]))
  const built = byId(project.parts)
  expect(byId(await shown(page))).toEqual(built)

  // Part of the way, only the last steps have come off.
  await slide(page, 150)
  const partly = await shown(page)
  const moved = partly.filter((p) => p.position.join() !== built.get(p.id)!.join())
  expect(new Set(moved.map((p) => p.part))).toEqual(new Set(['228-2500-209', '228-2500-208']))
  await page.screenshot({ path: info.outputPath('partly.png') })
  await slide(page, 1000)
  expect((await shown(page)).filter((p) => p.position.join() === built.get(p.id)!.join())).toHaveLength(1)
  await page.screenshot({ path: info.outputPath('apart.png') })
  await slide(page, 0)
  expect(byId(await shown(page))).toEqual(built)

  // Steps add up.
  await rows(page).nth(4).click()
  expect(await shown(page)).toHaveLength(9)
  await page.keyboard.press('ArrowDown')
  await expect(rows(page).nth(5)).toHaveAttribute('aria-current', 'true')
  expect(await shown(page)).toHaveLength(13)
  await page.screenshot({ path: info.outputPath('step5.png') })
  for (let i = 0; i < 9; i++) await page.keyboard.press('ArrowDown')
  await expect(rows(page).nth(10)).toHaveAttribute('aria-current', 'true')
  await page.screenshot({ path: info.outputPath('step10.png') })

  // Looking changes nothing, and dragging turns the camera instead of moving parts.
  await page.mouse.move(700, 450)
  await page.mouse.down()
  await page.mouse.move(820, 470, { steps: 4 })
  await page.mouse.up()
  await page.keyboard.press('Delete')
  await page.keyboard.press('Escape')
  await expect(button(page, 'Delete')).toBeVisible()
  expect(await studio.project()).toEqual(project)
  expect(errors).toEqual([])
})

test('overlapping parts are reported instead of guessed at', async ({ page }) => {
  const project = await drivetrain()
  const beam = project.parts.find((p) => p.part === '228-2500-026')!
  project.parts.push({ ...beam, id: 90, position: [beam.position[0] + 3, beam.position[1] + 2, beam.position[2] + 1] })
  project.parts.push({ id: 91, part: '228-2604', position: [400, 50, 0], rotation: [0, 0, 0, 1] })
  await openProject(page, project)
  await button(page, 'Steps').click()
  await expect(page.locator('#problems')).toContainText('hold each other in place')
  await expect(page.locator('#problems')).toContainText('2x12 Beam')
  await expect(page.locator('#problems')).toContainText('Not joined to the rest')
  await expect(page.locator('#problems')).toContainText('1 × Robot Battery')

  // Fix it by hand, and the steps are worked out again.
  await button(page, 'Build').click()
  await page.keyboard.press('ControlOrMeta+z')
  await button(page, 'Steps').click()
  await expect(page.locator('#problems')).toHaveText('Nothing here yet. Build something first.')
})

test('the style applies to building, the steps and the manual', async ({ page }, info) => {
  const errors: string[] = []
  page.on('console', (m) => (m.type() === 'error' || m.text().includes('GL_INVALID')) && errors.push(m.text()))
  await openProject(page, await drivetrain())
  const view = page.locator('#view')
  const building = await view.screenshot()
  const pick = (style: string) => page.getByLabel('Style').selectOption(style)
  await pick('blueprint')
  expect((await view.screenshot({ path: info.outputPath('building.png') })).equals(building)).toBe(false)
  await button(page, 'Steps').click()
  await expect(page.getByLabel('Style')).toHaveValue('blueprint')
  await rows(page).nth(9).click()
  await slide(page, 120)
  const seen = new Set<string>()
  for (const style of ['standard', 'instructions', 'vex', 'realistic', 'blueprint']) {
    await pick(style)
    seen.add((await view.screenshot({ path: info.outputPath(`${style}.png`) })).toString('base64'))
  }
  expect(seen.size).toBe(5)

  // The manual is drawn again when the style changes, even while it is still being drawn.
  await button(page, 'Manual').click()
  const done = () => expect(button(page, 'Print or save as PDF')).toBeEnabled({ timeout: 20_000 })
  const picture = page.locator('.page .shot img').first()
  await done()
  const blue = await picture.getAttribute('src')
  await page.screenshot({ path: info.outputPath('manual.png') })
  await pick('realistic')
  await pick('instructions')
  await done()
  expect(await picture.getAttribute('src')).not.toBe(blue)
  await expect(page.locator('.page')).toHaveCount(11)

  // Going back to the first style brings back the first look.
  await pick('standard')
  await button(page, 'Build').click()
  await page.mouse.move(5, 5)
  expect((await view.screenshot()).equals(building)).toBe(true)
  expect(errors).toEqual([])
})

test('the steps are worked out while building pauses, before they are asked for', async ({ page }) => {
  const studio = new Studio(page)
  await studio.open()
  let started = 0
  page.on('worker', () => started++)
  await page.locator('#file').setInputFiles('e2e/drivetrain.json')
  await expect(page.locator('#message')).toContainText('Opened')
  await expect.poll(() => started).toBe(1)
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#steps button')).toHaveCount(11)
  expect(started).toBe(1)

  // After a reload too.
  await expect(page.locator('#saved')).toContainText('Saved in this browser')
  await page.reload()
  await expect.poll(() => started).toBe(2)
})
