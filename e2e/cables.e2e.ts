import { expect, test, type Page } from '@playwright/test'
import { EMPTY, type PlacedPart, type Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const [BRAIN, MOTOR, COLOR, BUMPER] = [1, 2, 3, 4]
const place = (id: number, part: string, position: PlacedPart['position']): PlacedPart => ({ id, part, position, rotation: [0, 0, 0, 1] })
const robot: Project = {
  ...EMPTY,
  parts: [
    place(BRAIN, '228-2540', [0, 21.15, 0]),
    place(MOTOR, '228-2560', [127, 50.35, 63.5]),
    place(COLOR, '228-3012', [-101.6, 10.45, 63.5]),
    place(BUMPER, '228-2677', [38.1, 3.05, 127]),
  ],
}

async function open(page: Page, project = robot) {
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  return studio
}

async function takeCable(page: Page) {
  await page.getByLabel('Search parts').fill('Smart Cable')
  await button(page, 'Smart Cable').click()
  await expect(page.locator('#hint')).toContainText('Click a port')
}

async function clickPort(page: Page, part: number, port: number) {
  const spot = await page.evaluate(([part, port]) => (window as any).studio.locatePort(part, port), [part, port])
  const box = (await page.locator('#view').boundingBox())!
  await page.mouse.move(box.x + spot.x, box.y + spot.y, { steps: 3 })
  await page.mouse.down()
  await page.mouse.up()
}

const ends = async (studio: Studio) => (await studio.project()).cables?.map((c) => c.ends.map((e) => [e.part, e.port]))

test('cables are plugged in with the mouse, follow their parts and can be unplugged', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = await open(page)
  await takeCable(page)
  await clickPort(page, BRAIN, 5)
  await expect(page.locator('#hint')).toContainText('other end')
  await page.screenshot({ path: info.outputPath('ports.png') })
  await clickPort(page, MOTOR, 0)
  await clickPort(page, COLOR, 0)
  await clickPort(page, BRAIN, 0)
  expect(await ends(studio)).toEqual([[[BRAIN, 5], [MOTOR, 0]], [[COLOR, 0], [BRAIN, 0]]])

  // The keyboard reaches every port.
  await studio.press('Tab', 'Enter', 'Shift+Tab', 'Enter')
  expect((await ends(studio))![2]).toEqual([[BRAIN, 1], [BUMPER, 0]])
  await studio.press('Escape', 'f')
  await page.screenshot({ path: info.outputPath('plugged.png') })

  // The cable follows a part that moves, and undo puts both back.
  const shapes = () => page.evaluate(() => [...(window as any).studio.library.keys()].filter((id: string) => id.startsWith('cable ')))
  const before = await shapes()
  const box = (await page.locator('#view').boundingBox())!
  const motor = await page.evaluate((id) => (window as any).studio.locate(id, 0), MOTOR)
  await page.mouse.click(box.x + motor.x, box.y + motor.y)
  await studio.press('e')
  const after = await shapes()
  expect(after).toHaveLength(3)
  expect(after.filter((id) => !before.includes(id))).toHaveLength(1)
  await studio.press('ControlOrMeta+z')
  expect(await shapes()).toEqual(expect.arrayContaining(before))

  // They are still there after a reload.
  const saved = await studio.project()
  await expect(page.locator('#saved')).toContainText('Saved in')
  await page.reload()
  await studio.ready()
  await expect.poll(() => studio.project()).toEqual(saved)
  expect(await shapes()).toHaveLength(3)

  // Deleting a part takes its cable along.
  await studio.press('ControlOrMeta+a', 'Escape')
  const again = await page.evaluate((id) => (window as any).studio.locate(id, 0), MOTOR)
  await page.mouse.click(box.x + again.x, box.y + again.y)
  await studio.press('Delete')
  expect((await studio.project()).parts.map((p) => p.id)).not.toContain(MOTOR)
  expect(await ends(studio)).toHaveLength(2)
  expect(errors).toEqual([])
})

/** Clicks around between two ports until a cable is under the pointer. */
async function pickCable(page: Page, [part, port]: [number, number], [otherPart, otherPort]: [number, number]) {
  const box = (await page.locator('#view').boundingBox())!
  const [a, b] = await page.evaluate((ports) => ports.map(([p, q]) => (window as any).studio.locatePort(p, q)), [[part, port], [otherPart, otherPort]])
  for (const t of [0.5, 0.4, 0.6, 0.3, 0.7])
    for (let off = -40; off <= 60; off += 5) {
      const spot = { x: box.x + a.x + (b.x - a.x) * t, y: box.y + a.y + (b.y - a.y) * t + off }
      await page.mouse.click(spot.x, spot.y)
      if ((await page.locator('#hint').textContent())!.includes('unplug')) return spot
    }
  throw new Error('No cable found')
}

test('a cable can be picked, led another way by dragging it, and unplugged', async ({ page }) => {
  const cables: Project['cables'] = [{ id: 9, ends: [{ part: BRAIN, port: 5 }, { part: MOTOR, port: 0 }] }]
  const studio = await open(page, { ...robot, cables })
  await pickCable(page, [BRAIN, 5], [MOTOR, 0])
  const box = (await page.locator('#view').boundingBox())!
  const middle = await page.evaluate(() => (window as any).studio.locateCable(9, 0.5))
  const spot = { x: box.x + middle.x, y: box.y + middle.y }
  await expect(page.locator('#hint')).toContainText('Press Delete to unplug this cable')
  await expect(button(page, 'Rotate')).toBeDisabled()
  await studio.press('r', 'e')
  await page.mouse.move(spot.x, spot.y)
  await page.mouse.down()
  await page.mouse.move(spot.x + 60, spot.y, { steps: 4 })
  await expect(page.locator('#hint')).toContainText('Let go where the cable should pass')
  await studio.press('Escape')
  await page.mouse.move(spot.x + 90, spot.y, { steps: 2 })
  await page.mouse.up()
  expect(await studio.project()).toEqual({ ...robot, cables })

  await page.mouse.move(spot.x, spot.y)
  await page.mouse.down()
  await page.mouse.move(spot.x + 30, spot.y - 120, { steps: 6 })
  await page.mouse.up()
  const pulled = await studio.project()
  expect(pulled.parts).toEqual(robot.parts)
  expect(pulled.cables).toEqual([{ ...cables[0], bends: [{ part: expect.any(Number), at: expect.any(Array) }] }])
  await button(page, 'Lead the cable automatically').click()
  expect(await studio.project()).toEqual({ ...robot, cables })
  await expect(button(page, 'Lead the cable automatically')).toBeHidden()
  await button(page, 'Delete').click()
  expect(await studio.project()).toEqual(robot)
  await studio.press('ControlOrMeta+z')
  expect(await studio.project()).toEqual({ ...robot, cables })
})

test('steps and the manual say when to plug a cable in', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const cables: Project['cables'] = [
    { id: 9, ends: [{ part: BRAIN, port: 5 }, { part: MOTOR, port: 0 }] },
    { id: 10, ends: [{ part: COLOR, port: 0 }, { part: BRAIN, port: 0 }], size: 300 },
  ]
  const steps = [{ piece: 0, parts: [BRAIN] }, { piece: 0, parts: [MOTOR] }, { piece: 0, parts: [COLOR, BUMPER] }]
  await open(page, { ...robot, cables, steps })
  await button(page, 'Steps').click()
  const rows = page.locator('#steps button')
  await expect(rows.nth(1)).toHaveText('Step 11 × Robot Brain')
  await expect(rows.nth(2)).toHaveText('Step 21 × Smart Motor, 1 × 200 mm Smart Cable')
  await expect(rows.nth(3)).toHaveText('Step 31 × Color Sensor, 1 × Bumper Switch, 1 × 300 mm Smart Cable')
  await rows.nth(3).click()
  await page.screenshot({ path: info.outputPath('step.png') })
  await page.getByLabel('Split apart').fill('1000')
  await page.screenshot({ path: info.outputPath('apart.png') })

  await button(page, 'Manual').click()
  await expect(page.locator('#manual-note')).toContainText('4 pages.', { timeout: 30_000 })
  await expect(page.locator('.page').nth(1).locator('.needed')).toContainText('1 ×200 mm Smart Cable')
  await expect(page.locator('.page.all')).toContainText('All parts (6)')
  await expect(page.locator('.page.all')).toContainText('1 ×200 mm Smart Cable')
  await expect(page.locator('.page.all')).toContainText('1 ×300 mm Smart Cable')
  await page.locator('.page.all').screenshot({ path: info.outputPath('list.png') })
  await page.locator('.page').nth(2).screenshot({ path: info.outputPath('page.png') })
  expect(errors).toEqual([])
})

test('a cable gets the length that reaches, and another one can be picked', async ({ page }, info) => {
  const cables: Project['cables'] = [{ id: 9, ends: [{ part: BRAIN, port: 5 }, { part: MOTOR, port: 0 }] }]
  const studio = await open(page, { ...robot, cables })
  const length = page.getByLabel('Cable length')
  await expect(length).toBeHidden()
  const before = await page.locator('#view').boundingBox()
  await pickCable(page, [BRAIN, 5], [MOTOR, 0])
  await expect(length.locator('option')).toHaveText(['Automatic: 200 mm', '200 mm', '300 mm', '400 mm', '600 mm'])
  await expect(page.locator('#hint')).toContainText(/This cable must be at least \d+ mm long/)
  expect(await page.locator('#view').boundingBox()).toEqual(before)
  await page.screenshot({ path: info.outputPath('length.png') })
  await length.selectOption('400 mm')
  expect((await studio.project()).cables).toEqual([{ ...cables[0], size: 400 }])
  await button(page, 'Steps').click()
  await expect(page.locator('#steps')).toContainText('1 × 400 mm Smart Cable')
  await button(page, 'Build').click()
  await studio.press('ControlOrMeta+z')
  expect((await studio.project()).cables).toEqual(cables)
})

test('a cable that no length fits is pointed out', async ({ page }) => {
  const cables: Project['cables'] = [{ id: 9, ends: [{ part: BRAIN, port: 5 }, { part: MOTOR, port: 0 }] }]
  const parts = robot.parts.map((p) => (p.id === MOTOR ? { ...p, position: [900, 50.35, 63.5] as PlacedPart['position'] } : p))
  await open(page, { ...robot, parts, cables })
  await button(page, 'Steps').click()
  await expect(page.locator('#problems')).toContainText(/The cable to Smart Motor must be about \d+ mm long, but the longest is 600 mm/)
  await button(page, 'Manual').click()
  await expect(page.locator('#manual-note')).toContainText('the longest is 600 mm', { timeout: 30_000 })
})

test('a manual page that joins a piece and plugs in a cable has its picture', async ({ page }) => {
  const cables: Project['cables'] = [{ id: 9, ends: [{ part: BRAIN, port: 5 }, { part: MOTOR, port: 0 }] }]
  const steps = [{ piece: 0, parts: [BRAIN, COLOR, BUMPER] }, { piece: 1, parts: [MOTOR] }, { piece: 0, parts: [], joins: 1 }]
  await open(page, { ...robot, cables, steps })
  await button(page, 'Manual').click()
  await expect(page.locator('#manual-note')).toContainText('4 pages.', { timeout: 30_000 })
  const joining = page.locator('.page').nth(2)
  await expect(joining).toContainText('Join piece 1 on.1 ×200 mm Smart Cable')
  expect((await joining.locator('.shot img').boundingBox())!.height).toBeGreaterThan(300)
})

test('the end of a cable is dragged to another port', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const bends = [{ part: BRAIN, at: [60, 70, 60] as [number, number, number] }]
  const cables: Project['cables'] = [
    { id: 9, ends: [{ part: BRAIN, port: 5 }, { part: MOTOR, port: 0 }], size: 400, bends },
    { id: 10, ends: [{ part: COLOR, port: 0 }, { part: BRAIN, port: 0 }] },
  ]
  const studio = await open(page, { ...robot, cables })
  const box = (await page.locator('#view').boundingBox())!
  const hint = page.locator('#hint')
  const portAt = async (part: number, port: number) => {
    const spot = await page.evaluate(([part, port]) => (window as any).studio.locatePort(part, port), [part, port])
    return { x: box.x + spot.x, y: box.y + spot.y }
  }
  /** Takes hold of a cable by one end and drags it to a port. */
  async function dragEnd(id: number, end: 0 | 1, part: number, port: number) {
    for (const along of [0, 0.02, 0.04, 0.06, 0.08, 0.1]) {
      const spot = await page.evaluate(([id, along]) => (window as any).studio.locateCable(id, along), [id, end ? 1 - along : along])
      await page.mouse.click(box.x + spot.x, box.y + spot.y)
      if ((await hint.textContent())!.includes('Drag the cable or its ends')) break
    }
    await expect(hint).toContainText('Drag the cable or its ends')
    await page.mouse.down()
    const goal = await portAt(part, port)
    await page.mouse.move(goal.x + 50, goal.y - 90, { steps: 4 })
    await page.mouse.move(goal.x, goal.y, { steps: 4 })
    await expect(hint).toContainText('Let go at the port')
  }
  const cable = async (id: number) => (await studio.project()).cables!.find((c) => c.id === id)

  // To another port of the brain. All else about the cable stays.
  await dragEnd(9, 0, BRAIN, 3)
  await page.screenshot({ path: info.outputPath('moving.png') })
  await page.mouse.up()
  expect(await cable(9)).toEqual({ ...cables[0], ends: [{ part: BRAIN, port: 3 }, { part: MOTOR, port: 0 }] })
  // To another part.
  await dragEnd(9, 1, BUMPER, 0)
  await page.mouse.up()
  expect(await cable(9)).toEqual({ ...cables[0], ends: [{ part: BRAIN, port: 3 }, { part: BUMPER, port: 0 }] })
  await studio.press('ControlOrMeta+z', 'ControlOrMeta+z')
  expect(await studio.project()).toEqual({ ...robot, cables })

  // Nothing changes on a port that is taken, back where it was, or after Escape or Delete.
  const before = await studio.project()
  for (const [port, key] of [[0, null], [5, null], [3, 'Escape'], [3, 'Delete']] as const) {
    await dragEnd(9, 0, BRAIN, port)
    if (key) await studio.press(key)
    await page.mouse.up()
    expect(await studio.project()).toEqual(before)
  }
  expect(errors).toEqual([])
})
