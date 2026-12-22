import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import type { Connector } from '../../src/core/connectors.ts'
import type { Part } from '../../src/core/part.ts'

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

test.skipIf(!existsSync(folder))('every converted part has usable snap points or is known to have none', () => {
  const without = readdirSync(folder)
    .filter((f) => f !== 'index.json')
    .map((f) => load(f.replace('.json', '')))
    .filter((p) => !p.connectors.length)
    .map((p) => p.name)
  expect(without.sort()).toEqual(['900 MHz Radio', 'Robot Battery'])
})
