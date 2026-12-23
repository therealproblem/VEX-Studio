import { expect, test } from 'vitest'
import { kitColor } from './colors.ts'

test.each([
  ['1x12 Beam', '#a7a8a9'],
  ['2x12 Beam', '#898d8d'],
  ['3x3 30 Degree Angle Beam', '#ff671f'],
  ['3x3 45 Degree Angle Beam', '#0077c8'],
  ['3x3 60 Degreee Angle Beam', '#97d700'], // spelled this way in the CAD
  ['3x5 Right Angle Beam', '#0077c8'],
  ['1x6 (3-4-5 Triangle) Diagonal Offset Truss Beam', '#a7a8a9'],
  ['2x1x1 Landing Gear Beam', '#a7a8a9'],
  ['4x8 Plate', '#54585a'],
  ['1x1 Connector Pin', '#0077c8'],
  ['1x1 Idler Pin', '#ff671f'],
  ['0x2 Idler Pin', '#97d700'],
  ['4x Pitch Standoff', '#25282a'],
  ['Mini Standoff Connector', '#0077c8'],
  ['2x Wide, 2x2 Corner Connector', '#d9d9d6'],
  ['4x Pitch Capped Shaft', '#c6c6c6'],
  ['4x Pitch Plastic Motor Shaft', '#97d700'],
  ['Tread Belt Tire for 48.5mm Hubs, 4x Pitch Apart', '#25282a'],
  ['2x7 Landing Gear Panel', '#d9d9d6'],
  ['36 Tooth Gear', '#0077c8'],
  ['16 Tooth Sprocket', '#ff671f'],
  ['Rubber Band Anchor', '#0077c8'],
  ['Air Tank', '#898d8d'],
  ['Pneumatic Pump', '#54585a'],
  ['Scarab Leg', undefined],
])('%s is %s', (name, color) => expect(kitColor(name)).toBe(color))
