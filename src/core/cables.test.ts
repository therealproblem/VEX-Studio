import { expect, test } from 'vitest'
import { addLengths, asParts, bendAt, BRAIN, CABLE, cablesAddedIn, endAt, fitCables, grabAt, isCableShape, layCables, openingsIn, openPorts, waysOf } from './cables.ts'
import type { Part } from './part.ts'
import { EMPTY, nextId, parseProject, removeParts, type Cable, type PlacedPart, type Project, type Step } from './project.ts'
import { follow } from './snap.ts'
import { distance, rotate, turn, type Vec3 } from './vec.ts'

const MOTOR = '228-2560'
const place = (id: number, part: string, position: Vec3, rotation: PlacedPart['rotation'] = [0, 0, 0, 1]): PlacedPart => ({ id, part, position, rotation })
const parts = [place(1, BRAIN, [0, 0, 0]), place(2, MOTOR, [200, 80, 90], turn([0, 0, 1], 1)), place(3, MOTOR, [-150, 0, 40])]
const cable = (id: number, port: number, to: number): Cable => ({ id, ends: [{ part: 1, port }, { part: to, port: 0 }] })
const project: Project = { ...EMPTY, parts, cables: [cable(4, 0, 2), cable(5, 7, 3)] }

/** A cable whose plug is one triangle, starting at the point that goes to the back of the port. */
const fake = (id: string): Part => ({
  id,
  name: id,
  box: [[0, 0, 0], [0, 0, 0]],
  connectors: [],
  positions: [-6.45, 2.2, -3.05, 6, 2, 0, 6, 0, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  indices: [0, 1, 2, 0, 1, 2],
  colors: [{ start: 0, count: 3, color: [0, 0, 0] }, { start: 3, count: 3, color: [1, 1, 1] }],
})
const library = () => new Map([BRAIN, MOTOR, CABLE].map((id) => [id, fake(id)]))

test('a cable reaches from the back of one port to the back of the other, in one smooth piece', () => {
  const shapes = library()
  const [laid] = layCables(project.cables, parts, parts, shapes)
  expect(laid.id).toBe(4)
  const { positions, normals, indices, colors } = shapes.get(laid.part)!
  expect([...positions, ...normals].every(Number.isFinite)).toBe(true)
  expect(colors.map((c) => c.count).reduce((a, b) => a + b)).toBe(indices.length)
  const at = (i: number) => positions.slice(i * 3, i * 3 + 3) as Vec3
  const plugs = positions.length / 3 - 6
  expect(distance(at(plugs), [-35, 7, 24.2])).toBeLessThan(1e-6)
  const [x, y] = [-15.78 * Math.cos(1) + 41.45 * Math.sin(1), -15.78 * Math.sin(1) - 41.45 * Math.cos(1)]
  expect(distance(at(plugs + 3), [200 + x, 80 + y, 90])).toBeLessThan(1e-6)
  // The cord never jumps or twists sharply from one ring of points to the next.
  for (let i = 14; i < plugs; i++) expect(distance(at(i), at(i - 14))).toBeLessThan(15)
  // Every triangle of the cord faces the same way as its normals.
  for (let i = 0; i < colors[0].count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => at(indices[i + k]))
    const [u, v] = [b.map((n, k) => n - a[k]), c.map((n, k) => n - a[k])]
    const facing = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
    expect(facing.reduce((sum, n, k) => sum + n * normals[indices[i] * 3 + k], 0)).toBeGreaterThan(-1e-6)
  }
})

test('a cable keeps its shape until something it is plugged into moves', () => {
  const shapes = library()
  const keys = (list: PlacedPart[]) => layCables(project.cables, list, list, shapes).map((p) => p.part)
  const before = keys(parts)
  expect(before.every(isCableShape)).toBe(true)
  expect(keys(parts)).toEqual(before)
  const after = keys(parts.map((p) => (p.id === 3 ? { ...p, position: [-150, 6.35, 40] } : p)))
  expect([after[0] === before[0], after[1] === before[1]]).toEqual([true, false])
  expect(keys(parts.slice(0, 2))).toEqual([before[0]])
})

test('a cable keeps its way while everything that holds it is carried, and hangs loose with one end', () => {
  const shapes = library()
  const pulled = { ...cable(4, 5, 2), bends: [bendAt([0, 120, 60], parts[0])] }
  const corners = (list: PlacedPart[]) => shapes.get(layCables([pulled], list, parts, shapes)[0].part)!.positions
  const still = corners(parts)
  const to = { position: [50, 20, -30] as Vec3, rotation: turn([0, 1, 0], 1) }
  const carried = corners(parts.map((p) => follow(p, parts[0], to)))
  expect(carried).toHaveLength(still.length)
  for (let i = 0; i < still.length; i += 3) {
    const at = rotate(to.rotation, still.slice(i, i + 3) as Vec3).map((n, k) => n + to.position[k]) as Vec3
    expect(distance(carried.slice(i, i + 3) as Vec3, at)).toBeLessThan(0.01)
  }
  const loose = corners(parts.map((p) => (p.id === 2 ? { ...p, position: [200, 90, 90] } : p)))
  expect(loose).not.toHaveLength(still.length)
})

test('a cable goes from the brain to something else, and each port takes one', () => {
  const free = (from: { part: number; port: number } | null, cables: Cable[] = []) => openPorts(parts, cables, from).map((p) => p.part)
  expect(free(null)).toHaveLength(14)
  expect(free(null, project.cables)).toEqual(Array(10).fill(1))
  expect(free({ part: 1, port: 3 })).toEqual([2, 3])
  expect(free({ part: 2, port: 0 }, [cable(5, 7, 3)])).toEqual(Array(11).fill(1))
})

test('cables are saved, and go when a part they are plugged into goes', () => {
  expect(parseProject(JSON.stringify(project))).toEqual(project)
  expect(nextId(project)).toBe(6)
  expect(removeParts(project, new Set([2])).cables).toEqual([cable(5, 7, 3)])
  expect(removeParts(project, new Set([5])).cables).toEqual([cable(4, 0, 2)])
  expect(removeParts(project, new Set([1]))).toEqual({ ...EMPTY, parts: parts.slice(1) })
})

test.each([
  ['cables that are not a list', {}],
  ['a cable with one end', [{ id: 4, ends: [{ part: 1, port: 0 }] }]],
  ['a cable with the id of a part', [cable(2, 0, 2)]],
  ['a port that is not there', [cable(4, 12, 2)]],
  ['a part that is not there', [cable(4, 0, 9)]],
  ['two cables in one port', [cable(4, 0, 2), cable(5, 0, 3)]],
])('refuses %s', (_, cables) => {
  expect(() => parseProject(JSON.stringify({ ...project, cables }))).toThrow('cables')
})

test('a cable is plugged in once both of its ends are there', () => {
  const ids = (steps: Step[]) => steps.map((_, i) => cablesAddedIn(steps, i, project.cables).map((c) => c.id))
  expect(ids([{ piece: 0, parts: [2] }, { piece: 0, parts: [1] }, { piece: 0, parts: [3] }])).toEqual([[], [4], [5]])
  // Piece 1 already has cable 4 when it is joined on.
  expect(ids([{ piece: 0, parts: [3] }, { piece: 1, parts: [1, 2] }, { piece: 0, parts: [], joins: 1 }])).toEqual([[], [4], [5]])
})

test('the shortest length that reaches is used, unless another one is picked', () => {
  const at = (x: number) => [parts[0], place(2, MOTOR, [x, 41.45, 200])]
  const fit = (x: number, c = cable(4, 5, 2)) => fitCables([c], at(x), library()).get(4)!
  const near = fit(100)
  expect(near.needs).toBeGreaterThan(distance([35, 7, 24], [84, 0, 200]))
  expect(near.size).toBe([200, 300, 400, 600].find((size) => size >= near.needs!))
  expect(fit(300).size).toBeGreaterThan(near.size!)
  expect(fit(900).size).toBeNull()
  expect(fit(900).needs).toBeGreaterThan(600)
  expect(fit(100, { ...cable(4, 5, 2), size: 600 })).toEqual({ needs: near.needs, size: 600 })
  expect(fitCables([cable(4, 5, 9)], at(100), library()).size).toBe(0)
  expect(fitCables([], [], library()).size).toBe(0) // an empty project
})

test('lists name a cable by its length', () => {
  const [shapes, pictures] = [library(), new Map([[CABLE, 'picture']])]
  addLengths(shapes, pictures)
  const listed = asParts(project.cables!, new Map([[4, { needs: 250, size: 300 }], [5, { needs: 700, size: null }]]))
  expect(listed.map((p) => shapes.get(p.part)!.name)).toEqual([`300 mm ${CABLE}`, CABLE])
  expect(pictures.get(listed[0].part)).toBe('picture')
})

test('a picked length is saved, and one that VEX does not sell is refused', () => {
  const sized = (size: unknown) => JSON.stringify({ ...project, cables: [{ ...cable(4, 0, 2), size }] })
  expect(parseProject(sized(400)).cables).toEqual([{ ...cable(4, 0, 2), size: 400 }])
  for (const size of [250, '300', null, 0]) expect(() => parseProject(sized(size)), String(size)).toThrow('cables')
})

const ANCHOR = '228-2500-158'
const closest = (way: Vec3[], to: Vec3) => Math.min(...way.map((p) => distance(p, to)))

test('a cable passes the spots it was pulled to, and they move with their part', () => {
  const pulled = { ...cable(4, 5, 2), bends: [bendAt([0, 120, 60], parts[0]), bendAt([150, 150, 90], parts[1])] }
  const way = waysOf([pulled], parts, library()).get(4)!
  for (const spot of [[0, 120, 60], [150, 150, 90]] as Vec3[]) expect(closest(way, spot)).toBeLessThan(1e-3)
  const plain = waysOf([cable(4, 5, 2)], parts, library()).get(4)!
  for (const end of [0, -1]) expect(distance(way.at(end)!, plain.at(end)!)).toBeLessThan(1e-6)
  const moved = parts.map((p) => (p.id === 2 ? { ...p, position: [200, 80, 130] as Vec3 } : p))
  expect(closest(waysOf([pulled], moved, library()).get(4)!, [150, 150, 130])).toBeLessThan(1e-3)
})

test('cables that share a Cable Anchor go straight through it, side by side', () => {
  const all = [...parts, place(6, ANCHOR, [60, 100, 60])]
  const [{ part, at, spot }] = openingsIn(all)
  const shared = [cable(4, 5, 2), cable(5, 7, 3)].map((c) => ({ ...c, bends: [{ part, at }] }))
  const alone = waysOf([shared[0]], all, library()).get(4)!
  expect(closest(alone, spot)).toBeLessThan(1e-3)
  for (const by of [-10, 10]) expect(closest(alone, [spot[0], spot[1], spot[2] + by])).toBeLessThan(1e-3)
  const ways = waysOf(shared, all, library())
  expect([4, 5].map((id) => closest(ways.get(id)!, spot))).toEqual([expect.closeTo(1.2, 3), expect.closeTo(1.2, 3)])
  expect(closest(ways.get(4)!, ways.get(5)!.reduce((a, b) => (distance(a, spot) < distance(b, spot) ? a : b)))).toBeCloseTo(2.4, 3)
})

test('grabbing a cable keeps the spots on either side, and takes along the one that is grabbed', () => {
  const [a, b] = [bendAt([0, 120, 60], parts[0]), bendAt([150, 150, 90], parts[1])]
  const pulled = { ...cable(4, 5, 2), bends: [a, b] }
  const way = waysOf([pulled], parts, library()).get(4)!
  const [i, k] = ([[0, 120, 60], [150, 150, 90]] as Vec3[]).map((spot) => way.findIndex((p) => distance(p, spot) < 1e-3))
  expect(grabAt(pulled, way, way[(i + k) >> 1], parts)).toMatchObject({ before: [a], after: [b] })
  expect(grabAt(pulled, way, way[i + 1], parts)).toEqual({ before: [], after: [b], end: 1 })
  expect(grabAt(pulled, way, way.at(-2)!, parts)).toEqual({ before: [a, b], after: [], end: 2 })
})

test('where a cable was pulled to is saved, and is dropped with the part it is tied to', () => {
  const all = [...parts, place(6, ANCHOR, [60, 100, 60])]
  const bends = [{ part: 6, at: [0, 0.1, 0] as Vec3 }, { part: 1, at: [0, 50, 0] as Vec3 }]
  const pulled: Project = { ...EMPTY, parts: all, cables: [{ ...cable(4, 0, 2), bends }] }
  expect(parseProject(JSON.stringify(pulled))).toEqual(pulled)
  expect(removeParts(pulled, new Set([6])).cables).toEqual([{ ...cable(4, 0, 2), bends: [bends[1]] }])
  const single = { ...pulled, cables: [{ ...cable(4, 0, 2), bends: [bends[0]] }] }
  expect(removeParts(single, new Set([6])).cables).toEqual([cable(4, 0, 2)])
  for (const bad of [{}, [{ part: 9, at: [0, 0, 0] }], [{ part: 1, at: [0, 0] }], [{ part: 1, at: [0, 0, 'x'] }], [null]])
    expect(() => parseProject(JSON.stringify({ ...pulled, cables: [{ ...cable(4, 0, 2), bends: bad }] })), JSON.stringify(bad)).toThrow('cables')
})

test('a cable is grabbed by its plug near a port, and by its cord elsewhere', () => {
  const way = waysOf([cable(4, 5, 2)], parts, library()).get(4)!
  expect([0, way.length >> 1, way.length - 1].map((i) => endAt(way, way[i]))).toEqual([0, null, 1])
})
