import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { isCableShape } from '../src/core/cables.ts'
import type { PlacedPart, Project } from '../src/core/project.ts'
import { distance, type Vec3 } from '../src/core/vec.ts'
import { Studio } from './studio.ts'

/** How far a part is from where it was. */
const strayedBy = (id: number, from: PlacedPart[], to: PlacedPart[]) => distance(...([from, to].map((list) => list.find((p) => p.id === id)!.position) as [Vec3, Vec3]))
/** How far any part is from where it was. */
const strayed = (from: PlacedPart[], to: PlacedPart[]) => Math.max(...from.filter((p) => !isCableShape(p.part)).map(({ id }) => strayedBy(id, from, to)))

/** Where the parts are once they lie still. */
async function settled(studio: Studio, from: PlacedPart[]) {
  await expect.poll(async () => strayed(from, await studio.moving()), { timeout: 15_000 }).toBeGreaterThan(0)
  let last = await studio.moving()
  await expect
    .poll(async () => {
      const before = last
      await studio.page.waitForTimeout(300)
      return strayed(before, (last = await studio.moving()))
    }, { timeout: 15_000 })
    .toBe(0)
  return last
}

/** Where a spot of the robot as built is in the view, from its middle and for its height. Only the camera changes that. */
async function aim(studio: Studio): Promise<Vec3> {
  const [{ x, y }, box] = [await studio.between(1, [-6.35, 6.35, 0], [6.35, 6.35, 0]), (await studio.page.locator('#view').boundingBox())!]
  return [(x - box.x - box.width / 2) / box.height, (y - box.y - box.height / 2) / box.height, 0]
}

test('the simulation lets the robot fall, and building goes on where it was', async ({ page }, info) => {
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
  const [project, aimed] = [await studio.project(), await aim(studio)]

  // The engine isn't fetched before the simulation is on.
  const simulation = page.getByRole('button', { name: 'Simulation', exact: true })
  expect(engine).toEqual([])
  await simulation.click()
  await expect(simulation).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#hint')).toContainText('This simulates your robot')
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
  // The camera has not gone down with it.
  expect(distance(await aim(studio), aimed)).toBeLessThan(0.002)

  // Nothing can be edited meanwhile, and nothing has changed afterwards.
  await studio.press('ControlOrMeta+a', 'Delete', 'Escape')
  await expect(page.getByRole('button', { name: 'Build', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await studio.project()).toEqual(project)
  await expect.poll(async () => (await view()).equals(built)).toBe(true)

  // Switching it on and off faster than it can start leaves nothing behind. Its key works from the steps too.
  await studio.press('s', 's', 's', 's', 's')
  await expect(simulation).toHaveAttribute('aria-pressed', 'true')
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#steps button')).toHaveCount(11)
  await expect(simulation).toHaveAttribute('aria-pressed', 'false')
  await studio.press('s')
  await expect(simulation).toHaveAttribute('aria-pressed', 'true')
  await studio.press('s') // and leaves it again
  await expect(page.getByRole('button', { name: 'Build', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await view()).equals(built)).toBe(true)

  // Turning it on in the middle of a drag drops the part where it was.
  const solid = await studio.between(1, [-6.35, 6.35, 0], [6.35, 6.35, 0])
  await page.mouse.move(solid.x, solid.y)
  await page.mouse.down()
  await page.mouse.move(solid.x + 80, solid.y, { steps: 4 })
  await studio.press('s')
  await page.mouse.move(800, 500, { steps: 4 })
  await page.mouse.up()
  await expect(simulation).toHaveAttribute('aria-pressed', 'true')
  expect(await studio.project()).toEqual(project)
  expect(errors).toEqual([])
})

test('the camera goes along with a robot that drives, but not with one that a hand carries', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles('src/demos/clawbot.json')
  await expect(page.locator('#message')).toContainText('Opened')
  const [BASE, BRAIN] = [1, 134]
  const [built, view] = [await studio.moving(), await aim(studio)]
  await studio.press('s')
  const start = await settled(studio, built)
  /** How far a part has gone over the floor. */
  const gone = async (id: number, from: PlacedPart[]) => {
    const [a, b] = [from, await studio.moving()].map((list) => list.find((p) => p.id === id)!.position)
    return Math.hypot(b[0] - a[0], b[2] - a[2])
  }

  // A hand takes the robot by its brain and puts it down further to the right. The camera stays, also once it is let go.
  const brain = await studio.between(BRAIN, [-6.35, -6.2, -34.93], [6.35, -6.2, 34.93])
  await page.mouse.move(brain.x, brain.y)
  await page.mouse.down()
  await page.mouse.move(brain.x + 200, brain.y - 40, { steps: 20 })
  await expect.poll(() => gone(BASE, start)).toBeGreaterThan(100)
  expect(distance(await aim(studio), view)).toBeLessThan(0.002)
  await page.mouse.up()
  const down = await settled(studio, start)
  expect(distance(await aim(studio), view)).toBeLessThan(0.002)

  // Both sides drive the same way. The robot goes on and on, and stays where it was in the view but for a little ahead.
  const before = await studio.spotOf(BASE)
  await studio.press('ArrowRight', 'Enter', 'ArrowRight', 'ArrowRight', 'Enter', 'Enter')
  await expect.poll(() => gone(BASE, down), { timeout: 20_000 }).toBeGreaterThan(600)
  const after = await studio.spotOf(BASE)
  await page.screenshot({ path: info.outputPath('followed.png') })
  const ahead = Math.hypot(after.x - before.x, after.y - before.y)
  expect(ahead).toBeGreaterThan(20)
  expect(ahead).toBeLessThan(110)
  expect(distance(await aim(studio), view)).toBeGreaterThan(0.3)

  // Building goes on where it was.
  await studio.press('Escape')
  expect(await studio.moving()).toEqual(built)
  expect(distance(await aim(studio), view)).toBeLessThan(0.002)
  expect(errors).toEqual([])
})

test('in the simulation, motors move the robot by click and by key, one that is held up says so, and a hand lifts the arm', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles('src/demos/clawbot.json')
  const message = page.locator('#message')
  await expect(message).toContainText('Opened')
  const [BASE, CLAW, CLAW_MOTOR] = [1, 170, 159]
  const [project, built] = [await studio.project(), await studio.moving()]
  await studio.press('s', 's', 's') // on again while the engine still loads for the first time
  const start = await settled(studio, built)
  const soFar = async (id: number, from = start) => strayedBy(id, from, await studio.moving())
  /** The motor of the claw stands on its face, so its middle is above that. */
  async function toMotor() {
    const { x, y } = await studio.between(CLAW_MOTOR, [-9.525, -3.05, 0], [3.175, -3.05, 0])
    await page.mouse.move(x, y - 50)
    return { x, y: y - 50 }
  }

  // Dragging empty space only turns the camera.
  const from = await toMotor()
  await page.mouse.move(450, 200)
  await page.mouse.down()
  await page.mouse.move(510, 200, { steps: 5 })
  await page.mouse.up()
  const motor = await toMotor()
  expect(distance([from.x, from.y, 0], [motor.x, motor.y, 0])).toBeGreaterThan(5)
  expect(strayed(start, await studio.moving())).toBe(0)

  // The claw closes until its sides hold each other up. The next click opens it, and one more stops it.
  await studio.click()
  await expect.poll(() => soFar(CLAW)).toBeGreaterThan(10)
  await expect(message).toContainText('A motor is stuck')
  const closed = await studio.moving()
  await studio.click()
  await expect(message).toBeEmpty()
  await expect.poll(() => soFar(CLAW, closed)).toBeGreaterThan(10)
  await studio.click()
  const open = await settled(studio, closed)
  expect(strayedBy(BASE, start, open)).toBeLessThan(1)

  // Dragging that motor lifts the arm it is on, whose own motor gives way. The base stays, and the arm stays up once it is let go.
  await page.mouse.down()
  await page.mouse.move(motor.x, motor.y - 60, { steps: 10 })
  await expect.poll(() => soFar(CLAW_MOTOR, open)).toBeGreaterThan(15)
  await page.screenshot({ path: info.outputPath('arm-lifted.png') })
  await page.mouse.up()
  const lifted = await settled(studio, open)
  expect(strayedBy(CLAW_MOTOR, open, lifted)).toBeGreaterThan(10)
  expect(strayedBy(BASE, open, lifted)).toBeLessThan(1)
  await expect(message).toBeEmpty()

  // The first motor is for a wheel, which takes the robot along. Nothing has changed afterwards.
  await studio.press('ArrowRight', 'Enter')
  await expect.poll(() => soFar(BASE)).toBeGreaterThan(30)
  await page.screenshot({ path: info.outputPath('driving.png') })
  await studio.press('Escape')
  expect(await studio.moving()).toEqual(built)
  expect(await studio.project()).toEqual(project)
  expect(errors).toEqual([])
})

test('while the arm runs, its cable stays in the Cable Anchors, and See through goes on to the motor that is picked', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles('src/demos/clawbot.json')
  await expect(page.locator('#message')).toContainText('Opened')
  const [project, built] = [await studio.project(), await studio.moving()]
  const ARM = 63
  await page.getByRole('button', { name: 'See through' }).click()
  await studio.press('s')
  const start = await settled(studio, built)
  await studio.press('ArrowRight', 'ArrowRight', 'Enter')
  await expect.poll(async () => strayedBy(ARM, start, await studio.moving())).toBeGreaterThan(20)
  const faded = await studio.faded()
  await studio.press('ArrowRight')
  expect(await studio.faded()).not.toEqual(faded)

  await studio.press('ArrowLeft', 'Enter', 'Enter') // the other way, and then it stops
  const gaps = await studio.anchorGaps(project.cables!.find((c) => c.bends)!)
  expect(gaps).toHaveLength(2)
  expect(Math.max(...gaps)).toBeLessThan(5) // about as much as it is thick
  expect(errors).toEqual([])
})
