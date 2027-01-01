import { expect, test, type Page } from '@playwright/test'
import { Studio } from './studio.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

test('guide lines can be switched on and off in every style', async ({ page }, info) => {
  test.slow()
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles('e2e/drivetrain.json')
  await expect(page.locator('#message')).toContainText('Opened')
  const guides = button(page, 'Guide lines')
  await expect(guides).toBeHidden()
  await button(page, 'Steps').click()
  await page.locator('#steps button').nth(9).click()
  await page.getByLabel('Split apart').fill('120')
  const look = async (name: string) => {
    await page.mouse.move(5, 5)
    return page.locator('#view').screenshot({ path: info.outputPath(`${name}.png`) })
  }
  for (const style of ['standard', 'realistic', 'instructions', 'vex', 'blueprint']) {
    await page.getByLabel('Style').selectOption(style)
    await expect(guides).toHaveAttribute('aria-pressed', 'true')
    const on = await look(`${style}-on`)
    await guides.click()
    expect((await look(`${style}-off`)).equals(on), style).toBe(false)
    await guides.click()
    expect((await look(`${style}-on`)).equals(on), style).toBe(true)
  }

  // The manual is drawn again without them, and the choice is kept after a reload.
  await page.getByLabel('Style').selectOption('vex')
  await button(page, 'Manual').click()
  const done = () => expect(button(page, 'Print or save as PDF')).toBeEnabled({ timeout: 20_000 })
  const apart = page.locator('.page .shot img').nth(1)
  const bytes = () => apart.evaluate(async (img: HTMLImageElement) => [...new Uint8Array(await (await fetch(img.src)).arrayBuffer())].join())
  await done()
  const before = await bytes()
  await guides.click()
  await done()
  expect(await bytes()).not.toBe(before)
  await page.reload()
  await studio.ready()
  await button(page, 'Steps').click()
  await expect(guides).toHaveAttribute('aria-pressed', 'false')
})
