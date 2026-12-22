import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'
import { findHoles, findWalls } from '../../src/core/shape.ts'
import type { Vec3 } from '../../src/core/vec.ts'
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

test('paints a body, and then only its faces inside a box', () => {
  const paint = [{ color: '#ff0000' }, { color: '#00ff00', within: [[-1, -1, 999], [1001, 1001, 1001]] as [Vec3, Vec3] }, { color: '#0000ff', body: 'Other' }]
  const [{ faces, colors, positions, indices }] = readStep('Cube', fixture('cube-units/cube-mm.step'), { paint })
  const isTop = faces.map(({ first, last }) => indices.slice(first * 3, (last + 1) * 3).every((i) => positions[i * 3 + 2] === 1000))
  expect(isTop.filter(Boolean)).toHaveLength(1)
  expect(colors).toEqual(isTop.map((top) => (top ? [0, 1, 0] : [1, 0, 0])))
})

test('rejects a file that is not STEP', () => {
  expect(() => readStep('Broken', new TextEncoder().encode('nope'))).toThrow('Broken')
})
