import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

test('gravity lets the robot fall, and building goes on where it was', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
  const studio = new Studio(page)
  const engine: string[] = []
  page.on('request', (r) => r.url().includes('/core/gravity') && engine.push(r.url()))
  // The engine waits until there is a picture from before the fall.
  let letGo = () => {}
  const isSeen = new Promise<void>((resolve) => (letGo = resolve))
  await page.route(/\/core\/gravity/, async (route) => {
    await isSeen
    await route.continue()
  })
  await studio.open()

  // Up in the air, so there is something to see.
  const robot: Project = JSON.parse(await readFile('e2e/drivetrain.json', 'utf8'))
  for (const p of robot.parts) p.position[1] += 100
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(robot)) })
  await expect(page.locator('#message')).toContainText('Opened')
  /** The middle of the view, where no tooltips come. */
  const view = () => page.screenshot({ clip: { x: 400, y: 150, width: 800, height: 550 } })
  const built = await view()
  const project = await studio.project()
  expect(engine).toEqual([])

  const gravity = page.getByRole('button', { name: 'Gravity', exact: true })
  await gravity.click()
  await expect(gravity).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#hint')).toContainText('This is what gravity does')
  await expect(page.locator('#parts-panel')).toBeHidden()
  // It moves, and then lies still.
  const start = await view()
  letGo()
  await expect.poll(async () => (await view()).equals(start), { timeout: 15_000 }).toBe(false)
  const isStill = async () => {
    const before = await view()
    await page.waitForTimeout(300)
    return before.equals(await view())
  }
  await expect.poll(isStill, { timeout: 15_000 }).toBe(true)
  await page.screenshot({ path: info.outputPath('fallen.png') })

  // Nothing can be edited meanwhile, and nothing has changed afterwards.
  await studio.press('ControlOrMeta+a', 'Delete', 'Escape')
  await expect(page.getByRole('button', { name: 'Build', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await studio.project()).toEqual(project)
  await expect.poll(async () => (await view()).equals(built)).toBe(true)

  // Turning it on and off faster than it can start leaves nothing behind.
  await studio.press('g', 'g', 'g', 'g', 'g')
  await expect(gravity).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#steps button')).toHaveCount(11)
  await gravity.click()
  await studio.press('g')
  await expect.poll(async () => (await view()).equals(built)).toBe(true)

  // Turning it on in the middle of a drag drops the part where it was.
  const solid = await studio.between(1, [-6.35, 6.35, 0], [6.35, 6.35, 0])
  await page.mouse.move(solid.x, solid.y)
  await page.mouse.down()
  await page.mouse.move(solid.x + 80, solid.y, { steps: 4 })
  await studio.press('g')
  await page.mouse.move(800, 500, { steps: 4 })
  await page.mouse.up()
  await expect(gravity).toHaveAttribute('aria-pressed', 'true')
  expect(await studio.project()).toEqual(project)
  expect(errors).toEqual([])
})
