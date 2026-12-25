import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import type { Cable, Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

test('cables go around the parts of a whole robot, and look the same in every step', async ({ page }, info) => {
  const drivetrain: Project = JSON.parse(await readFile('e2e/drivetrain.json', 'utf8'))
  const [BRAIN, COLOR, BUMPER] = [101, 102, 103]
  const cable = (id: number, port: number, to: number): Cable => ({ id, ends: [{ part: BRAIN, port }, { part: to, port: 0 }] })
  const project: Project = {
    ...drivetrain,
    parts: [
      ...drivetrain.parts,
      { id: BRAIN, part: '228-2540', position: [69.85, 72, -92], rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2] },
      { id: COLOR, part: '228-3012', position: [69.85, 60, 60], rotation: [0, 0, 0, 1] },
      { id: BUMPER, part: '228-2677', position: [69.85, 100, -92], rotation: [0, 0, 0, 1] },
    ],
    cables: [cable(201, 0, 5), cable(202, 6, 21), cable(203, 3, COLOR), cable(204, 9, BUMPER)],
  }
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#saved')).toContainText('34 parts')
  await page.screenshot({ path: info.outputPath('front.png') })
  await studio.orbit(320, 0)
  await studio.press('f')
  await page.screenshot({ path: info.outputPath('back.png') })

  const shapes = () => page.evaluate(() => [...(window as any).studio.library.keys()].filter((id: string) => id.startsWith('cable ')).sort())
  const built = await shapes()
  expect(built).toHaveLength(4)
  await page.locator('#plan').click()
  const rows = page.locator('#steps button')
  await expect(rows).not.toHaveCount(0)
  await rows.last().click()
  expect(await shapes()).toEqual(built)
  await page.screenshot({ path: info.outputPath('step.png') })
  expect(errors).toEqual([])
})

test('a cable of the Clawbot is dragged through both Cable Anchors on its arm', async ({ page }, info) => {
  test.slow() // a whole robot, drawn again for every move
  const [CLAW_CABLE, LOW, HIGH] = [211, 196, 197]
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  await page.getByRole('button', { name: 'Open file', exact: true }).click()
  await page.getByRole('button', { name: 'Clawbot', exact: true }).click()
  await expect(page.locator('#message')).toContainText('Opened Clawbot')
  await studio.orbit(-460, 0) // the anchors are on the far side of the arm
  await studio.press('f')
  await page.screenshot({ path: info.outputPath('before.png') })
  const hint = page.locator('#hint')

  /** Clicks the cable where it is in view, somewhere from `from` to `to` along it. */
  async function pickCable(from: number, to: number) {
    const box = (await page.locator('#view').boundingBox())!
    for (let along = from; along <= to; along += 0.02) {
      const spot = await page.evaluate(([id, along]) => (window as any).studio.locateCable(id, along), [CLAW_CABLE, along])
      await page.mouse.click(box.x + spot.x, box.y + spot.y)
      if ((await hint.textContent())!.includes('unplug')) break
    }
    await expect(hint).toContainText('Drag the cable or its ends')
  }

  /** Drags the cable, held somewhere from `from` to `to` along it, to a Cable Anchor. */
  async function pullTo(anchor: number, from: number, to: number) {
    await pickCable(from, to)
    const goal = await studio.between(anchor, [-6.35, 0, 0], [6.35, 0, 0])
    await page.mouse.down()
    await page.mouse.move(goal.x, goal.y, { steps: 8 })
    await expect(hint).toContainText('Cable Anchor')
    await page.screenshot({ path: info.outputPath(`to-${anchor}.png`) })
    await page.mouse.up()
  }
  const bends = async () => (await studio.project()).cables!.find((c) => c.id === CLAW_CABLE)!.bends?.map((b) => b.part)
  expect(await bends()).toEqual([HIGH, LOW]) // as the demo comes
  await pickCable(0.2, 0.8)
  await page.getByRole('button', { name: 'Lead the cable automatically', exact: true }).click()
  expect(await bends()).toBeUndefined()
  await pullTo(HIGH, 0.2, 0.8)
  expect(await bends()).toEqual([HIGH])
  await pullTo(LOW, 0.5, 0.9)
  expect(await bends()).toEqual([HIGH, LOW])
  await expect(hint).toContainText(/at least \d+ mm long/) // so it goes through no part
  await page.screenshot({ path: info.outputPath('through.png') })
  expect(errors).toEqual([])
})
