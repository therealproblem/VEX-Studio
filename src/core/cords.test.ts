import { expect, test } from 'vitest'
import { BRAIN, CABLE, layCables, waysOf } from './cables.ts'
import { startCords } from './cords.ts'
import type { Part } from './part.ts'
import type { Cable, PlacedPart, Pose } from './project.ts'
import { add, compose, distance, NO_TURN, rotate, turn, type Vec3 } from './vec.ts'

const [MOTOR, PLATE] = ['228-2560', 'plate']
const place = (id: number, part: string, position: Vec3): PlacedPart => ({ id, part, position, rotation: NO_TURN })

/** A solid box around the middle, this far to each side. */
function box(id: string, half: Vec3): Part {
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i): Vec3 => [i & 1 ? half[0] : -half[0], i & 2 ? half[1] : -half[1], i & 4 ? half[2] : -half[2]])
  const sides = [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]]
  const indices = sides.flatMap(([a, b, c, d]) => [a, b, c, a, c, d])
  return { id, name: id, box: [corners[0], corners[7]], connectors: [], positions: corners.flat(), normals: corners.flat(), indices, colors: [{ start: 0, count: indices.length, color: [0, 0, 0] }] }
}
const HALF: Vec3 = [40, 3, 40]
const shapes = () => new Map([box(BRAIN, [5, 5, 5]), box(MOTOR, [5, 5, 5]), box(PLATE, HALF), box(CABLE, [1, 1, 1])].map((p) => [p.id, p]))

const cable: Cable = { id: 9, ends: [{ part: 1, port: 0 }, { part: 2, port: 0 }] }
/** A brain and a motor with a cable between them, and a plate above that is on nothing. */
const parts = [place(1, BRAIN, [0, 200, 0]), place(2, MOTOR, [150, 230, 30]), place(3, PLATE, [60, 400, 60])]
const moved = (list: PlacedPart[], { position, rotation }: Pose) => list.map((p): PlacedPart => ({ ...p, position: add(position, rotate(rotation, p.position)), rotation: compose(rotation, p.rotation) }))
const farthest = (a: Vec3[], b: Vec3[]) => Math.max(...a.map((p, i) => distance(p, b[i])))

test('a cable gives way to a part, lies still, and goes back once that is gone', () => {
  const library = shapes()
  const neat = waysOf([cable], parts, library).get(9)!
  const cords = startCords(parts, [cable], library, new Map([[1, 0], [2, 0], [3, 1]]))
  const at = (height: number) => parts.map((p): PlacedPart => (p.id === 3 ? { ...p, position: [60, height, 60] } : p))
  /** From the middle of the cable to the plate, or 0 if it goes through. */
  const room = (way: Vec3[], height: number) => Math.min(...way.map((p) => Math.hypot(...add(p, [60, height, 60], -1).map((n, k) => Math.max(0, Math.abs(n) - HALF[k])))))
  const settle = (height: number) => {
    let pictures = 0
    while (cords.move(at(height))) pictures++
    return pictures
  }
  const drawn = cords.parts(parts)
  expect(drawn).toEqual(layCables([cable], parts, parts, library))

  const low = Math.min(...neat.map((p) => p[1])) // as far as the plate would go right through the cable
  for (let height = 400; height > low; height -= 2) cords.move(at(height))
  expect(settle(low)).toBeLessThan(60)
  expect(room(neat, low)).toBe(0)
  expect(room(cords.ways().get(9)!, low)).toBeGreaterThan(2.5) // it is a ribbon, 2.4 thick
  expect(farthest([cords.ways().get(9)![0], cords.ways().get(9)!.at(-1)!], [neat[0], neat.at(-1)!])).toBe(0)

  library.delete(drawn[0].part) // the view throws away what it doesn't show any more
  for (let height = low; height < 400; height += 2) cords.move(at(height))
  settle(400)
  expect(farthest(cords.ways().get(9)!, neat)).toBeLessThan(0.1)
  expect(cords.parts(parts)).toEqual(drawn)
  expect(library.has(drawn[0].part)).toBe(true)

  // Pushed further than it can give way, it goes back right through the plate, and doesn't slow down on its way.
  for (let height = low + 40; height > low - 60; height -= 4) expect(settle(height)).toBeLessThan(20)
  expect(farthest(cords.ways().get(9)!, neat)).toBeLessThan(0.1)
})

test('a cable goes along with its robot, and stays off the floor when that falls over', () => {
  const library = shapes()
  const neat = waysOf([cable], parts, library).get(9)!
  const cords = startCords(parts, [cable], library, new Map([[1, 0], [2, 0], [3, 0]]))
  const away: Pose = { position: [900, 0, -300], rotation: turn([0, 1, 0], 2) }
  cords.move(moved(parts, away))
  expect(farthest(cords.ways().get(9)!, neat.map((p) => add(away.position, rotate(away.rotation, p))))).toBeLessThan(1e-6)
  const [{ part, ...pose }] = cords.parts(moved(parts, away))
  expect(part).toBe(layCables([cable], parts, parts, library)[0].part)
  expect(farthest([pose.position], [away.position])).toBeLessThan(1e-6)

  // On its front the cable's bend is the lowest, and would be 8 mm under the floor.
  const front = turn([1, 0, 0], Math.PI / 2)
  const low = Math.min(...neat.map((p) => rotate(front, p)[1]))
  const lying = (up: number) => moved(parts, { position: [0, up - low, 0], rotation: front })
  const settle = (up: number) => {
    let pictures = 0
    while (cords.move(lying(up)) && pictures < 100) pictures++
    return pictures
  }
  for (let up = 50; up > -8; up -= 2) cords.move(lying(up))
  expect(settle(-8)).toBeLessThan(60)
  expect(Math.min(...cords.ways().get(9)!.map((p) => p[1]))).toBeGreaterThan(1)
  for (let up = -8; up > -60; up -= 2) cords.move(lying(up))
  expect(settle(-60)).toBeLessThan(60) // with its plugs down there it can't get out
})

test('a cable between parts that move apart stays plugged in, and never flips over', () => {
  const library = shapes()
  const cords = startCords(parts, [cable], library, new Map([[1, 0], [2, 1], [3, 2]]))
  const long = (way: Vec3[]) => way.slice(1).reduce((sum, p, i) => sum + distance(p, way[i]), 0)
  const neat = cords.ways().get(9)!
  let before = { way: neat, skin: library.get(cords.parts(parts)[0].part)!.positions }
  for (let angle = 0.03; angle < 3; angle += 0.03) {
    const around = turn([1, 0, 0], angle) // which twists the cable
    const turned = moved([parts[1]], { position: add(parts[1].position, rotate(around, parts[1].position), -1), rotation: around })
    const now = [parts[0], turned[0], parts[2]]
    cords.move(now)
    const way = cords.ways().get(9)!
    const skin = library.get(cords.parts(now)[0].part)!.positions
    const jump = Math.max(...skin.map((n, i) => Math.abs(n - before.skin[i])))
    expect(jump).toBeLessThan(farthest(way, before.way) + 2)
    expect(distance(way[0], neat[0])).toBeLessThan(1e-6)
    expect(distance(way.at(-1)!, turned[0].position)).toBeCloseTo(distance(neat.at(-1)!, parts[1].position), 6)
    expect(long(way)).toBeLessThan(1.15 * Math.max(long(neat), distance(way[0], way.at(-1)!)))
    before = { way, skin }
  }
})
