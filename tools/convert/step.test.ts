import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { findHoles, findWalls } from '../../src/core/shape.ts'
import { convertStep, readStep } from './step.ts'

const fixture = (path: string) => readFileSync(`node_modules/occt-import-js/test/testfiles/${path}`)

test.each(['mm', 'in', 'm'])('a cube drawn in %s comes out in millimetres', (unit) => {
  const { box } = convertStep({ id: 'cube', name: 'Cube', file: '' }, fixture(`cube-units/cube-${unit}.step`))
  expect(box).toEqual([[0, 0, 0], [1000, 1000, 1000]])
})

test('finds the bolt holes in a real assembly', () => {
  const holes = readStep('Assembly', fixture('cax-if/as1-oc-214.stp')).flatMap((body) => findHoles(findWalls(body)))
  // Six bolts pass through the 20 mm plate, at these positions read from the bolts themselves.
  const bolts = [[25, 75], [47.5, 62.01], [47.5, 87.99], [155, 75], [132.5, 87.99], [132.5, 62.01]]
  for (const [x, y] of bolts) {
    const plateHole = holes.filter(
      (h) => Math.abs(h.axis[2]) > 0.999 && Math.hypot(h.center[0] - x, h.center[1] - y) < 0.01 && Math.abs(h.center[2] - 10) < 0.01,
    )
    expect(plateHole).toHaveLength(1)
    expect(plateHole[0].depth).toBeCloseTo(20)
  }
})

test('rejects a file that is not STEP', () => {
  expect(() => readStep('Broken', new TextEncoder().encode('nope'))).toThrow('Broken')
})
