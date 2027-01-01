import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import type { PlacedPart, Project } from '../src/core/project.ts'
import { Studio } from './studio.ts'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const rows = (page: Page) => page.locator('#steps button')
const row = (page: Page, step: number) => rows(page).nth(step)
const shown = (page: Page): Promise<PlacedPart[]> => page.evaluate(() => (window as any).studio.steps().shown)
const drivetrain = async (): Promise<Project> => JSON.parse(await readFile('e2e/drivetrain.json', 'utf8'))

async function openSteps(page: Page, project: Project) {
  const studio = new Studio(page)
  await studio.open()
  await page.locator('#file').setInputFiles({ name: 'robot.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(project)) })
  await expect(page.locator('#message')).toContainText('Opened')
  await button(page, 'Steps').click()
  await expect(rows(page)).not.toHaveCount(0)
  return studio
}

test('steps can be renamed, moved, split, merged and put back', async ({ page }, info) => {
  const project = await drivetrain()
  const studio = await openSteps(page, project)
  const steps = async () => (await studio.project()).steps?.map((s) => s.parts.length)
  await expect(button(page, 'Move earlier')).toBeDisabled()

  // Rename, and click straight on to another step without losing the name or the click.
  await row(page, 1).click()
  await page.getByLabel('Step name').fill('Middle beam')
  await row(page, 5).click()
  await expect(row(page, 1)).toContainText('Step 1: Middle beam')
  await expect(row(page, 5)).toHaveAttribute('aria-current', 'true')
  await expect(page.getByLabel('Step name')).toHaveValue('')
  expect(await steps()).toEqual([1, 4, 2, 2, 4, 4, 2, 4, 4, 4])

  // Split two of the four pins off, one by its tick box and one by clicking it in the view.
  await expect(button(page, 'Split off')).toBeDisabled()
  await page.locator('#pick-list input').first().check()
  const pins = (await studio.project()).steps![4].parts
  const box = (await page.locator('#view').boundingBox())!
  const clicked = await page.evaluate(
    ([ids]) => {
      const { locate, library, project } = (window as any).studio
      const spots = ids.flatMap((id: number) => {
        const { part } = project().parts.find((p: any) => p.id === id)
        return library.get(part).connectors.map((_: unknown, i: number) => ({ id, ...locate(id, i) }))
      })
      return spots
    },
    [pins.slice(1)] as const,
  )
  const ticks = page.locator('#pick-list input:checked')
  for (const { x, y } of clicked) {
    if ((await ticks.count()) === 2) break
    await page.mouse.click(box.x + x, box.y + y)
  }
  await expect(ticks).toHaveCount(2)
  await page.screenshot({ path: info.outputPath('picking.png') })
  await button(page, 'Split off').click()
  await expect(rows(page)).toHaveCount(12)
  expect(await steps()).toEqual([1, 4, 2, 2, 2, 2, 4, 2, 4, 4, 4])

  // Merge them again.
  await row(page, 6).click()
  await button(page, 'Merge with the step before').click()
  await expect(rows(page)).toHaveCount(11)
  await expect(row(page, 5)).toHaveAttribute('aria-current', 'true')

  // Tires before hubs can't work, and it says so. Undo puts it right.
  await row(page, 10).click()
  await page.keyboard.press('Alt+ArrowUp')
  await expect(row(page, 9)).toContainText('4 × Tire')
  await expect(row(page, 9)).toHaveAttribute('aria-current', 'true')
  await expect(row(page, 9)).toContainText('Nothing to attach to yet')
  await expect(page.locator('#problems')).toHaveText("Step 9 doesn't work yet.")
  await page.screenshot({ path: info.outputPath('trouble.png') })
  await button(page, 'Undo').click()
  await expect(row(page, 10)).toContainText('4 × Tire')
  await expect(page.locator('#problems')).toBeEmpty()

  // It is all still there after a reload, and the parts never changed.
  await expect(page.locator('#saved')).toContainText('Saved in this browser')
  await page.reload()
  await studio.ready()
  await button(page, 'Steps').click()
  await expect(row(page, 1)).toContainText('Step 1: Middle beam')
  expect((await studio.project()).parts).toEqual(project.parts)

  // Deleting parts while building keeps the other steps.
  await button(page, 'Build').click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('Delete')
  await page.keyboard.press('ControlOrMeta+z')
  await button(page, 'Steps').click()
  await expect(row(page, 1)).toContainText('Middle beam')

  await button(page, 'Work out all steps again').click()
  await expect(row(page, 1)).toHaveText('Step 11 × 2x12 Beam')
  expect(await studio.project()).toEqual(project)
})

test('a step keeps the view it is given', async ({ page }) => {
  const studio = await openSteps(page, await drivetrain())
  const view = page.locator('#view')
  await row(page, 4).click()
  const usual = await view.screenshot()
  await studio.orbit(200, -60)
  await button(page, 'Use this view for the step').click()
  await page.mouse.move(5, 5) // or the button's tooltip is in the picture
  const own = await view.screenshot()
  expect(own.equals(usual)).toBe(false)
  await row(page, 7).click()
  await row(page, 4).click()
  await page.mouse.move(5, 5)
  expect((await view.screenshot()).equals(own)).toBe(true)
  await button(page, 'Pick the view automatically').click()
  await expect(button(page, 'Pick the view automatically')).toBeDisabled()
  await page.mouse.move(5, 5)
  expect((await view.screenshot()).equals(usual)).toBe(true)
  // The style list keeps its own arrow keys.
  await page.getByLabel('Style').focus()
  await page.keyboard.press('ArrowDown')
  await expect(row(page, 4)).toHaveAttribute('aria-current', 'true')
})

test('the manual has a page for each step and a list of all parts', async ({ page }, info) => {
  const errors: string[] = []
  page.on('console', (m) => (m.type() === 'error' || m.text().includes('GL_INVALID')) && errors.push(m.text()))
  page.on('pageerror', (e) => errors.push(e.message))
  const project = await drivetrain()
  for (const p of project.parts) if (p.part === '228-2500-026') p.color = '#d22630'
  const studio = await openSteps(page, project)
  await row(page, 10).click()
  await page.getByLabel('Step name').fill('Tires')
  await page.keyboard.press('Enter')
  const before = await shown(page)
  await button(page, 'Manual').click()
  await expect(button(page, 'Print or save as PDF')).toBeEnabled({ timeout: 20_000 })
  await expect(page.locator('#manual-note')).toHaveText('11 pages.')
  const pages = page.locator('.page')
  await expect(pages).toHaveCount(11)
  await expect(pages.nth(1).locator('h2')).toHaveText('Step 2')
  await expect(pages.nth(1).locator('.needed li')).toHaveText(['4 ×1x1 Connector Pin'])
  // The first step is one beam. The others are shown before and after their parts go on.
  expect(await pages.evaluateAll((all) => all.map((p) => p.querySelectorAll('.shot').length))).toEqual([1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 0])
  await expect(pages.nth(9).locator('h2')).toHaveText('Step 10: Tires')
  await expect(pages.nth(10).locator('h2')).toHaveText('All parts (31)')
  const counts = await pages.nth(10).locator('.needed b').allTextContents()
  expect(counts.reduce((sum, c) => sum + parseInt(c), 0)).toBe(31)
  await expect(pages.nth(10)).not.toContainText('Red')
  await page.screenshot({ path: info.outputPath('manual.png') })

  for (const format of ['A4', 'Letter']) {
    const pdf = await page.pdf({ format, preferCSSPageSize: false, landscape: true, printBackground: false, margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' } })
    await writeFile(info.outputPath(`${format}.pdf`), pdf)
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(11)
  }

  // Back in the steps, the view and the steps are as they were. The pages are kept.
  await button(page, 'Steps').click()
  expect(await shown(page)).toEqual(before)
  const first = await pages.first().locator('.shot img').getAttribute('src')
  await button(page, 'Manual').click()
  await expect(button(page, 'Print or save as PDF')).toBeEnabled()
  expect(await pages.first().locator('.shot img').getAttribute('src')).toBe(first)
  await page.keyboard.press('Escape')
  await expect(button(page, 'Delete')).toBeVisible()
  expect((await studio.project()).parts).toEqual(project.parts)
  expect(errors).toEqual([])
})

test('a piece built on its own is shown alone, then joined on', async ({ page }, info) => {
  const project = await drivetrain()
  const ids = (part: string) => project.parts.filter((p) => p.part === part).map((p) => p.id)
  const [hubs, tires] = [ids('228-2500-208'), ids('228-2500-209')]
  const at = (id: number) => project.parts.find((p) => p.id === id)!.position
  const near = (id: number) => tires.toSorted((a, b) => Math.hypot(...at(a).map((v, i) => v - at(id)[i])) - Math.hypot(...at(b).map((v, i) => v - at(id)[i])))[0]
  const wheel = [hubs[0], near(hubs[0])]
  const rest = project.parts.map((p) => p.id).filter((id) => !wheel.includes(id))
  project.steps = [
    { piece: 0, parts: rest },
    { piece: 1, parts: [wheel[0]] },
    { piece: 1, parts: [wheel[1]], name: 'Wheel' },
    { piece: 0, parts: [], joins: 1 },
  ]
  await openSteps(page, project)
  await expect(row(page, 3)).toContainText('Step 3, piece 1: Wheel')
  await expect(row(page, 4)).toHaveText('Step 4Join piece 1 on')
  await row(page, 3).click()
  expect((await shown(page)).map((p) => p.id)).toEqual(wheel)
  await expect(button(page, 'Move later')).toBeDisabled()
  await row(page, 4).click()
  expect(await shown(page)).toHaveLength(31)
  await expect(button(page, 'Merge with the step before')).toBeDisabled()
  await button(page, 'Manual').click()
  await expect(button(page, 'Print or save as PDF')).toBeEnabled({ timeout: 20_000 })
  await expect(page.locator('.page')).toHaveCount(5)
  await expect(page.locator('.page').nth(3)).toContainText('Join piece 1 on.')
  await page.locator('.page').nth(3).screenshot({ path: info.outputPath('join.png') })
})

test('the VEX manual style lays the manual out like a VEX booklet', async ({ page }, info) => {
  const errors: string[] = []
  page.on('console', (m) => (m.type() === 'error' || m.text().includes('GL_INVALID')) && errors.push(m.text()))
  const project = await drivetrain()
  await openSteps(page, project)
  await row(page, 2).click()
  await page.getByLabel('Step name').fill('Middle beam')
  await page.getByLabel('Step name').press('Enter')
  await button(page, 'Manual').click()
  await page.getByLabel('Style').selectOption({ label: 'VEX manual style' })
  await expect(button(page, 'Print or save as PDF')).toBeEnabled({ timeout: 20_000 })

  const pages = page.locator('.page')
  await expect(page.locator('#manual-note')).toHaveText(`${await pages.count()} pages.`)
  await expect(pages.first()).toHaveText('Build instructionsUnofficial. Not made or approved by VEX Robotics.')
  await expect(pages.nth(1)).toContainText(`All parts (${project.parts.length})`)
  await expect(pages.nth(1)).toContainText('2x12 Beam')
  expect(await page.locator('.gear').allTextContents()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'])
  await expect(page.getByRole('heading', { name: 'Step 2: Middle beam' })).toHaveText('2Middle beam')

  // The first step is one beam. The second adds pins, so it is shown before and after they go in.
  await expect(pages.nth(2).locator('article')).toHaveCount(2)
  await expect(pages.nth(2).locator('.foot')).toHaveText('03')
  const [first, second] = [0, 1].map((i) => pages.nth(2).locator('article').nth(i))
  await expect(first.locator('.strip')).toHaveText('2x12x1Beam')
  await expect(first.locator('.shot')).toHaveCount(1)
  await expect(second.locator('.strip')).toHaveText('1x1x4Connector Pin')
  await expect(second.locator('.shot')).toHaveCount(2)

  // Nothing sticks out of a page, and each prints on a sheet of its own whatever the paper.
  const sticksOut = await pages.evaluateAll((all) => all.filter((e) => e.scrollHeight > e.clientHeight + 1 || e.scrollWidth > e.clientWidth + 1).length)
  expect(sticksOut).toBe(0)
  for (const options of [{ preferCSSPageSize: true }, { format: 'A4', landscape: true }, { format: 'Letter', landscape: true }] as const) {
    const pdf = await page.pdf(options)
    await writeFile(info.outputPath(`booklet-${'format' in options ? options.format : 'own'}.pdf`), pdf)
    expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(await pages.count())
    if (!('format' in options)) expect(pdf.toString('latin1')).toMatch(/\/MediaBox\s*\[0 0 612 414\]/)
  }
  expect(errors).toEqual([])
})

test('leaving the manual while a booklet is being drawn leaves the view alone', async ({ page }) => {
  await openSteps(page, await drivetrain())
  await page.getByLabel('Style').selectOption('vex')
  await row(page, 6).click()
  await page.mouse.move(5, 5)
  const view = page.locator('#view')
  const before = await view.screenshot()
  for (const drawn of [1, 3, 4]) {
    await button(page, 'Manual').click()
    await page.waitForFunction((count) => document.querySelectorAll('.page').length >= count, drawn, { polling: 5 })
    await button(page, 'Steps').click()
    const pages = await page.locator('.page').count()
    await page.mouse.move(5, 5)
    await page.waitForTimeout(700) // long enough for a picture that shouldn't be drawn
    expect((await view.screenshot()).equals(before)).toBe(true)
    await expect(page.locator('.page')).toHaveCount(pages)
  }
})

test('the build can be named, and the name goes on the cover', async ({ page }) => {
  const studio = await openSteps(page, await drivetrain())
  await page.getByLabel('Style').selectOption('vex')
  await button(page, 'Manual').click()
  const cover = page.locator('.cover h2')
  const name = page.getByLabel('Build name')
  await expect(cover).toHaveText('Build instructions')

  // Naming it while the pages are still being drawn, or after, doesn't draw them again.
  const first = await page.locator('.cover img').getAttribute('src')
  await name.fill('Ball lifter')
  await name.press('Enter')
  await expect(cover).toHaveText('Ball lifterBuild instructions')
  await expect(button(page, 'Print or save as PDF')).toBeEnabled({ timeout: 20_000 })
  await name.fill(' Ball lifter 2 ')
  await button(page, 'Steps').click()
  await button(page, 'Manual').click()
  await expect(cover).toHaveText('Ball lifter 2Build instructions')
  expect(await page.locator('.cover img').getAttribute('src')).toBe(first)
  await name.fill('Something else')
  await name.press('Escape')
  await expect(name).toHaveValue('Ball lifter 2')

  // It is saved with the build, and its file is called after it.
  expect((await studio.project()).name).toBe('Ball lifter 2')
  await page.keyboard.press('Escape')
  const [download] = await Promise.all([page.waitForEvent('download'), button(page, 'Save file').click()])
  expect(download.suggestedFilename()).toBe('Ball lifter 2.vexstudio.json')
  await expect(page.locator('#saved')).toContainText('Saved in this browser')
  await page.reload()
  await studio.ready()
  await button(page, 'Manual').click()
  await expect(name).toHaveValue('Ball lifter 2')
  await expect(cover).toHaveText('Ball lifter 2Build instructions')

  // The demos have names. A new project has none.
  await page.keyboard.press('Escape')
  await button(page, 'Open file').click()
  await button(page, 'BaseBot').click()
  await expect(page.locator('#message')).toContainText('Opened BaseBot')
  expect((await studio.project()).name).toBe('BaseBot')
  await button(page, 'New').click()
  expect((await studio.project()).name).toBeUndefined()
})

for (const [style, step] of [['instructions', 1], ['vex', 2]] as const)
  test(`dragging a picture in the manual turns its step (${style})`, async ({ page }, info) => {
    test.slow() // it draws all pages three times
    const errors: string[] = []
    page.on('console', (m) => (m.type() === 'error' || m.text().includes('GL_INVALID')) && errors.push(m.text()))
    page.on('pageerror', (e) => errors.push(e.message))
    const studio = await openSteps(page, await drivetrain())
    await page.getByLabel('Style').selectOption(style)
    await button(page, 'Manual').click()
    const print = button(page, 'Print or save as PDF')
    await expect(print).toBeEnabled({ timeout: 20_000 })
    const pictures = () => page.locator('.page').evaluateAll((all) => all.map((p) => [...p.querySelectorAll<HTMLImageElement>('.shot img')].map((i) => i.src).join()))
    const cameras = async () => (await studio.project()).steps?.map((s) => s.camera)
    const shot = page.locator('.shot').nth(step) // one of the two of step 2
    const drag = async (right: number, down: number) => {
      await shot.scrollIntoViewIfNeeded()
      const box = (await shot.boundingBox())!
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + right, y + down, { steps: 5 })
    }
    const before = await pictures()

    // A click is no drag.
    await drag(1, 0)
    await page.mouse.up()
    await expect(print).toBeEnabled()
    expect(await pictures()).toEqual(before)
    expect(await cameras()).toBe(undefined)

    // The picture follows the pointer. Letting go draws only this page again.
    const src = await shot.locator('img').getAttribute('src')
    const bytes = () => shot.locator('img').evaluate(async (img: HTMLImageElement) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await (await fetch(img.src)).arrayBuffer()))].join())
    const automatic = await bytes()
    await drag(120, 40)
    await expect(shot.locator('img')).not.toHaveAttribute('src', src!)
    expect(await cameras()).toBe(undefined)
    await page.mouse.up()
    await expect(print).toBeEnabled()
    const after = await pictures()
    expect(after.filter((src, i) => src !== before[i])).toHaveLength(1)
    const kept = (await cameras())!
    expect(kept.flatMap((camera, i) => (camera ? [i] : []))).toEqual([1])
    await page.screenshot({ path: info.outputPath('turned.png') })

    // Resetting brings the automatic view back, and only this step has the button.
    const reset = button(page, 'Reset view')
    await expect(reset).toHaveCount(1)
    await page.emulateMedia({ media: 'print' })
    await expect(reset).toBeHidden()
    await page.emulateMedia({ media: null })
    const turned = await bytes()
    await reset.click()
    await expect(reset).toHaveCount(0)
    await expect(print).toBeEnabled()
    expect((await cameras())!.filter(Boolean)).toEqual([])
    expect(await bytes()).toBe(automatic)
    expect(turned).not.toBe(automatic)
    await drag(120, 40)
    await page.mouse.up()
    await expect(reset).toBeEnabled()

    // The step has the view under Steps too, where undo takes it back.
    await button(page, 'Steps').click()
    await row(page, 2).click()
    await expect(button(page, 'Pick the view automatically')).toBeEnabled()
    await button(page, 'Undo').click()
    await button(page, 'Manual').click()
    await expect(print).toBeEnabled({ timeout: 20_000 })
    expect((await cameras())!.filter(Boolean)).toEqual([])

    // Leaving halfway keeps the step as it was, and the next visit draws its pages again.
    await drag(120, 40)
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await button(page, 'Manual').click()
    await expect(print).toBeEnabled({ timeout: 20_000 })
    expect((await cameras())!.filter(Boolean)).toEqual([])
    expect(errors).toEqual([])
  })
