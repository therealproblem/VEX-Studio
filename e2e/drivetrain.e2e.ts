import { expect, test } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { Studio } from './studio.ts'

test('builds a drivetrain by hand', async ({ page }, info) => {
  test.slow() // it places a whole robot, part by part
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()

  // Left rail, standing on its edge in the middle of the floor.
  await studio.take('2x12 Beam')
  const view = (await page.locator('#view').boundingBox())!
  await page.mouse.click(view.x + view.width / 2, view.y + view.height / 2)
  await studio.press('Escape')
  const rail = await studio.lastId()

  // Corner connector for the beam across, then the motor behind the rail, on two pins pushed in from the back. T turns a snapped part round.
  const corner = await studio.attach('2x Wide, 2x2 Corner Connector', rail, [-6.35, 6.35, 0], ['t'])
  expect(await studio.jointsOf(corner)).toEqual([`pin > ${rail}`, `pin > ${rail}`])
  const pins = [
    await studio.attach('1x1 Connector Pin', rail, [-44.45, 6.35, 0], ['t']),
    await studio.attach('1x1 Connector Pin', rail, [-31.75, 6.35, 0], ['t']),
  ]
  const motor = await studio.attach('Smart Motor', pins[0], [0, 0, 3.174], ['Tab', 'Tab', 'Tab'])
  expect(await studio.jointsOf(motor)).toEqual([`hole > ${pins[0]}`, `hole > ${pins[1]}`])

  // One wheel driven by the motor and one that turns freely.
  for (const x of [-50.8, 50.8]) {
    const shaft = await studio.attach('4x Pitch Motor Shaft', rail, [x, 0, 0], ['t', 'Shift+Tab', 'Shift+Tab'])
    expect(await studio.jointsOf(shaft)).toEqual(x < 0 ? [`shaft > ${rail}`, `shaft > ${motor}`] : [`shaft > ${rail}`])
    const hub = await studio.attach('Small Wheel Hub (44 mm)', shaft, [0, 0, -19.05])
    expect(await studio.jointsOf(hub)).toEqual([`socket > ${shaft}`])
    const tire = await studio.attach('Tire (200 mm Travel)', hub, [0, 0, 6.41])
    expect(await studio.jointsOf(tire)).toEqual([`tire > ${hub}`])
    const collar = await studio.attach('Rubber Shaft Collar', shaft, [0, 0, -12.7])
    expect(await studio.jointsOf(collar)).toEqual([`socket > ${shaft}`])
  }

  // Look from above to reach the corner connector behind the rail.
  await studio.orbit(0, 160)
  const low = [
    await studio.attach('1x1 Connector Pin', corner, [12.7, -3.175, -19.05]),
    await studio.attach('1x1 Connector Pin', corner, [0, -3.175, -19.05]),
  ]
  // The right side is the left side copied, so remember it before building across.
  await studio.press('ControlOrMeta+a', 'ControlOrMeta+c')

  const cross = await studio.attach('2x12 Beam', low[1], await studio.freeEnd(low[1]), ['r', 'Tab'])
  expect(await studio.jointsOf(cross)).toEqual([`hole > ${low[0]}`, `hole > ${low[1]}`].sort())

  // The copy hangs by its last pin, turned half way round and pushed up from underneath.
  await studio.press('ControlOrMeta+v')
  await studio.hover(cross, [69.85, -6.35, 0])
  await studio.press('t', 'r', 'r')
  await studio.click()
  await studio.expectJoined(await studio.lastId(), cross, [69.85, -6.35, 0])
  expect(await studio.jointsOf(cross)).toHaveLength(4)

  // Lift it so the wheels stand on the floor.
  await studio.press('ControlOrMeta+a', 'e', 'e', 'e', 'f', 'Escape')
  await page.screenshot({ path: info.outputPath('drivetrain.png') })

  await writeFile(info.outputPath('drivetrain.json'), JSON.stringify(await studio.project()))

  const { parts } = await studio.project()
  expect(parts).toHaveLength(31)
  expect(await studio.pieces()).toBe(1)
  // Wheels level with each other, straight across from each other, and touching the floor.
  const wheels = parts.filter((p) => p.part === '228-2500-209').map((p) => p.position.map((v) => Math.round(v * 100) / 100))
  const [xs, ys, zs] = [0, 1, 2].map((i) => [...new Set(wheels.map((w) => w[i]))])
  expect([wheels.length, xs.length, ys.length, zs.length]).toEqual([4, 2, 1, 2])
  expect(Math.abs(ys[0] - 63.66 / 2)).toBeLessThan(0.5)

  // It can really be put together: nothing overlaps or is trapped.
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await expect(page.locator('#steps button')).toHaveCount(11)
  await expect(page.locator('#problems')).toBeEmpty()
  expect(errors).toEqual([])
})
