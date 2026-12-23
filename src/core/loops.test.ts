import { expect, test } from 'vitest'
import { anchorAt, openAnchors } from './anchors.ts'
import { asParts, fitCables, layCables } from './cables.ts'
import { around, loopAnchors, loopOf, snagOf, wrap } from './loops.ts'
import type { Part } from './part.ts'
import { EMPTY, parseProject, type Cable, type PlacedPart, type Project } from './project.ts'
import type { Anchor } from './ropes.ts'
import { distance, dot, turn, type Vec3 } from './vec.ts'

const [BELT, LARGE_BELT, BAND, PULLEY, PIN, STANDOFF, ANTENNA] = ['228-2500-222', '228-2500-224', '228-2500-468', '228-2500-164', '228-2500-060', '228-2500-067', '228-2500-320']
const pin = (at: Vec3, dir: Vec3) => ({ kind: 'pin' as const, at, dir, side: [1, 0, 0] as Vec3, tip: true })
const shape = (id: string, connectors: Part['connectors'] = []): Part => ({
  id, name: id, connectors, box: [[0, 0, 0], [0, 0, 0]], positions: [], normals: [], indices: [], colors: [{ start: 0, count: 0, color: [1, 0, 0] }],
})
const shapes = () =>
  new Map(
    [
      ...[BELT, LARGE_BELT, BAND, PULLEY].map((id) => shape(id)),
      shape(PIN, [pin([0, 0, -3.175], [0, 0, -1]), pin([0, 0, 3.175], [0, 0, 1])]),
      shape(STANDOFF, [pin([0, 0, -28.575], [0, 0, -1]), pin([0, 0, 3.175], [0, 0, 1])]),
      shape(ANTENNA, [pin([0, -6.35, -6.35], [0, -1, 0]), pin([0, -6.35, 6.35], [0, -1, 0])]),
    ].map((p) => [p.id, p]),
  )
const place = (id: number, part: string, position: Vec3, rotation = turn([0, 0, 1], 0)): PlacedPart => ({ id, part, position, rotation })
const pulley = (x: number, radius = 10, z = 0): Anchor => ({ at: [x, 100, z], axis: [0, 0, 1], radius })
const long = (path: Vec3[]) => path.reduce((sum, p, i) => sum + distance(p, path.at(i - 1)!), 0)

test('a belt lies in the grooves of both pulleys, whatever their size', () => {
  for (const [a, b] of [[pulley(0), pulley(38.1)], [pulley(0, 20), pulley(38.1, 5)], [pulley(0, 5), { ...pulley(38.1, 20), axis: [0, 0, -1] as Vec3 }]]) {
    const loop = loopOf(BELT)!
    const { path, sides } = wrap(loop, [a, b])
    expect(path).toHaveLength(sides.length)
    expect(long(path)).toBeCloseTo(around(loop, [a, b]), 0)
    // The middle of the belt never gets closer than the bottom of a groove and half its own thickness.
    for (const end of [a, b]) expect(Math.min(...path.map((p) => distance(p, end.at)))).toBeCloseTo(end.radius! + 1, 5)
    for (const p of path) expect(p[2]).toBeCloseTo(0)
  }
  // Two equal pulleys: a full circle and two straight stretches.
  expect(around(loopOf(BELT)!, [pulley(0), pulley(38.1)])).toBeCloseTo(2 * Math.PI * 11 + 2 * 38.1)
})

test('a belt only fits pulleys in line, at a distance it can stretch to', () => {
  const belt = loopOf(BELT)! // 126 mm around
  expect(snagOf(belt, [pulley(0), pulley(31.75)])).toBeUndefined()
  expect(snagOf(belt, [pulley(0), pulley(25.4)])).toBe('near')
  expect(snagOf(belt, [pulley(0), pulley(63.5)])).toBe('far')
  expect(snagOf(belt, [pulley(0), pulley(31.75, 10, 6.35)])).toBe('askew')
  expect(snagOf(belt, [pulley(0), { ...pulley(31.75), axis: [1, 0, 0] }])).toBe('askew')
  expect(snagOf(loopOf(LARGE_BELT)!, [pulley(0, 20), pulley(50.8, 20)])).toBeUndefined() // the largest pulleys, as close as they go
})

test('a band stretches or hangs, but never pulls along what it is on', () => {
  const band = loopOf(BAND)! // 184 mm around
  const on = (at: Vec3, axis: Vec3 = [0, 0, 1]): Anchor => ({ at, axis, radius: 2.1 })
  const tight: [Anchor, Anchor] = [on([0, 100, 0]), on([150, 120, 0])]
  expect(snagOf(band, tight)).toBeUndefined()
  expect(Math.min(...wrap(band, tight).path.map((p) => p[1]))).toBeGreaterThan(95)
  const loose: [Anchor, Anchor] = [on([0, 200, 0]), on([40, 200, 0])]
  expect(snagOf(band, loose)).toBeUndefined()
  const { path } = wrap(band, loose)
  expect(Math.abs(long(path) - band.long)).toBeLessThan(2)
  expect(Math.min(...path.map((p) => p[1]))).toBeLessThan(160)
  expect(snagOf(band, [on([0, 100, 0]), on([300, 100, 0])])).toBe('far')
  expect(snagOf(band, [on([0, 100, 0]), on([10, 100, 100])])).toBe('askew')
  // Between two pins that point different ways it twists, and stays in one piece.
  const twisted = wrap(band, [on([0, 100, 0]), on([120, 100, 0], [0, 1, 0])])
  expect(twisted.path.flat().every(Number.isFinite) && twisted.sides.flat().every(Number.isFinite)).toBe(true)
  for (const [i, side] of twisted.sides.entries()) expect(dot(side, twisted.sides.at(i - 1)!)).toBeGreaterThan(0.9)
})

test('a standoff takes a band on each layer between its pins', () => {
  const library = shapes()
  expect(loopAnchors(library.get(STANDOFF)!, 'band').map((a) => Number(a!.at[2].toFixed(3)))).toEqual([-28.575, 3.175, -22.225, -15.875, -9.525, -3.175])
  expect(loopAnchors(library.get(PIN)!, 'band')).toHaveLength(2)
  expect(loopAnchors(library.get(ANTENNA)!, 'band')).toHaveLength(2) // two pins side by side aren't a standoff
  expect(loopAnchors(library.get(STANDOFF)!, 'belt')).toEqual([])
})

test('a Rubber Band Anchor holds a band in the bottom of its slot, and lets go if it is pulled out of it', () => {
  const [hook] = loopAnchors({ ...shape('228-2500-157') }, 'band') as Anchor[]
  const at = (x: number, y: number): [Anchor, Anchor] => [hook, { at: [x, y, 0], axis: [0, 0, 1], radius: 2.1 }]
  const band = loopOf(BAND)!
  for (const [x, y] of [[120, 5], [2, -120], [90, -90]]) expect(snagOf(band, at(x, y)), `${x}, ${y}`).toBeUndefined()
  for (const [x, y] of [[-90, 90], [90, 90]]) expect(snagOf(band, at(x, y)), `${x}, ${y}`).toBe('askew')
  // The bottom of the slot is a circle of 1.6 mm around (-1.67, 8.46). The middle of the band is half its thickness above it.
  const { path } = wrap(band, at(90, -90))
  expect(Math.min(...path.map((p) => distance(p, [-1.67, 8.46, 0])))).toBeCloseTo(0.6, 0)
})

const parts = [place(1, PULLEY, [0, 100, 0]), place(2, PULLEY, [38.1, 100, 0]), place(3, PULLEY, [0, 100, 40]), place(4, PIN, [0, 200, 0]), place(5, STANDOFF, [60, 200, 0])]
const tie = (id: number, rope: string, a: [number, number], b: [number, number]): Cable => ({ id, rope, ends: [a, b].map(([part, port]) => ({ part, port })) as Cable['ends'] })
const project: Project = { ...EMPTY, parts, cables: [tie(6, BELT, [1, 0], [2, 0]), tie(7, BAND, [4, 1], [5, 5])] }

test('only what suits the first end is offered for the second', () => {
  const library = shapes()
  const open = (id: string, from: [number, number] | null, cables: Cable[] = []) =>
    openAnchors(parts, cables, from && { part: from[0], port: from[1] }, library.get(id)!, library).map((s) => `${s.part}.${s.port}`)
  expect(open(BELT, null)).toEqual(['1.0', '2.0', '3.0'])
  expect(open(BELT, [1, 0])).toEqual(['2.0'])
  expect(open(BELT, null, project.cables)).toEqual(['3.0'])
  expect(open(BAND, null)).toEqual(['4.0', '4.1', '5.0', '5.1', '5.2', '5.3', '5.4', '5.5'])
  expect(open(BAND, [4, 1], project.cables)).toEqual(['5.0', '5.1', '5.2', '5.3', '5.4']) // not the other end of the same pin
})

test('belts and bands are drawn, follow their parts, are listed, checked and saved', () => {
  const library = shapes()
  const laid = layCables(project.cables, parts, parts, library)
  expect(laid.map((p) => p.id)).toEqual([6, 7])
  for (const { part } of laid) {
    const { positions, normals, indices, colors } = library.get(part)!
    expect([...positions, ...normals].every(Number.isFinite)).toBe(true)
    expect(Math.max(...indices)).toBe(positions.length / 3 - 1)
    expect(colors).toEqual([{ start: 0, count: indices.length, color: [1, 0, 0] }])
    // Closed: every edge is shared by two triangles.
    const edges = new Map<string, number>()
    for (let i = 0; i < indices.length; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) {
      const key = [indices[i + a], indices[i + b]].sort((x, y) => x - y).join()
      edges.set(key, (edges.get(key) ?? 0) + 1)
    }
    expect(new Set(edges.values())).toEqual(new Set([2]))
  }
  const moved = parts.map((p) => (p.id === 2 ? { ...p, position: [90, 100, 0] as Vec3 } : p))
  expect(layCables(project.cables, moved, moved, library)[0].part).not.toBe(laid[0].part)
  expect(fitCables(project.cables, parts, library).get(6)!.snag).toBeUndefined()
  expect(fitCables(project.cables, moved, library).get(6)!.snag).toBe('far')
  expect(asParts(project.cables!, new Map()).map((p) => p.part)).toEqual([BELT, BAND])
  expect(parseProject(JSON.stringify(project))).toEqual(project)
  expect(anchorAt(parts[4], 6, BAND, library)).toBeNull()
})
