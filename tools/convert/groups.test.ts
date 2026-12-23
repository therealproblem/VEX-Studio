import { expect, test } from 'vitest'
import { groupOf, sortKey } from './groups.ts'

test.each([
  ['2x1x1 Landing Gear Beam', 'Beams'],
  ['2x7 Landing Gear Panel', 'Panels and body'],
  ['0x2 Connector Pin', 'Pins'],
  ['Straight Standoff Connector', 'Standoffs'],
  ['2x Wide, 2x2 Corner Connector', 'Corner connectors'],
  ['4x Pitch Motor Shaft', 'Shafts, collars and spacers'],
  ['Smart Motor', 'Motors, sensors and brain'],
  ['2x Pitch Pneumatic Cylinder', 'Pneumatics'],
  ['36 Tooth Gear', 'Gears and motion'],
  ['Scarab Leg', 'Everything else'],
])('%s is listed under %s', (name, group) => expect(groupOf(name)).toBe(group))

test('names sort by their numbers', () => {
  const names = ['1x12 Beam', '0.5x Spacer', '1x2 Beam', '0.25x Spacer', '.5x Pulley', '10x Shaft']
  expect(names.sort((a, b) => sortKey(a).localeCompare(sortKey(b)))).toEqual(['0.25x Spacer', '.5x Pulley', '0.5x Spacer', '1x2 Beam', '1x12 Beam', '10x Shaft'])
})
