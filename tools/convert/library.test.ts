import { existsSync, readFileSync } from 'node:fs'
import { Color } from 'three'
import { expect, test } from 'vitest'
import type { Connector } from '../../src/core/connectors.ts'
import type { Part, PartListing } from '../../src/core/part.ts'
import { canJoin, findJoints, joinedTo } from '../../src/core/snap.ts'
import { turn, type Vec3 } from '../../src/core/vec.ts'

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

test.skipIf(!existsSync(folder))('every converted part has usable snap points or is known to have none', () => {
  const listing: PartListing[] = JSON.parse(readFileSync(`${folder}/index.json`, 'utf8'))
  const without = listing.filter(({ id }) => !load(id).connectors.length).map((p) => p.name)
  expect(without).toEqual([
    'Outer Twist Lock Collar',
    'Rubber Shaft Collar v1',
    'Scarab Thrust Washer for 60 Tooth Gear',
    '900 MHz Radio',
    'Controller',
    'Robot Battery',
    'Smart Cable',
    '1x6 Continuous Linear Motion Rack Gear',
    '2x30 mm Square Silicone Belt',
    '2x30mm Rubber Belt',
    '2x40mm Rubber Belt',
    '2x50mm Rubber Belt',
    '2x60mm Rubber Belt',
    'Silicone Rubber Band #32',
    'Silicone Rubber Band #64',
    'Silicone Rubber Band #117B',
    'Silicone Rubber Band Thin #64 (Use 468)',
    '2x12 Plastic Sheet',
    '6x6 Plastic Sheet',
    '6x12 Plastic Sheet',
    '1x3 Ball Socket Linkage',
    '1x4 Ball Socket Linkage',
    'Ant Front Antenna',
    'Ant Rear Antenna',
    'Large Spring Dart',
  ])
}, 30_000)
