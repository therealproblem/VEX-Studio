import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { Studio } from './studio.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const background = (page: Page, selector: string) => page.locator(selector).first().evaluate((e) => getComputedStyle(e).backgroundColor)
const WHITE = 'rgb(255, 255, 255)'

/** The manual as it is exported: every picture's bytes, and the colours of the pages. */
async function exported(page: Page, style: string) {
  await button(page, 'Steps').click()
  await page.getByLabel('Style').selectOption(style)
  await button(page, 'Manual').click()
  await expect(button(page, 'Print or save as PDF')).toBeEnabled({ timeout: 20_000 })
  return page.evaluate(async () => {
    const pictures = [...document.querySelectorAll<HTMLImageElement>('.shot img')].map(async ({ src }) => {
      const hash = await crypto.subtle.digest('SHA-256', await (await fetch(src)).arrayBuffer())
      return new Uint8Array(hash).join()
    })
    const colors = [...document.querySelectorAll('.page, .page *')].map((e) => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor].join())
    return { pictures: await Promise.all(pictures), colors }
  })
}

test('the dark theme changes the app but not the manual', async ({ page }, info) => {
  test.slow()
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: await readFile('e2e/drivetrain.json') })
  await expect(page.locator('#message')).toContainText('Opened')
  const styles = ['standard', 'realistic', 'instructions', 'vex']
  const light = []
  for (const style of styles) light.push(await exported(page, style))
  expect(light[0].pictures).toHaveLength(19) // one for the first step, two for each of the nine others
  await button(page, 'Steps').click()
  await page.getByLabel('Style').selectOption('standard')
  await button(page, 'Build').click()
  const lightView = await page.locator('#view').screenshot()

  await button(page, 'Dark theme').click()
  expect(await background(page, 'body')).not.toBe(WHITE)
  await page.mouse.move(5, 5)
  expect((await page.locator('#view').screenshot()).equals(lightView)).toBe(false)
  await page.screenshot({ path: info.outputPath('build.png') })

  // It is kept after a reload, which also draws the manual anew.
  await page.reload()
  await studio.ready()
  await expect(button(page, 'Dark theme')).toHaveAttribute('aria-pressed', 'true')
  for (const [i, style] of styles.entries()) {
    expect(await exported(page, style), style).toEqual(light[i])
    await page.screenshot({ path: info.outputPath(`manual-${style}.png`) })
    await button(page, 'Steps').click()
    await page.locator('#steps button').nth(5).click()
    await page.screenshot({ path: info.outputPath(`steps-${style}.png`) })
  }
  await button(page, 'Manual').click()
  await page.emulateMedia({ media: 'print' })
  expect(await background(page, 'body')).toBe(WHITE)
})

test('the style is kept in a new tab', async ({ page, context }) => {
  await new Studio(page).open()
  await page.getByLabel('Style').selectOption('blueprint')
  const tab = await context.newPage()
  await new Studio(tab).open()
  await expect(tab.getByLabel('Style')).toHaveValue('blueprint')
  const picture = await tab.locator('#view').screenshot()
  await tab.getByLabel('Style').selectOption('standard')
  expect((await tab.locator('#view').screenshot()).equals(picture)).toBe(false)
})

test('the 3D view stays light in the steps', async ({ page }, info) => {
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: await readFile('e2e/drivetrain.json') })
  await expect(page.locator('#message')).toContainText('Opened')
  const step = async () => {
    await page.locator('#steps button').nth(5).click()
    return page.locator('#view').screenshot()
  }
  await button(page, 'Steps').click()
  const light = await step()

  await button(page, 'Dark theme').click()
  expect(await background(page, 'body')).not.toBe(WHITE)
  expect((await step()).equals(light)).toBe(true)
  await page.screenshot({ path: info.outputPath('steps.png') })

  await button(page, 'Build').click()
  await button(page, 'Steps').click()
  expect((await step()).equals(light)).toBe(true)
})

test.describe('on a dark device', () => {
  test.use({ colorScheme: 'dark' })
  test('the app starts dark, and can be made light', async ({ page }) => {
    const studio = new Studio(page)
    await studio.open()
    expect(await background(page, 'body')).not.toBe(WHITE)
    await button(page, 'Dark theme').click()
    await page.reload()
    await studio.ready()
    expect(await background(page, 'body')).toBe(WHITE)
  })
})
