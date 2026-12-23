import { expect, test } from 'vitest'
import type { Part } from './part.ts'
import { EMPTY, parseProject, removeParts, type Cable, type PlacedPart, type Project } from './project.ts'
import { asParts, fitCables, layCables, openPorts } from './cables.ts'
import { openAnchors } from './anchors.ts'
import { CORD_RADIUS, hang, hangRope, RING } from './ropes.ts'
import { distance, dot, unit, add, type Vec3 } from './vec.ts'

const [ROPE, PIN, BEAM, SPOOL] = ['228-2500-430', '228-2500-060', '228-2500-001', '228-2500-420']
const LONG = 139.7
const shape = (id: string, connectors: Part['connectors']): Part => ({
  id, name: id, connectors, box: [[0, 0, 0], [0, 0, 0]],
  // One triangle for each ring and one for the cord.
  positions: [-73, 0, 0, -70, 1, 0, -66, 0, 0, 73, 0, 0, 70, 1, 0, 66, 0, 0],
  normals: Array(6).fill([0, 0, 1]).flat(),
  indices: [0, 1, 2, 3, 4, 5, 0, 2, 3],
  colors: [{ start: 0, count: 9, color: [0, 0, 0] }],
})
const hole = (x: number) => ({ kind: 'hole' as const, at: [x, 0, 0] as Vec3, dir: [0, 0, 1] as Vec3, side: [1, 0, 0] as Vec3, through: true })
const pin = (z: number) => ({ kind: 'pin' as const, at: [0, 0, z] as Vec3, dir: [0, 0, Math.sign(z)] as Vec3, side: [1, 0, 0] as Vec3, tip: true })
const library = () => new Map([shape(ROPE, [hole(-LONG / 2), hole(LONG / 2)]), shape(PIN, [pin(-3.175), pin(3.175)]), shape(BEAM, [hole(0)]), shape(SPOOL, [{ ...hole(0), kind: 'socket' }])].map((p) => [p.id, p]))
const place = (id: number, part: string, position: Vec3): PlacedPart => ({ id, part, position, rotation: [0, 0, 0, 1] })

// Pin 1 is in a beam with its back end. Pin 3 is loose, and as far from pin 1 as the rope is long.
const parts = [place(1, PIN, [0, 200, 0]), place(2, BEAM, [0, 200, -3.175]), place(3, PIN, [LONG, 200, 0]), place(4, SPOOL, [60, 100, 0]), place(5, PIN, [500, 200, 0])]
const rope = (id: number, a: [number, number], b: [number, number]): Cable => ({ id, ends: [a, b].map(([part, port]) => ({ part, port })) as Cable['ends'], rope: ROPE })
const project: Project = { ...EMPTY, parts, cables: [rope(6, [1, 1], [4, 0])] }
const long = (way: Vec3[]) => way.slice(1).reduce((sum, p, i) => sum + distance(p, way[i]), 0)

test('a rope goes on free pin ends and spools, and only as far as it reaches', () => {
  const shapes = library()
  const free = (from: [number, number] | null, cables: Cable[] = []) =>
    openAnchors(parts, cables, from && { part: from[0], port: from[1] }, shapes.get(ROPE)!, shapes).map((s) => `${s.part}.${s.port}`)
  expect(free(null)).toEqual(['1.1', '3.0', '3.1', '4.0', '5.0', '5.1']) // 1.0 is in the beam
  expect(free([1, 1])).toEqual(['3.0', '3.1', '4.0'])
  expect(free(null, project.cables)).toEqual(['3.0', '3.1', '5.0', '5.1'])
  expect(openPorts(parts, project.cables!, null)).toEqual([])
})

test.each([
  ['slack', [0, 300, 0], [80, 290, 30]],
  ['straight', [0, 300, 0], [LONG, 300, 0]],
  ['right above each other', [0, 300, 0], [0, 200, 0]],
  ['partly on the floor', [0, 20, 0], [60, 30, 0]],
  ['at one point', [0, 10, 0], [0, 10, 0]],
])('a cord that hangs %s keeps its length and stays above the floor', (_, a, b) => {
  const way = hang(a as Vec3, b as Vec3, LONG)
  expect(long(way)).toBeGreaterThan(LONG - 1)
  expect(long(way)).toBeLessThan(LONG + 0.1)
  expect([way[0], way.at(-1)]).toEqual([a, b])
  expect(Math.min(...way.map((p) => p[1]))).toBeGreaterThanOrEqual(CORD_RADIUS)
})

test('rings lie across their pin, whichever way the rope is pulled', () => {
  for (const to of [[60, 150, 0], [0, 200, 100], [0, 300, 0]] as Vec3[]) {
    const way = hangRope([{ at: [0, 200, 0], axis: [0, 0, 1] }, { at: to, axis: [0, 0, 1] }], LONG)
    expect(distance(way[0], [0, 200, 0])).toBeCloseTo(RING)
    expect(dot(unit(add(way[0], [0, 200, 0], -1)), [0, 0, 1])).toBeCloseTo(0)
    expect(way.flat().every(Number.isFinite)).toBe(true)
  }
})

test('a rope is drawn from ring to ring and follows its parts', () => {
  const shapes = library()
  const lay = (list: PlacedPart[]) => layCables(project.cables, list, list, shapes)
  const [laid] = lay(parts)
  const { positions, normals, colors, indices } = shapes.get(laid.part)!
  expect([...positions, ...normals].every(Number.isFinite)).toBe(true)
  expect(colors.map((c) => c.count).reduce((a, b) => a + b)).toBe(indices.length)
  expect(colors.slice(1).map((c) => c.count)).toEqual([3, 3]) // one ring at each end, without VEX's own cord
  expect(lay(parts.map((p) => (p.id === 4 ? { ...p, position: [60, 120, 0] } : p)))[0].part).not.toBe(laid.part)
  expect(lay(parts.slice(0, 3))).toEqual([])
})

test('a rope that got too short says so, and lists name the rope', () => {
  const fit = (list: PlacedPart[]) => fitCables(project.cables, list, library()).get(6)!
  expect(fit(parts).needs!).toBeLessThan(fit(parts).size!)
  const far = fit(parts.map((p) => (p.id === 4 ? { ...p, position: [300, 100, 0] } : p)))
  expect(far.needs!).toBeGreaterThan(far.size!)
  expect(asParts(project.cables!, new Map()).map((p) => p.part)).toEqual([ROPE])
})

test('ropes are saved, and go when a part they are tied to goes', () => {
  expect(parseProject(JSON.stringify(project))).toEqual(project)
  expect(removeParts(project, new Set([4])).cables).toBeUndefined()
  const bad = [{ ...rope(6, [1, 1], [4, 0]), rope: BEAM }, { ...rope(6, [1, 1], [4, 0]), size: 200 }, rope(6, [1, 1], [9, 0]), rope(6, [1, -1], [4, 0]), rope(6, [1, 1], [1, 1])]
  for (const cable of bad) expect(() => parseProject(JSON.stringify({ ...project, cables: [cable] })), JSON.stringify(cable)).toThrow('cables')
})
