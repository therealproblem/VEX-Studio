import { expect, test } from 'vitest'
import { findHoles, gridError, type Mesh, type Vec3 } from './holes.ts'

const emptyMesh = (): Mesh => ({ positions: [], normals: [], indices: [], faces: [] })

/** Adds part of a cylinder wall along z. `inward` makes it a hole, otherwise a peg. */
function addWall(mesh: Mesh, center: Vec3, radius: number, depth: number, start: number, sweep: number, inward = true) {
  const steps = Math.ceil(sweep / 20)
  const first = mesh.indices.length / 3
  for (let s = 0; s < steps; s++) {
    const base = mesh.positions.length / 3
    for (const degrees of [start + (s * sweep) / steps, start + ((s + 1) * sweep) / steps]) {
      const [x, y] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)]
      for (const z of [-depth / 2, depth / 2]) {
        mesh.positions.push(center[0] + x * radius, center[1] + y * radius, center[2] + z)
        mesh.normals.push(...(inward ? [-x, -y, 0] : [x, y, 0]))
      }
    }
    mesh.indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
  }
  mesh.faces.push({ first, last: mesh.indices.length / 3 - 1 })
}

test('joins two half walls into one hole and measures it', () => {
  const mesh = emptyMesh()
  addWall(mesh, [12, -7, 3], 2.1, 6, 33, 180)
  addWall(mesh, [12, -7, 3], 2.1, 6, 213, 180)
  const holes = findHoles(mesh)
  expect(holes).toHaveLength(1)
  expect(holes[0].radius).toBeCloseTo(2.1)
  expect(holes[0].depth).toBeCloseTo(6)
  holes[0].center.forEach((v, i) => expect(v).toBeCloseTo([12, -7, 3][i]))
})

test('ignores pegs, rounded inside corners and flat faces', () => {
  const mesh = emptyMesh()
  addWall(mesh, [0, 0, 0], 2, 6, 0, 360, false)
  addWall(mesh, [20, 0, 0], 2, 6, 0, 90)
  mesh.positions.push(0, 0, 0, 1, 0, 0, 0, 1, 0)
  mesh.normals.push(0, 0, 1, 0, 0, 1, 0, 0, 1)
  const v = mesh.positions.length / 3
  mesh.indices.push(v - 3, v - 2, v - 1)
  mesh.faces.push({ first: mesh.indices.length / 3 - 1, last: mesh.indices.length / 3 - 1 })
  expect(findHoles(mesh)).toEqual([])
})

test('keeps holes in two separate walls apart even when they line up', () => {
  const mesh = emptyMesh()
  addWall(mesh, [0, 0, 0], 2, 3, 0, 360)
  addWall(mesh, [0, 0, 20], 2, 3, 0, 360)
  expect(findHoles(mesh)).toHaveLength(2)
})

test('grid error is zero on the half-pitch grid and measures holes that miss it', () => {
  const mesh = emptyMesh()
  for (const [x, y] of [[0, 0], [12.7, 0], [6.35, 6.35]]) addWall(mesh, [x + 1, y + 2, 0], 2.1, 6, 0, 360)
  expect(gridError(findHoles(mesh))).toBeCloseTo(0)
  addWall(mesh, [26.4, 2, 0], 2.1, 6, 0, 360) // one pitch would be 25.4 + 1
  expect(gridError(findHoles(mesh))).toBeCloseTo(0)
  addWall(mesh, [40, 2, 0], 2.1, 6, 0, 360) // 0.9 mm past 38.1 + 1
  expect(gridError(findHoles(mesh))).toBeCloseTo(0.9)
  expect(gridError([])).toBeNull()
})

test('grid error ignores round holes that are not for pins', () => {
  const mesh = emptyMesh()
  for (const x of [0, 12.7]) addWall(mesh, [x, 0, 0], 2.1, 6, 0, 360)
  for (const x of [3, 20]) addWall(mesh, [x, 0, 0], 6.75, 6, 0, 360)
  expect(gridError(findHoles(mesh))).toBeCloseTo(0)
})
