import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { add, compose, inverse, mean, rotate } from '../src/core/vec.ts'
import { Studio } from './studio.ts'

let studio: Studio
test.beforeEach(async ({ page }) => {
  studio = new Studio(page)
  await studio.open()
})

/** Puts a part on the floor at a spot given as a fraction of the 3D view. */
async function placeAt(name: string, across: number, down: number) {
  const box = (await studio.page.locator('#view').boundingBox())!
  await studio.take(name)
  await studio.page.mouse.click(box.x + box.width * across, box.y + box.height * down)
  await studio.press('Escape')
  return studio.lastId()
}
const message = () => studio.page.locator('#message')
const button = (name: string) => studio.page.getByRole('button', { name, exact: true })
const positions = async () => (await studio.project()).parts.map((p) => p.position)

test('parts are browsed by group, and only load when picked', async ({ page }) => {
  const shown = page.locator('#palette li:visible')
  const loaded = () => page.evaluate(() => [...(window as any).studio.library.keys()])
  await expect(shown).toHaveCount(0)
  await page.locator('summary', { hasText: 'Plates' }).click()
  await expect(button('3x3 Plate')).toBeVisible()
  await expect(button('3x3 Plate').locator('img')).toHaveJSProperty('naturalWidth', 96)
  await expect(button('1x4 Beam')).toBeHidden()
  expect(await loaded()).toEqual([])

  await button('3x3 Plate').click()
  await expect(button('3x3 Plate')).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(loaded).toEqual(['228-2500-031'])
})

for (const style of ['instructions', 'blueprint'])
  test(`parts snap and are picked where they are drawn in the ${style} style`, async ({ page }, info) => {
    const errors: string[] = []
    page.on('console', (m) => (m.type() === 'error' || m.text().includes('GL_INVALID')) && errors.push(m.text()))
    await page.getByLabel('Style').selectOption(style)
    const beam = await placeAt('2x12 Beam', 0.3, 0.7) // off centre, where perspective would shift it most
    const holes = await page.evaluate((id) => {
      const { library, project } = (window as any).studio
      return library.get(project().parts.find((p: any) => p.id === id).part).connectors.filter((c: any) => c.kind === 'hole').map((c: any) => c.at)
    }, beam)
    await studio.take('1x1 Connector Pin')
    await studio.hover(beam, holes[0])
    await page.screenshot({ path: info.outputPath('snapped.png') })
    await studio.click()
    await studio.press('Escape')
    const pin = await studio.lastId()
    await studio.expectJoined(pin, beam, holes[0])

    const { x, y } = await studio.between(beam, holes.at(-2), holes.at(-1)) // solid, unlike the middle
    await page.mouse.click(x, y)
    await expect(button('Delete')).toBeEnabled()
    await studio.press('Delete')
    expect((await studio.project()).parts.map((p) => p.id)).toEqual([pin])
    expect(errors).toEqual([])
  })

test('a part that is still loading can be swapped or put back', async ({ page }) => {
  // Hold the beam's shape back until the test lets it through.
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route('**/228-2500-003.json', async (route) => {
    await held
    await route.continue()
  })
  await page.getByLabel('Search parts').fill('1x4 beam')
  await button('1x4 Beam').click()
  await expect(button('1x4 Beam')).toHaveAttribute('aria-pressed', 'true')
  await studio.take('Smart Motor')
  const arrived = page.waitForResponse('**/228-2500-003.json')
  release()
  await (await arrived).finished()
  await page.locator('#view').click()
  expect((await studio.project()).parts.map((p) => p.part)).toEqual(['228-2560'])

  // A shape that can't be loaded says so, and works on the next try.
  await studio.press('Escape')
  await page.route('**/228-2500-004.json', (route) => route.abort(), { times: 1 })
  await page.getByLabel('Search parts').fill('1x5 beam')
  await button('1x5 Beam').click()
  await expect(message()).toContainText("couldn't be loaded")
  await studio.take('1x5 Beam')
})

test('search looks in every group, and clearing it goes back', async ({ page }) => {
  const shown = page.locator('#palette li:visible')
  await page.locator('summary', { hasText: 'Pins' }).click()
  const pins = await shown.allTextContents()
  await page.getByLabel('Search parts').fill('beam 12')
  await expect(shown).toHaveText(['1x12 Beam', '2x12 Beam', '12x Robot Arm Beam'])
  await page.getByLabel('Search parts').fill('228-2500-060')
  await expect(shown).toHaveText(['1x1 Connector Pin'])
  await page.getByLabel('Search parts').fill('zzz')
  await expect(page.getByText('No parts match.')).toBeVisible()
  await page.getByLabel('Search parts').fill('')
  await expect(shown).toHaveText(pins)
})

test('copy, colour, rotate and delete can all be undone and redone', async () => {
  await placeAt('1x4 Beam', 0.4, 0.5)
  const placed = await studio.project()

  await studio.press('ControlOrMeta+d')
  const box = (await studio.page.locator('#view').boundingBox())!
  await studio.page.mouse.click(box.x + box.width * 0.6, box.y + box.height * 0.6)
  await button('Colour').click()
  await button('Red').click()
  await button('Rotate').click()
  const edited = await studio.project()
  expect(edited.parts).toHaveLength(2)
  expect(edited.parts[0]).toEqual(placed.parts[0])
  expect(edited.parts[1].color).toBe('#d22630')
  expect(edited.parts[1].rotation).not.toEqual(placed.parts[0].rotation)

  await studio.press('Backspace')
  expect((await studio.project()).parts).toHaveLength(1)

  for (let i = 0; i < 4; i++) await studio.press('ControlOrMeta+z')
  expect(await studio.project()).toEqual(placed)
  for (let i = 0; i < 3; i++) await button('Redo').click()
  expect(await studio.project()).toEqual(edited)
})

test('a mirrored piece goes on the other side the same way, and one undo takes it away', async () => {
  const beam = await placeAt('2x12 Beam', 0.5, 0.5)
  const left = await studio.attach('1x2 Left Chassis Corner Connector', beam, [-69.85, 6.35, 0], ['t']) // from behind
  const before = await studio.project()
  const seenFromBeam = async (id: number) => {
    const { parts } = await studio.project()
    const [own, middle] = [id, beam].map((id) => parts.find((p) => p.id === id)!)
    const box = await studio.page.evaluate((part) => (window as any).studio.library.get(part).box, own.part)
    const at = add(add(own.position, rotate(own.rotation, mean(box))), middle.position, -1)
    return { part: own.part, joints: await studio.jointsOf(id), at: at.map((v) => Math.round(v * 10) / 10) }
  }

  await studio.press('x')
  await studio.hover(beam, [69.85, 6.35, 0])
  await studio.click()
  const { joints, at } = await seenFromBeam(left)
  expect(await seenFromBeam(await studio.lastId())).toEqual({ part: '228-2500-1255', joints, at: [-at[0], at[1], at[2]] }) // the right version

  await studio.press('ControlOrMeta+z')
  expect(await studio.project()).toEqual(before)
})

test('parts that have no mirror image are left out and named', async () => {
  await placeAt('1x4 Beam', 0.3, 0.6)
  await placeAt('Robot Brain', 0.6, 0.4)
  await studio.press('ControlOrMeta+a')
  await button('Mirror').click()
  await expect(message()).toHaveText('No mirror image, so left out: Robot Brain.')
  const box = (await studio.page.locator('#view').boundingBox())!
  await studio.page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.8)
  expect((await studio.project()).parts.map((p) => p.part)).toEqual(['228-2500-003', '228-2540', '228-2500-003'])
})

test('colours stay behind their own button, and close again after one is picked', async () => {
  await expect(button('Colour')).toBeDisabled()
  await placeAt('1x4 Beam', 0.5, 0.5)
  await expect(button('Red')).toBeHidden()

  // Esc closes the picker without letting go of the part.
  await button('Colour').click()
  await expect(button('Red')).toBeVisible()
  await studio.press('Escape')
  await expect(button('Red')).toBeHidden()
  await expect(button('Colour')).toBeEnabled()

  await button('Colour').click()
  await button('Red').click()
  await expect(button('Red')).toBeHidden()
  expect((await studio.project()).parts[0].color).toBe('#d22630')
  await button('Colour').click()
  await button('Reset to original').click()
  await expect(button('Reset to original')).toBeHidden()
  expect((await studio.project()).parts[0].color).toBeUndefined()
})

test('R, T and Y each turn a part around a different axis', async () => {
  await placeAt('1x4 Beam', 0.5, 0.5)
  const turned: number[] = []
  for (const key of ['r', 't', 'y']) {
    const before = (await studio.project()).parts[0].rotation
    await studio.press(key)
    const change = compose((await studio.project()).parts[0].rotation, inverse(before))
    turned.push(change.slice(0, 3).findIndex((v) => Math.abs(v) > 0.7))
  }
  expect(turned.toSorted()).toEqual([0, 1, 2])

  // The same key also turns a part that is still being held.
  await placeAt('1x4 Beam', 0.3, 0.5)
  const flat = (await studio.project()).parts[1].rotation
  await studio.take('1x4 Beam')
  const box = (await studio.page.locator('#view').boundingBox())!
  await studio.page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5)
  await studio.press('y')
  await studio.click()
  const held = compose((await studio.project()).parts[2].rotation, inverse(flat))
  expect(Math.abs(held[1])).toBeLessThan(0.01)
  expect(Math.abs(held[3])).toBeCloseTo(Math.SQRT1_2)
})

test('dragging moves a part, and Escape puts it back', async ({ page }) => {
  const id = await placeAt('1x4 Beam', 0.4, 0.5)
  const [before] = await positions()
  // Take hold between two holes, where there is plastic under the pointer.
  const grip = await studio.between(id, [6.35, 0, 0], [19.05, 0, 0])
  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await page.mouse.move(grip.x + 120, grip.y + 40, { steps: 4 })
  await studio.press('Escape')
  await page.mouse.up()
  expect(await positions()).toEqual([before])

  await page.mouse.move(grip.x, grip.y)
  await page.mouse.down()
  await page.mouse.move(grip.x + 120, grip.y + 40, { steps: 4 })
  await page.mouse.up()
  const [after] = await positions()
  expect(after).not.toEqual(before)
  expect(after[1]).toBe(before[1]) // stays on the floor
  for (const i of [0, 2]) expect((after[i] - before[i]) / 6.35).toBeCloseTo(Math.round((after[i] - before[i]) / 6.35))
})

test('joined parts move as one, and Shift-drag pulls one off', async ({ page }) => {
  const loose = await placeAt('1x4 Beam', 0.25, 0.7)
  const beam = await placeAt('1x4 Beam', 0.5, 0.45)
  await studio.orbit(0, 160)
  const pin = await studio.attach('1x1 Connector Pin', beam, [0, 0, 0])
  const top = await studio.attach('1x4 Beam', pin, await studio.freeEnd(pin))
  const joints = await studio.joints()
  expect(joints).toHaveLength(2)

  const at = async () => new Map((await studio.project()).parts.map((p) => [p.id, p.position]))
  const moves = (a: Awaited<ReturnType<typeof at>>, b: typeof a) =>
    Object.fromEntries([...b].map(([id, p]) => [id, p.map((v, i) => Math.round((v - a.get(id)![i]) * 1000) / 1000 + 0)]))
  const drag = async (id: number, x: number, y: number) => {
    const grip = await studio.between(id, [6.35, 0, 0], [19.05, 0, 0])
    await page.mouse.move(grip.x, grip.y)
    await page.mouse.down()
    await page.mouse.move(grip.x + x, grip.y + y, { steps: 5 })
    await page.mouse.up()
  }

  const start = await at()
  await drag(top, 90, -90)
  const dragged = await at()
  const { [loose]: still, [beam]: a, [pin]: b, [top]: c } = moves(start, dragged)
  expect(Math.hypot(...a)).toBeGreaterThan(10)
  expect([b, c, still]).toEqual([a, a, [0, 0, 0]])
  expect(await studio.joints()).toEqual(joints)

  await studio.press('e')
  const up = [0, 6.35, 0]
  expect(moves(dragged, await at())).toEqual({ [loose]: [0, 0, 0], [beam]: up, [pin]: up, [top]: up })
  await studio.press('r', 't')
  expect(await studio.joints()).toEqual(joints)
  await studio.press('ControlOrMeta+z', 'ControlOrMeta+z', 'ControlOrMeta+z')
  expect(await at()).toEqual(dragged)

  await page.keyboard.down('Shift')
  await drag(top, -150, 60)
  await page.keyboard.up('Shift')
  const pulled = moves(dragged, await at())
  expect(Math.hypot(...pulled[top])).toBeGreaterThan(10)
  expect([pulled[loose], pulled[beam], pulled[pin]]).toEqual([[0, 0, 0], [0, 0, 0], [0, 0, 0]])
  expect(await studio.jointsOf(top)).toEqual([])

  // Only the part that was dragged is still selected, so Delete can't take the whole piece.
  await studio.press('ControlOrMeta+z', 'Escape')
  await drag(top, 90, -90)
  await studio.press('Delete')
  expect([...(await at()).keys()]).toEqual([loose, beam, pin])
})

test('a click selects one part, and a double click everything joined to it', async ({ page }) => {
  const loose = await placeAt('1x4 Beam', 0.25, 0.7)
  const beam = await placeAt('1x4 Beam', 0.5, 0.45)
  await studio.orbit(0, 160)
  const pin = await studio.attach('1x1 Connector Pin', beam, [0, 0, 0])
  const top = await studio.attach('1x4 Beam', pin, await studio.freeEnd(pin))
  const name = page.locator('#hint strong')
  const grip = (id: number) => studio.between(id, [6.35, 0, 0], [19.05, 0, 0]) // solid, unlike the middle
  const [onTop, onLoose] = [await grip(top), await grip(loose)]

  await page.mouse.click(onTop.x, onTop.y)
  await expect(name).toHaveText('1x4 Beam')
  await page.mouse.dblclick(onTop.x, onTop.y)
  await expect(name).toHaveText('3 parts')
  await page.keyboard.down('Shift')
  await page.mouse.dblclick(onLoose.x, onLoose.y)
  await page.keyboard.up('Shift')
  await expect(name).toHaveText('4 parts')
  await page.mouse.click(onTop.x, onTop.y)
  await expect(name).toHaveText('1x4 Beam')

  // A click followed quickly by a drag still ends with one part selected.
  await page.mouse.click(onLoose.x, onLoose.y)
  await page.mouse.move(onTop.x, onTop.y)
  await page.mouse.down()
  await page.mouse.up()
  await page.mouse.down({ clickCount: 2 })
  await page.mouse.move(onTop.x + 60, onTop.y - 60, { steps: 4 })
  await page.mouse.up({ clickCount: 2 })
  await expect(name).toHaveText('1x4 Beam')
  await studio.press('ControlOrMeta+z')

  await page.mouse.dblclick(onTop.x, onTop.y)
  await studio.press('Delete')
  expect((await studio.project()).parts.map((p) => p.id)).toEqual([loose])
})

test('Shift-drag on a middle part splits the piece on the side pulled away from', async ({ page }) => {
  await studio.orbit(0, 160)
  const first = await placeAt('1x4 Beam', 0.35, 0.5)
  const pinA = await studio.attach('1x1 Connector Pin', first, [19.05, 0, 0])
  const middle = await studio.attach('1x4 Beam', pinA, await studio.freeEnd(pinA))
  const used = (await studio.joints()).find((j) => j.female[0] === middle)!.female[1]
  // The other end of the middle beam, whichever way round it went on.
  const holes = [-19.05, -6.35, 6.35, 19.05]
  const pinB = await studio.attach('1x1 Connector Pin', middle, [used < 2 ? holes[3] : holes[0], 0, 0])
  const last = await studio.attach('1x4 Beam', pinB, await studio.freeEnd(pinB))
  expect(await studio.pieces()).toBe(1)
  const before = await studio.project()

  const grip = await studio.between(middle, [-6.35, 0, 0], [6.35, 0, 0])
  const [a, b] = [await studio.between(pinA, [0, 0, -3.175], [0, 0, 3.175]), await studio.between(pinB, [0, 0, -3.175], [0, 0, 3.175])]
  const length = Math.hypot(b.x - a.x, b.y - a.y)
  const pull = async (way: 1 | -1) => {
    const [x, y] = [((b.x - a.x) / length) * way * 160, ((b.y - a.y) / length) * way * 160]
    await page.keyboard.down('Shift')
    await page.mouse.move(grip.x, grip.y)
    await page.mouse.down()
    await page.mouse.move(grip.x + x, grip.y + y, { steps: 10 })
    await page.mouse.up()
    await page.keyboard.up('Shift')
    const after = await studio.project()
    expect(await studio.pieces()).toBe(2)
    return after.parts.filter((p, i) => p.position.join() !== before.parts[i].position.join()).map((p) => p.id)
  }
  expect(await pull(1)).toEqual([middle, pinB, last]) // away from the first beam
  await studio.press('ControlOrMeta+z')
  expect(await studio.project()).toEqual(before)
  expect(await pull(-1)).toEqual([first, pinA, middle]) // away from the last beam
})

test('a part on the floor turns to meet a dragged one, but only if it has to', async ({ page }, info) => {
  await studio.orbit(0, 160)
  const beam = await placeAt('1x4 Beam', 0.65, 0.4)
  const pin = await studio.attach('1x1 Connector Pin', beam, [19.05, 0, 0])
  const dragged = await placeAt('1x4 Beam', 0.3, 0.7)
  const rotations = async () => new Map((await studio.project()).parts.map((p) => [p.id, p.rotation]))
  /** Takes the loose beam to the free end of the pin, without letting go. */
  const hold = async () => {
    const grip = await studio.between(dragged, [6.35, 0, 0], [19.05, 0, 0]) // solid, unlike the middle
    await page.mouse.move(grip.x, grip.y)
    await page.mouse.down()
    await studio.hover(pin, await studio.freeEnd(pin))
  }
  const drag = async (shot?: string) => {
    await hold()
    await studio.press('r') // crosswise, so that both beams show
    if (shot) await page.screenshot({ path: info.outputPath(shot) })
    await page.mouse.up()
    expect(await studio.jointsOf(dragged)).toEqual([`hole > ${pin}`])
  }

  // Both beams stand the same way, so nothing has to turn.
  const start = await studio.project()
  await drag()
  expect((await studio.project()).parts.slice(0, 2)).toEqual(start.parts.slice(0, 2))
  await studio.press('ControlOrMeta+z')

  // Lying flat, the dragged beam stays as it is. The other one turns and takes its pin along, all in one step to undo.
  await studio.press('t')
  const flat = await studio.project()
  for (const style of ['standard', 'realistic', 'instructions', 'blueprint']) {
    await page.getByLabel('Style').selectOption(style)
    await drag(`turned-${style}.png`)
    const [before, after] = [new Map(flat.parts.map((p) => [p.id, p.rotation])), await rotations()]
    expect(after.get(dragged)).toEqual(before.get(dragged))
    expect(after.get(beam)).not.toEqual(before.get(beam))
    expect(await studio.joints()).toHaveLength(2)
    await studio.press('ControlOrMeta+z')
    expect(await studio.project()).toEqual(flat)
  }

  // Letting go with Escape puts everything back.
  await hold()
  await studio.press('Escape')
  await page.mouse.up()
  expect(await studio.project()).toEqual(flat)

  // A bigger piece stays put, and the dragged beam turns instead.
  await studio.press('Escape')
  const other = await studio.attach('1x1 Connector Pin', beam, [-19.05, 0, 0])
  const second = await studio.attach('1x4 Beam', other, await studio.freeEnd(other), ['r']) // crosswise, clear of the first pin
  const before = await rotations()
  await drag()
  const after = await rotations()
  for (const id of [beam, pin, other, second]) expect(after.get(id)).toEqual(before.get(id))
  expect(after.get(dragged)).not.toEqual(before.get(dragged))
})

test('a part can be placed and nudged with the keyboard alone', async ({ page }) => {
  await page.locator('#palette summary').first().focus()
  await studio.press('Enter') // open the beams
  await button('1x4 Beam').focus()
  await studio.press('Enter') // take it
  await expect(page.locator('#view')).toBeFocused()
  await studio.press('Enter', 'Escape') // put it down
  const [before] = await positions()
  await studio.press('e', 'Shift+e')
  const [after] = await positions()
  expect(after[1] - before[1]).toBeCloseTo(6.35 + 3.175)
})

test('the model is still there after a reload', async ({ page }) => {
  await placeAt('Smart Motor', 0.5, 0.5)
  await expect(page.locator('#saved')).toHaveText('1 part. Saved in this browser')
  const before = await studio.project()
  await page.reload()
  await studio.ready()
  await expect.poll(() => studio.project()).toEqual(before)

  // Closing the page straight after a change must not lose it either.
  await placeAt('1x4 Beam', 0.3, 0.6)
  await page.reload()
  await studio.ready()
  await expect.poll(async () => (await studio.project()).parts.length).toBe(2)
})

test('a saved file opens again, and a bad file changes nothing', async ({ page }) => {
  await placeAt('1x4 Beam', 0.4, 0.5)
  await placeAt('Smart Motor', 0.6, 0.5)
  const before = await studio.project()
  const [download] = await Promise.all([page.waitForEvent('download'), button('Save file').click()])
  expect(download.suggestedFilename()).toBe('robot.vexstudio.json')
  const saved = await readFile(await download.path())

  await button('New').click()
  expect((await studio.project()).parts).toHaveLength(0)
  const upload = (name: string, buffer: Buffer) => page.locator('#file').setInputFiles({ name, mimeType: 'application/json', buffer })

  await upload('robot.json', saved)
  await expect(message()).toContainText('Opened robot.json')
  expect(await studio.project()).toEqual(before)

  await upload('notes.json', Buffer.from('{"hello": 1}'))
  await expect(message()).toContainText('not a VEX Studio project')
  expect(await studio.project()).toEqual(before)

  const unknown = { ...before, parts: [...before.parts, { ...before.parts[0], id: 99, part: '228-0000' }] }
  await upload('newer.json', Buffer.from(JSON.stringify(unknown)))
  await expect(message()).toContainText("1 part can't be shown")
  expect(await studio.project()).toEqual(unknown) // kept, so saving again doesn't lose it
})

test('the demos open from the menu under Open file, with nothing left loose', async ({ page }) => {
  await placeAt('1x4 Beam', 0.4, 0.5)
  const before = await studio.project()
  const demos = [
    ['Clawbot', 205, 1],
    ['BaseBot', 93, 1],
    // The two rubber rings on the claw's fingers are stretched around them, which the app has no joint for.
    ['Clawbot (1st generation)', 296, 3],
    ['Drive base (1st generation)', 100, 1],
  ] as const
  for (const [name, parts, pieces] of demos) {
    await button('Open file').click()
    await button(name).click()
    await expect(message()).toHaveText(`Opened ${name}. Undo brings back what you had.`)
    await expect(page.locator('#files')).toBeHidden()
    expect((await studio.project()).parts).toHaveLength(parts)
    expect(await studio.pieces()).toBe(pieces)
  }
  await studio.press(...demos.map(() => 'ControlOrMeta+z'))
  expect(await studio.project()).toEqual(before)

  // Esc only closes the menu, and a file of your own is still one click away.
  await studio.press('ControlOrMeta+a')
  await button('Open file').click()
  await studio.press('Escape')
  await expect(page.locator('#files')).toBeHidden()
  await expect(page.locator('#hint')).toContainText('Selected:')
  await button('Open file').click()
  await Promise.all([page.waitForEvent('filechooser'), button('Choose a file').click()])
})

test('a damaged autosave is reported and kept', async ({ page }) => {
  await page.evaluate(() => localStorage.setItem('vex-studio.project', '{"broken'))
  await page.reload()
  await expect(message()).toContainText("couldn't be opened")
  await placeAt('1x4 Beam', 0.4, 0.5)
  await expect(page.locator('#saved')).toContainText('Saved')
  expect(await page.evaluate(() => localStorage.getItem('vex-studio.project.damaged'))).toBe('{"broken')
})

test('the bottom bar names what is selected', async ({ page }) => {
  const name = page.locator('#hint strong')
  const height = () => page.locator('#view').evaluate((e) => e.clientHeight)
  const before = await height()
  await placeAt('1x4 Beam', 0.3, 0.5)
  await placeAt('1x4 Low Profile End Lock Beam', 0.6, 0.6)
  await expect(name).toHaveText('1x4 Low Profile End Lock Beam')
  await expect(page.locator('#saved')).toContainText('Saved')
  expect(await height()).toBe(before) // parts would shift under the pointer
  await expect(page.locator('#hint')).toContainText('Selected: 1x4 Low Profile End Lock Beam Drag to move')
  await expect(page.locator('#hint kbd')).toHaveText(['Shift', 'Arrow keys', 'E', 'Q', 'R', 'T', 'Y', 'X'])
  expect(await page.locator('#hint').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0) // none are cut off
  await studio.press('ControlOrMeta+a')
  await expect(name).toHaveText('2 parts')
  await studio.press('Escape')
  await expect(name).toHaveCount(0)
})

test('the floor reaches the horizon', async ({ page }, info) => {
  await studio.orbit(0, -50) // to just above the floor
  await page.waitForTimeout(300)
  await page.screenshot({ path: info.outputPath('horizon.png') })
  const box = (await page.locator('#view').boundingBox())!
  const patch = (down: number) => page.screenshot({ clip: { x: box.x + 20, y: Math.round(box.y + box.height * down), width: 40, height: 2 } })
  const sky = await patch(0.1)
  expect((await patch(0.2)).equals(sky)).toBe(true)
  expect((await patch(0.42)).equals(sky)).toBe(false) // far beyond where the parts are
})

test('a beam put on one pin swings around it onto the next pin, and R turns it away again', async () => {
  const beam = await placeAt('1x4 Beam', 0.5, 0.45)
  await studio.orbit(0, 160)
  const pins = [await studio.attach('1x1 Connector Pin', beam, [-19.05, 0, 0]), await studio.attach('1x1 Connector Pin', beam, [19.05, 0, 0])]
  const box = (await studio.page.locator('#view').boundingBox())!
  const put = async (...keys: string[]) => {
    await studio.take('1x4 Beam')
    await studio.page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.8)
    await studio.press('r', 'r') // held the other way round, so its far end only gets to the next pin by swinging
    await studio.hover(pins[0], await studio.freeEnd(pins[0]))
    await studio.press(...keys)
    await studio.click()
    await studio.press('Escape')
    return studio.jointsOf(await studio.lastId())
  }
  expect(await put('r')).toEqual([`hole > ${pins[0]}`])
  await studio.press('ControlOrMeta+z')
  expect(await put()).toEqual([`hole > ${pins[0]}`, `hole > ${pins[1]}`])
})
