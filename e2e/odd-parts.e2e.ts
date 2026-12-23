import { expect, test } from '@playwright/test'
import { Studio } from './studio.ts'

test('sheets, twist lock collars, balls and rack gears snap into place with the mouse', async ({ page }, info) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const studio = new Studio(page)
  await studio.open()
  const box = (await page.locator('#view').boundingBox())!
  /** Puts a part down on its own, in the middle. */
  const put = async (name: string, ...keys: string[]) => {
    await studio.take(name)
    await studio.press(...keys)
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
    await studio.press('Escape', 'f')
    return studio.lastId()
  }
  const beam = await put('1x4 Beam')
  const pin = await studio.attach('1x1 Connector Pin', beam, [-19.05, 0, 0])
  const sheet = await studio.attach('6x6 Plastic Sheet', pin, await studio.freeEnd(pin))
  await studio.press('f')
  await studio.attach('0x1 Sheet Pin', sheet, [31.75, 3.302, 31.75]) // from the side that faces the camera
  await page.screenshot({ path: info.outputPath('sheet.png') })

  await page.getByRole('button', { name: 'New', exact: true }).click()
  await studio.attach('Outer Twist Lock Collar', await put('Inner Twist Lock Collar', 't', 't'), [0, 2.55, 0]) // with its free end up
  await page.screenshot({ path: info.outputPath('twist-lock.png') })
  expect(await studio.pieces()).toBe(1)

  await page.getByRole('button', { name: 'New', exact: true }).click()
  const ball = await put('Ball Pin Bushing')
  await studio.take('1x3 Ball Socket Linkage')
  await studio.hover(ball, [0, 0, 0])
  await studio.click()
  await studio.press('Escape')
  await page.screenshot({ path: info.outputPath('ball.png') })
  expect(await studio.jointsOf(await studio.lastId())).toEqual([`tire > ${ball}`])

  await page.getByRole('button', { name: 'New', exact: true }).click()
  await studio.attach('1x6 Continuous Linear Motion Rack Gear', await put('2x12 Beam'), [-31.75, 6.35, 0])
  await page.screenshot({ path: info.outputPath('rack.png') })
  expect(await studio.joints()).toHaveLength(2) // both of its pins are in
  expect(errors).toEqual([])
})
