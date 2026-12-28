import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { EMPTY, type PlacedPart, type Project } from '../src/core/project.ts'
import { add, distance, rotate, type Vec3 } from '../src/core/vec.ts'
import { Studio } from './studio.ts'

async function open(page: Page, project: Project) {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  return { studio, errors }
}

/** How far a part has turned, in degrees up to 180. */
function turned(id: number, from: PlacedPart[], to: PlacedPart[]) {
  const [a, b] = [from, to].map((list) => list.find((p) => p.id === id)!.rotation)
  return (2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180) / Math.PI
}

const plain = (id: number, part: string, position: PlacedPart['position']): PlacedPart => ({ id, part: `228-2500-${part}`, position, rotation: [0, 0, 0, 1] })

test('a robot moves by hand and by its motors, and building goes on where it was', async ({ page }, info) => {
  const { studio, errors } = await open(page, JSON.parse(await readFile('src/demos/clawbot.json', 'utf8')))
  const [ARM, SMALL_GEAR, CLAW, CLAW_MOTOR, WHEEL] = [63, 68, 164, 159, 21]
  /** The middle of the view, where no tooltips come. */
  const view = () => page.screenshot({ clip: { x: 400, y: 150, width: 800, height: 550 } })
  const built = await view()
  const project = await studio.project()

  // On and off again before anything is drawn, as a double click does, the picture keeps its shape.
  const motion = page.getByRole('button', { name: 'Motion', exact: true })
  await motion.evaluate((button: HTMLElement) => [button.click(), button.click()])
  await expect(motion).toHaveAttribute('aria-pressed', 'false')
  await expect.poll(async () => (await view()).equals(built)).toBe(true)

  await motion.click()
  await expect(motion).toHaveAttribute('aria-pressed', 'true')
  await expect(page.locator('#hint')).toContainText('Drag a part')
  await expect(page.locator('#parts-panel')).toBeHidden()
  const start = await studio.moving()
  const soFar = async (id: number) => turned(id, start, await studio.moving())

  // Each click on the motor of the claw does something else. It stands on its face, so its middle is above that.
  const face = await studio.between(CLAW_MOTOR, [-9.525, -3.05, 0], [3.175, -3.05, 0])
  await page.mouse.move(face.x, face.y - 50)
  await studio.click()
  await expect.poll(() => soFar(CLAW)).toBeGreaterThan(40)
  await studio.click()
  await expect.poll(() => soFar(CLAW)).toBeLessThan(30)
  await studio.click()
  const stopped = await soFar(CLAW)
  await page.waitForTimeout(200)
  expect(Math.abs((await soFar(CLAW)) - stopped)).toBeLessThan(5) // it may have been read just before it stopped
  const rest = await soFar(CLAW)
  await page.waitForTimeout(200)
  expect(await soFar(CLAW)).toBe(rest)
  expect(await soFar(ARM)).toBeLessThan(0.1)

  // The first motor is for a wheel. The keyboard is enough to run it, and a key that is held down counts once.
  await studio.press('ArrowRight')
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.down('Enter')
  await page.keyboard.up('Enter')
  await expect.poll(() => soFar(WHEEL)).toBeGreaterThan(20)
  await studio.press('Enter', 'Enter')

  // The arm by one of its beams. The small gear at its other end has a third of the teeth, and the claw stays level.
  const beam = await studio.between(ARM, [-6.35, 0, 0], [6.35, 0, 0])
  await page.mouse.move(beam.x, beam.y)
  await page.mouse.down()
  await page.mouse.move(beam.x, beam.y + 100, { steps: 10 })
  await expect.poll(() => soFar(ARM)).toBeGreaterThan(20)
  const now = await studio.moving()
  expect(turned(SMALL_GEAR, start, now) / turned(ARM, start, now)).toBeCloseTo(3, 1)
  expect(turned(CLAW_MOTOR, start, now)).toBeLessThan(0.1)
  await page.screenshot({ path: info.outputPath('arm-down.png') })

  // Nothing can be edited meanwhile, and nothing has changed afterwards, even after leaving in the middle of a drag.
  await studio.press('ControlOrMeta+a', 'Delete', 'Escape')
  await page.mouse.move(beam.x + 60, beam.y, { steps: 5 })
  await page.mouse.up()
  await expect(page.getByRole('button', { name: 'Build', exact: true })).toHaveAttribute('aria-pressed', 'true')
  expect(await studio.project()).toEqual(project)
  await expect.poll(async () => (await view()).equals(built)).toBe(true)
  expect(errors).toEqual([])
})

test('while the arm runs, its cable stays in the Cable Anchors, and See through goes on to the motor that is picked', async ({ page }) => {
  const clawbot: Project = JSON.parse(await readFile('src/demos/clawbot.json', 'utf8'))
  const { studio, errors } = await open(page, clawbot)
  const ARM = 63
  await page.getByRole('button', { name: 'See through' }).click()
  await studio.press('m', 'ArrowRight', 'ArrowRight', 'Enter')
  const start = await studio.moving()
  await expect.poll(async () => turned(ARM, start, await studio.moving())).toBeGreaterThan(90)
  const faded = await studio.faded()
  await studio.press('ArrowRight')
  expect(await studio.faded()).not.toEqual(faded)

  await studio.press('ArrowLeft', 'Enter', 'Enter') // the other way, and then it stops
  const cable = clawbot.cables!.find((c) => c.bends)!
  const now = await studio.moving()
  const points = await studio.shapeOf(now.find((p) => p.id === cable.id)!.part)
  for (const { part, at } of cable.bends!) {
    const anchor = now.find((p) => p.id === part)!
    const middle = add(anchor.position, rotate(anchor.rotation, at))
    const gaps = points.flatMap((_, i) => (i % 3 ? [] : [distance(points.slice(i, i + 3) as Vec3, middle)]))
    expect(Math.min(...gaps)).toBeLessThan(5) // to its outside, so about as much as it is thick
  }
  expect(errors).toEqual([])
})

test('either of two beams on a pin turns when it is dragged, and the other stays', async ({ page }) => {
  const [LYING, UPRIGHT] = [1, 3]
  const parts = [plain(LYING, '004', [0, 50, 0]), plain(2, '060', [-25.4, 50, 3.175]), { ...plain(UPRIGHT, '004', [-25.4, 75.4, 6.35]), rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] as PlacedPart['rotation'] }]
  const { studio, errors } = await open(page, { ...EMPTY, parts })
  await studio.press('m')
  for (const [id, other] of [[UPRIGHT, LYING], [LYING, UPRIGHT]]) {
    const before = await studio.moving()
    const end = await studio.between(id, [12.7, 0, 0], [25.4, 0, 0])
    await page.mouse.move(end.x, end.y)
    await page.mouse.down()
    await page.mouse.move(end.x + 200, end.y + 200, { steps: 10 })
    await expect.poll(async () => turned(id, before, await studio.moving())).toBeGreaterThan(10)
    expect(turned(other, before, await studio.moving())).toBeLessThan(0.1)
    await page.mouse.up()
  }
  expect(errors).toEqual([])
})

test('what is held in place says so, and so do an empty motor and a robot in which nothing can move', async ({ page }) => {
  await page.setViewportSize({ width: 1728, height: 900 }) // wide enough for the hint and the message on one line
  // On both shafts a small gear and a large one, each on the other's. Either pair would turn alone.
  const [LEFT, RIGHT] = [-44.45, -19.05]
  const gears = [plain(4, '213', [LEFT, 53.65, 6.35]), plain(5, '214', [RIGHT, 53.65, 6.35]), plain(6, '214', [LEFT, 53.65, 12.7]), plain(7, '213', [RIGHT, 53.65, 12.7])]
  const frame = [plain(1, '046', [0, 60, 0]), plain(2, '120', [LEFT, 53.65, 3.175]), plain(3, '120', [RIGHT, 53.65, 3.175])]
  const motor: PlacedPart = { id: 8, part: '228-2560', position: [44.45, 100, 0], rotation: [0, 0, 0, 1] }
  const { studio, errors } = await open(page, { ...EMPTY, parts: [...frame, ...gears, motor] })
  const message = page.locator('#message')
  const height = async () => (await page.locator('#view').boundingBox())!.height
  await studio.press('m')
  await expect(message).toBeEmpty()
  const before = await height()
  const gear = await studio.between(6, [-12.7, 0, 0], [-6.35, 6.35, 0])
  await page.mouse.move(gear.x, gear.y)
  await page.mouse.down()
  await page.mouse.move(gear.x, gear.y + 100, { steps: 10 })
  await expect(message).toContainText("That can't move") // but the camera turns, as with any part that stays put
  expect(await height()).toBe(before)
  await page.mouse.up()
  await expect(message).toBeEmpty()

  const middle = await studio.between(8, [-9.525, -3.05, 0], [3.175, -3.05, 0])
  await page.mouse.move(middle.x, middle.y)
  await studio.click()
  await expect(message).toHaveText('This motor has nothing it can turn.')

  await studio.press('Escape')
  await page.locator('#file').setInputFiles({ name: 'plate.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ ...EMPTY, parts: frame.slice(0, 1) })) })
  await expect(message).toContainText('Opened')
  await studio.press('m')
  await expect(message).toContainText('Nothing can move here yet')
  expect(errors).toEqual([])
})
