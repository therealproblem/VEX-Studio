import { existsSync, readFileSync } from 'node:fs'
import { Color } from 'three'
import { expect, test } from 'vitest'
import { massOf } from '../../src/core/bodies.ts'
import type { Connector } from '../../src/core/connectors.ts'
import type { Part, PartListing } from '../../src/core/part.ts'
import { canJoin, findJoints, join, joinedTo } from '../../src/core/snap.ts'
import { add, distance, rotate, turn, type Vec3 } from '../../src/core/vec.ts'

// The VEX files stay off git, so these checks only run where the parts have been converted.
const folder = 'vex-cad/parts'
const load = (id: string): Part => JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))
const at = (part: Part, kind: Connector['kind'], axis: number) =>
  part.connectors.filter((c) => c.kind === kind).map((c) => Number(c.at[axis].toFixed(1))).sort((a, b) => a - b)

test.skipIf(!existsSync(folder))('snap points on real parts match their shape', () => {
  expect(load('228-2500-003').connectors).toHaveLength(5) // 1x4 beam: four holes and one in the middle
  expect(load('228-2500-026').connectors).toHaveLength(35) // 2x12 beam: 24 holes and 11 between them
  expect(at(load('228-2500-060'), 'pin', 2)).toEqual([-3.2, 3.2]) // 1x1 pin: one layer each side
  expect(at(load('228-2500-061'), 'pin', 2)).toEqual([-9.5, -3.2, 3.2]) // 1x2 pin: one layer, then two
  expect(at(load('228-2500-067'), 'pin', 2)).toEqual([-28.6, 3.2]) // standoff: a pin at each end
  expect(at(load('228-2500-2238'), 'shaft', 2)).toHaveLength(9)

  const motor = load('228-2560')
  expect(at(motor, 'hole', 1)).toEqual(Array(11).fill(-3)) // -3.05, half a beam below its face
  expect(at(motor, 'socket', 1)).toEqual([-3]) // on the same layer, so shafts line up with beams
  expect(motor.connectors.every((c) => !c.through && c.dir[1] === 1)).toBe(true)
})

test.skipIf(!existsSync(folder))('parts the finder cannot read get their snap points from parts.json', () => {
  expect(at(load('228-2500-2260'), 'pin', 2)).toEqual([-3.2, 3.2]) // weak 1x1 pin, like the ordinary one
  expect(at(load('228-2500-097'), 'pin', 2)).toEqual([-9.5, -3.2, 3.2]) // 0x3 idler pin
  // This weak corner connector is drawn one hole to the side of the ordinary one, so its own holes show if the shift is right.
  const [weak, own] = [load('228-2500-2295'), load('228-2500-134')]
  expect(at(weak, 'pin', 0)).toHaveLength(2)
  for (const x of at(weak, 'hole', 0)) expect(x).toBeGreaterThan(weak.box[0][0])
  for (const x of at(weak, 'pin', 0)) expect(x).toBeLessThan(weak.box[1][0])
  expect(at(weak, 'hole', 1)).toEqual(at(own, 'hole', 1))
  const [hub, tire] = [load('228-2500-1950'), load('228-2500-1951')].map((p) => p.connectors.find((c) => c.size)!)
  expect(canJoin(hub, tire)).toBe(true)
})

test.skipIf(!existsSync(folder))('pneumatic parts join the rest of the kit', () => {
  expect(at(load('228-7723-000'), 'hole', 2)).toEqual([0, 0, 50.8, 50.8]) // cylinder: two layers at each end, four pitches apart
  expect(at(load('228-7724-000'), 'hole', 2)).toEqual([0, 0, 76.2, 76.2])
  expect(at(load('228-7721-000'), 'pin', 2)).toEqual([-12.7, 12.7]) // air tank: two pins, two pitches apart
  for (const id of ['228-7726-001', '228-7726-002']) expect(at(load(id), 'pin', 1)).toEqual([-6.3]) // fittings: one pin below
})

test.skipIf(!existsSync(folder))('sheets, balls, twist locks and other odd parts go where they do in real life', () => {
  const ids = { pin: '060', beam: '003', sheet: '2711', gear: '215', washer: '243', inner: '225', outer: '226', ball: '1660', link: '1664', shaft: '2234', collar: '168', rack: '1473', antenna: '320' }
  const library = new Map(Object.values(ids).map((id) => [`228-2500-${id}`, load(`228-2500-${id}`)]))
  /** Joins snap point `own` of one part to `target` of another at the origin. Returns both and how many joints that makes. */
  const attach = (part: keyof typeof ids, own: (c: Connector) => boolean, to: keyof typeof ids, target: (c: Connector) => boolean, spin = 0) => {
    const [a, b] = [part, to].map((name) => `228-2500-${ids[name]}`)
    const still = { position: [0, 0, 0] as Vec3, rotation: turn([0, 0, 1], 0) }
    const pose = join(library.get(a)!.connectors.find(own)!, still, library.get(b)!.connectors.find(target)!, { view: [0, -1, 0], flip: false, spin })
    const parts = [{ id: 1, part: b, ...still }, { id: 2, part: a, ...pose }]
    return { pose, joints: findJoints(parts, library).length }
  }
  const near = (at: Vec3) => (c: Connector) => distance(c.at, at) < 0.2

  // A sheet lies against the flange of the pin, on either side of it.
  const [above, below] = [3.175, -3.175].map((z) => attach('sheet', (c) => c.kind === 'hole', 'pin', near([0, 0, z])))
  for (const { pose, joints } of [above, below]) {
    const [low, high] = [0, 0.254].map((y) => add(pose.position, rotate(pose.rotation, [0, y, 0]))[2]).sort((a, b) => a - b)
    expect([low, high].map((z) => Math.abs(z) < 0.26)).toEqual([true, true])
    expect(joints).toBe(2) // the pin holds it with both ends
  }
  // All three pegs of the washer sit in the gear.
  expect(attach('washer', near([0, 0, 2.32]), 'gear', near([0, 25.4, 0]), Math.PI / 2).joints).toBe(3)
  // The outer collar goes over the free end of the inner one, clear of its plate.
  const twist = attach('outer', (c) => c.kind === 'tire', 'inner', (c) => c.kind === 'rim')
  expect(twist.joints).toBe(1)
  const top = Math.max(...[-4.375, 4.375].map((z) => add(twist.pose.position, rotate(twist.pose.rotation, [0, 0, z]))[1]))
  expect(top).toBeCloseTo(6.925)
  expect(rotate(twist.pose.rotation, [0, 0, 1])[1]).toBeCloseTo(1)
  expect(attach('link', (c) => c.kind === 'tire', 'ball', (c) => c.kind === 'rim').joints).toBe(1)
  expect(attach('collar', (c) => c.kind === 'socket', 'shaft', (c) => c.kind === 'shaft').joints).toBe(1)
  expect(attach('rack', (c) => c.kind === 'pin', 'beam', (c) => c.kind === 'hole').joints).toBeGreaterThan(0)
  expect(attach('antenna', (c) => c.kind === 'pin', 'beam', (c) => c.kind === 'hole').joints).toBeGreaterThan(0)
})

test.skipIf(!existsSync(folder))('chain and tread links hinged together are one piece', () => {
  const [chain, tread] = ['228-2500-230', '228-2500-231']
  const library = new Map([chain, tread].map((id) => [id, load(id)]))
  const link = (id: number, part: string, z: number, angle = 0) => ({ id, part, position: [0, 0, z] as Vec3, rotation: turn([1, 0, 0], angle) })
  // Each link's bar sits in the eyes of the next. The last one is bent around the hinge, and the loose one is a link away.
  const parts = [link(1, chain, 0), link(2, chain, 6.35), link(3, tread, 12.7), link(4, chain, -6.35, 0.7), link(5, chain, 25.4)]
  expect([...joinedTo([1], findJoints(parts, library))].sort()).toEqual([1, 2, 3, 4])
})

test.skipIf(!existsSync(folder))('sensors and the brain have the colours of the real ones, not the plain grey of their CAD', () => {
  const shades = (id: string) => [...new Set(load(id).colors.map(({ color }) => `#${new Color(...color).getHexString()}`))].sort()
  expect(shades('228-2540')).toEqual(['#25282a', '#54585a', '#898d8d', '#949c94', '#c7c9c7', '#ffffff'])
  expect(shades('228-2677')).toEqual(['#54585a', '#898d8d'])
  expect(shades('228-3010')).toEqual(['#54585a', '#898d8d', '#ffffff'])
  for (const id of ['228-3011', '228-3012']) expect(shades(id)).toEqual(['#25282a', '#54585a', '#898d8d', '#c7c9c7'])
  expect(shades('228-3014')).toEqual(['#54585a', '#898d8d', '#c7c9c7'])
})

test.skipIf(!existsSync(folder))('parts weigh together what VEX says their packs do', () => {
  const packs: [name: string, pounds: number, parts: Record<string, number>][] = [
    ['1x Beam Base Pack', 0.27, { '002': 2, '003': 6, '005': 6, '007': 8, '009': 6, '011': 4 }],
    ['Wheel Base Pack', 0.3, { 1208: 4, 209: 4 }],
    ['Wheel Add-On Kit', 0.93, { 1208: 6, 1211: 4, 164: 4, 207: 4, 210: 4, 209: 4, 212: 4 }],
    ['Rubber Tread & Balloon Tire Pack', 0.87, { 1925: 4, 1950: 6, 1953: 6, 1951: 2, 1954: 2, 1958: 2, '1960-1950': 2, '1961-1950': 2 }],
  ]
  for (const [name, pounds, parts] of packs) {
    const grams = Object.entries(parts).reduce((sum, [id, count]) => sum + count * massOf(load(`228-2500-${id}`)), 0)
    expect(Math.abs(grams / (pounds * 453.6) - 1), name).toBeLessThan(0.02)
  }
})

test.skipIf(!existsSync(folder))('every converted part has usable snap points or is known to have none', () => {
  const listing: PartListing[] = JSON.parse(readFileSync(`${folder}/index.json`, 'utf8'))
  const without = listing.filter(({ id }) => !load(id).connectors.length).map((p) => p.name)
  expect(without).toEqual([
    '900 MHz Radio',
    'Controller',
    'Robot Battery',
    'Smart Cable',
    '2x30 mm Square Silicone Belt',
    '2x30mm Rubber Belt',
    '2x40mm Rubber Belt',
    '2x50mm Rubber Belt',
    '2x60mm Rubber Belt',
    'Silicone Rubber Band #32',
    'Silicone Rubber Band #64',
    'Silicone Rubber Band #117B',
    'Silicone Rubber Band Thin #64 (Use 468)',
    'Large Spring Dart',
  ])
}, 30_000)
