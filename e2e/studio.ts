import { expect, type Page } from '@playwright/test'
import type { Connector } from '../src/core/connectors.ts'
import type { Part } from '../src/core/part.ts'
import type { Cable, PlacedPart, Project } from '../src/core/project.ts'
import type { Joint } from '../src/core/snap.ts'
import { add, distance, rotate, type Vec3 } from '../src/core/vec.ts'

declare const studio: {
  locate(id: number, connector: number): { x: number; y: number }
  library: Map<string, Part>
  project(): Project
  joints(): Joint[]
  faded(): number[]
  moving(): PlacedPart[]
  onScreen(at: Vec3): { x: number; y: number }
}

/** Works the app with the mouse and keyboard only. The page is asked where things are, never told to change them. */
export class Studio {
  readonly page: Page
  constructor(page: Page) {
    this.page = page
  }

  async open() {
    await this.page.goto('/')
    await this.ready()
  }

  /** The parts are listed last, once the saved project is back. */
  ready = () => expect(this.page.locator('#palette summary').first()).toBeVisible()

  project = () => this.page.evaluate(() => studio.project())
  joints = () => this.page.evaluate(() => studio.joints())
  /** The parts that are faded because they are in the way. */
  faded = () => this.page.evaluate(() => studio.faded().sort((a, b) => a - b))
  /** Where everything is now, also while Motion or Gravity is on. */
  moving = () => this.page.evaluate(() => studio.moving())
  /** Where a part is in the view now, also while Motion or Gravity moves it. */
  spotOf = (id: number) => this.page.evaluate((id) => studio.onScreen(studio.moving().find((p) => p.id === id)!.position), id)
  /** All points of a part's shape, three numbers each. */
  shapeOf = (part: string) => this.page.evaluate((part) => [...studio.library.get(part)!.positions], part)
  /** How far the outside of a cable is now from the middle of each Cable Anchor it goes through. */
  async anchorGaps({ id, bends = [] }: Cable): Promise<number[]> {
    // Both at once, for in the next picture the cable can have another shape.
    const { now, points } = await this.page.evaluate((id) => {
      const now = studio.moving()
      return { now, points: [...studio.library.get(now.find((p) => p.id === id)!.part)!.positions] }
    }, id)
    const partOf = (id: number) => now.find((p) => p.id === id)!
    return bends.map(({ part, at }) => {
      const middle = add(partOf(part).position, rotate(partOf(part).rotation, at))
      return Math.min(...points.flatMap((_, i) => (i % 3 ? [] : [distance(points.slice(i, i + 3) as Vec3, middle)])))
    })
  }
  lastId = async () => (await this.project()).parts.at(-1)!.id

  private connectors = (id: number): Promise<Connector[]> =>
    this.page.evaluate((id) => studio.library.get(studio.project().parts.find((p) => p.id === id)!.part)!.connectors, id)

  /** Page position of a placed part's snap point, given in that part's own coordinates. */
  private async locate(id: number, at: Vec3) {
    const index = nearest(await this.connectors(id), at)
    const spot = await this.page.evaluate(([id, index]) => studio.locate(id, index), [id, index])
    const box = (await this.page.locator('#view').boundingBox())!
    return { x: box.x + spot.x, y: box.y + spot.y }
  }

  async hover(id: number, at: Vec3) {
    const { x, y } = await this.locate(id, at)
    await this.page.mouse.move(x, y, { steps: 3 })
  }

  async between(id: number, a: Vec3, b: Vec3) {
    const [p, q] = [await this.locate(id, a), await this.locate(id, b)]
    return { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }
  }

  /** Finds a part in the palette and takes it, which first loads its shape. */
  async take(name: string) {
    await this.page.getByLabel('Search parts').fill(name)
    await this.page.getByRole('button', { name, exact: true }).click()
    await expect(this.page.locator('#hint')).toContainText('Click to place')
  }

  async press(...keys: string[]) {
    for (const key of keys) await this.page.keyboard.press(key)
  }

  /** Turns the camera by dragging with Shift and the right button, which works even over parts. */
  async orbit(right: number, down: number) {
    await this.page.keyboard.down('Shift')
    await this.pan(right, down)
    await this.page.keyboard.up('Shift')
  }

  /** Moves the camera sideways by dragging with the right button, as a two-finger click and drag on a trackpad does. */
  async pan(right: number, down: number) {
    const box = (await this.page.locator('#view').boundingBox())!
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    await this.page.mouse.move(x, y)
    await this.page.mouse.down({ button: 'right' })
    await this.page.mouse.move(x + right, y + down, { steps: 5 })
    await this.page.mouse.up({ button: 'right' })
  }

  async click() {
    await this.page.mouse.down()
    await this.page.mouse.up()
  }

  /** Every joint of one part, as "own kind > other part's id". */
  async jointsOf(id: number): Promise<string[]> {
    const project = await this.project()
    const kinds = new Map(await Promise.all(project.parts.map(async (p) => [p.id, (await this.connectors(p.id)).map((c) => c.kind)] as const)))
    return (await this.joints())
      .flatMap((j) => [[j.male, j.female], [j.female, j.male]])
      .filter(([own]) => own[0] === id)
      .map(([own, other]) => `${kinds.get(id)![own[1]]} > ${other[0]}`)
      .sort()
  }

  /** Takes a part from the palette and snaps it to a point on a placed part. Returns the new part's id. */
  async attach(name: string, to: number, at: Vec3, keys: string[] = []): Promise<number> {
    await this.take(name)
    await this.hover(to, at)
    await this.press(...keys)
    await this.click()
    await this.press('Escape')
    const id = await this.lastId()
    await this.expectJoined(id, to, at)
    return id
  }

  /** Checks that `id` is joined to exactly this snap point of `to`. */
  async expectJoined(id: number, to: number, at: Vec3) {
    const index = nearest(await this.connectors(to), at)
    const ends = (await this.joints()).filter((j) => j.male[0] === id || j.female[0] === id).flatMap((j) => [j.male, j.female])
    expect(ends, `part ${id} should join part ${to} at ${at}`).toContainEqual([to, index])
  }

  /** The end of a pin that nothing is on yet. */
  async freeEnd(pin: number): Promise<Vec3> {
    const used = (await this.joints()).filter((j) => j.male[0] === pin).map((j) => j.male[1])
    return (await this.connectors(pin)).find((_, i) => !used.includes(i))!.at
  }

  /** How many separate pieces the model is in. */
  async pieces(): Promise<number> {
    const group = new Map((await this.project()).parts.map((p) => [p.id, p.id]))
    for (const { male, female } of await this.joints()) {
      const [keep, merge] = [group.get(male[0]), group.get(female[0])]
      for (const [id, g] of group) if (g === merge) group.set(id, keep!)
    }
    return new Set(group.values()).size
  }
}

function nearest(connectors: Connector[], at: Vec3): number {
  const off = connectors.map((c) => Math.hypot(...c.at.map((v, i) => v - at[i])))
  const best = off.indexOf(Math.min(...off))
  if (off[best] > 0.5) throw new Error(`No snap point near ${at}. Closest is ${connectors[best].at}`)
  return best
}
