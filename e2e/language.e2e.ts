import { expect, test, type Page } from '@playwright/test'
import { Studio } from './studio.ts'

/** English words left on the page, in texts, tooltips and labels. Names and keys stay as they are. */
const leftovers = (page: Page) =>
  page.evaluate(() => {
    const texts = [document.body.innerText]
    for (const e of document.querySelectorAll('body *'))
      if (e.checkVisibility()) for (const name of ['aria-label', 'data-tip', 'placeholder', 'alt']) texts.push(e.getAttribute(name) ?? '')
    const known = /VEX(IQ|U)?|Studio|Robotics|Shift|Ctrl|Cmd|Alt|Option|Delete|Backspace|Enter|Esc|Tab|PDF|English|VIQC|VRC|LED|MHz|mm|Hexcalator|Skyhook|Zip|Flyer|3D|XL|DP/g
    return texts.flatMap((text) => text.replace(known, '').match(/[A-Za-z]{2,}/g) ?? [])
  })

test('the whole app switches to Chinese and back without losing work', async ({ page }) => {
  const studio = new Studio(page)
  await studio.open()
  await studio.take('1x4 Beam')
  await page.mouse.click(700, 400)
  await page.keyboard.press('Escape')
  await page.getByLabel('Search parts').fill('')

  await page.getByRole('button', { name: '中文' }).click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await expect(page.locator('#saved')).toHaveText('1 个零件。已保存在此浏览器中')
  await expect(page.locator('#hint')).toContainText('已选择： 1x4 结构梁')
  await expect(page.locator('#hint kbd')).toHaveText(['Shift', '方向键', 'E', 'Q', 'R', 'T', 'Y', 'X'])
  await expect(page.getByRole('button', { name: '撤销', exact: true })).toBeEnabled()
  for (const group of await page.locator('#palette details').all()) await group.evaluate((e: HTMLDetailsElement) => (e.open = true))
  expect(await leftovers(page)).toEqual([])

  await page.getByLabel('搜索零件').fill('1x4结构梁')
  await expect(page.locator('#palette li:visible')).toHaveText(['1x4 结构梁'])
  await page.getByLabel('搜索零件').fill('1x4 beam')
  await expect(page.locator('#palette li:visible').first()).toHaveText('1x4 结构梁')

  await page.getByRole('button', { name: '步骤', exact: true }).click()
  await expect(page.locator('#steps li').nth(1)).toHaveText('步骤 11 × 1x4 结构梁')
  expect(await leftovers(page)).toEqual([])
  await page.getByRole('button', { name: '搭建说明', exact: true }).click()
  await expect(page.locator('#manual-note')).toHaveText('共 2 页。')
  expect(await leftovers(page)).toEqual([])

  await page.getByRole('button', { name: '重力', exact: true }).click()
  await expect(page.locator('#hint')).toContainText('重力')
  expect(await leftovers(page)).toEqual([])
  await page.getByRole('button', { name: '运动', exact: true }).click()
  await expect(page.locator('#hint')).toContainText('点击电机')
  await expect(page.locator('#message')).toContainText('还没有可以活动的零件')
  expect(await leftovers(page)).toEqual([])
  await page.getByRole('button', { name: '搭建说明', exact: true }).click()

  // Switching while the manual is open draws it again, once.
  await page.getByRole('button', { name: 'English' }).click()
  await page.getByRole('button', { name: '中文' }).click()
  await page.getByRole('button', { name: 'English' }).click()
  await expect(page.locator('#manual-note')).toHaveText('2 pages.')
  await expect(page.locator('.page h2')).toHaveText(['Step 1', 'All parts (1)'])
  await page.getByRole('button', { name: 'Steps', exact: true }).click()
  await page.getByRole('button', { name: '中文' }).click()
  await expect(page.locator('#steps li').first()).toHaveText('整台机器人1 个零件')

  await page.reload()
  await studio.ready()
  await expect(page.getByRole('button', { name: '搭建', exact: true })).toBeVisible()
  await expect(page.locator('#palette summary').first()).toContainText('梁')
})

for (const [platform, undo, earlier] of [['MacIntel', 'Cmd+Z', 'Option+'], ['Win32', 'Ctrl+Z', 'Alt+']])
  test(`tooltips name the keys of ${platform}`, async ({ page }) => {
    await page.addInitScript((value) => Object.defineProperty(navigator, 'platform', { value }), platform)
    await new Studio(page).open()
    await expect(page.locator('#undo')).toHaveAttribute('data-tip', `Undo (${undo})`)
    await expect(page.locator('#earlier')).toHaveAttribute('data-tip', `Move earlier (${earlier}Up)`)
    await page.getByRole('button', { name: '中文' }).click()
    await expect(page.locator('#undo')).toHaveAttribute('data-tip', `撤销 (${undo})`)
    await expect(page.locator('#earlier')).toHaveAttribute('data-tip', `前移 (${earlier}↑)`)
  })

test.describe('in a Chinese browser', () => {
  test.use({ locale: 'zh-CN' })
  test('the app starts in Chinese', async ({ page }) => {
    await new Studio(page).open()
    await expect(page.getByRole('button', { name: '搭建', exact: true })).toBeVisible()
  })
})
