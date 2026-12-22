import { expect, test, type Page } from '@playwright/test'
import { Studio } from './studio.ts'

let studio: Studio
test.beforeEach(async ({ page }) => {
  studio = new Studio(page)
  await studio.open()
})

/** Drags from one spot to another, both given as fractions of the 3D view. */
async function drag(page: Page, from: [number, number], to: [number, number], letGo = true) {
  const box = (await page.locator('#view').boundingBox())!
  const at = ([across, down]: [number, number]) => [box.x + box.width * across, box.y + box.height * down] as const
  await page.mouse.move(...at(from))
  await page.mouse.down()
  await page.mouse.move(...at(to), { steps: 8 })
  if (letGo) await page.mouse.up()
}
/** A spot well above a placed part's first snap point. */
const above = (page: Page, id: number) =>
  page.evaluate((id) => {
    const box = document.getElementById('view')!.getBoundingClientRect()
    const { x, y } = (window as any).studio.locate(id, 0)
    return [box.x + x, box.y + y - 200] as [number, number]
  }, id)
const count = async () => (await studio.project()).parts.length

for (const name of ['Chain Link', 'Tank Tread, Attachment Link', '0.5x Pitch Standoff Extender'])
  test(`dragging lays a joined row: ${name}`, async ({ page }, info) => {
    await studio.take(name)
    await drag(page, [0.35, 0.6], [0.6, 0.45], false)
    expect(await count()).toBe(0) // only shown until the button is let go
    await page.screenshot({ path: info.outputPath('dragging.png') })
    await page.mouse.up()
    const long = await count()
    expect(long).toBeGreaterThan(4)
    expect(await studio.joints()).toHaveLength(long - 1)
    expect(await studio.pieces()).toBe(1)

    await studio.press('ControlOrMeta+z')
    expect(await count()).toBe(0)
  })

test('a row can go any way, and one drawn from a free end carries on from it', async ({ page }, info) => {
  for (const to of [[0.3, 0.35], [0.7, 0.35], [0.7, 0.75], [0.3, 0.75]] as [number, number][]) {
    await studio.take('Chain Link')
    await drag(page, [0.5, 0.55], to)
    expect(await count(), `towards ${to}`).toBeGreaterThan(4)
    expect(await studio.pieces()).toBe(1)
    await studio.press('Escape', 'ControlOrMeta+z')
  }

  await studio.take('Chain Link')
  await drag(page, [0.5, 0.55], [0.35, 0.65])
  const [before, end] = [await count(), await studio.lastId()]
  // The next link is already in hand. Its row turns up off the floor at the hinge.
  const used = (await studio.joints()).some((j) => j.male[0] === end)
  await studio.hover(end, used ? [0, 0, -6.35] : [0, 0, 0])
  await page.screenshot({ path: info.outputPath('snapped.png') })
  await page.mouse.down()
  await page.mouse.move(...(await above(page, end)), { steps: 8 })
  await page.screenshot({ path: info.outputPath('turned.png') })
  await page.mouse.up()
  const { parts } = await studio.project()
  expect(parts.length).toBeGreaterThan(before + 4)
  expect(await studio.pieces()).toBe(1)
  expect(await studio.joints()).toHaveLength(parts.length - 1)
  expect(parts.at(-1)!.position[1]).toBeGreaterThan(30)
})

test('a click still places one link, and Escape during a drag places none', async ({ page }) => {
  await studio.take('Chain Link')
  await drag(page, [0.4, 0.6], [0.6, 0.5], false)
  await studio.press('Escape')
  await page.mouse.up()
  expect(await count()).toBe(0)

  await studio.take('Chain Link')
  await page.locator('#view').click()
  expect(await count()).toBe(1)
})

test('dragging with any other part in hand still turns the camera', async ({ page }) => {
  await studio.take('1x4 Beam')
  await drag(page, [0.4, 0.6], [0.6, 0.5])
  expect(await count()).toBe(0)
})
