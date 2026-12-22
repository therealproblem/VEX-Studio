import occtimportjs from 'occt-import-js'
import { findHoles, type Hole, type Vec3 } from '../../src/core/holes.ts'
import type { Part } from '../../src/core/part.ts'

const occt = await occtimportjs()
const GREY: Vec3 = [0.6, 0.6, 0.6]

/** Turns one STEP file into a single light mesh. Every body in the file becomes part of it. */
export function convertStep(id: string, name: string, step: Uint8Array): Part {
  const result = occt.ReadStepFile(step, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'absolute_value',
    linearDeflection: 0.1,
    angularDeflection: 0.5,
  })
  if (!result.success || !result.meshes.length) throw new Error(`${name}: not a readable STEP file`)

  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  const holes: Hole[] = []
  const colors: Part['colors'] = []
  for (const body of result.meshes) {
    const bodyNormals = body.attributes.normal?.array
    if (!bodyNormals) throw new Error(`${name}: body "${body.name}" has no normals`)
    const bodyPositions = body.attributes.position.array
    // Per body, so that lined-up holes in touching bodies stay separate.
    holes.push(...findHoles({ positions: bodyPositions, normals: bodyNormals, indices: body.index.array, faces: body.brep_faces }))
    const firstVertex = positions.length / 3
    const firstIndex = indices.length
    for (const v of bodyPositions) positions.push(v)
    for (const v of bodyNormals) normals.push(v)
    for (const i of body.index.array) indices.push(i + firstVertex)
    for (const face of body.brep_faces) {
      const color = face.color ?? body.color ?? GREY
      const start = firstIndex + face.first * 3
      const count = (face.last - face.first + 1) * 3
      const previous = colors.at(-1)
      if (previous && previous.start + previous.count === start && previous.color.join() === color.join()) previous.count += count
      else colors.push({ start, count, color })
    }
  }

  const low: Vec3 = [Infinity, Infinity, Infinity]
  const high: Vec3 = [-Infinity, -Infinity, -Infinity]
  positions.forEach((v, i) => {
    low[i % 3] = Math.min(low[i % 3], v)
    high[i % 3] = Math.max(high[i % 3], v)
  })
  const round = (v: number) => Math.round(v * 1e4) / 1e4
  return {
    id,
    name,
    size: [0, 1, 2].map((i) => round(high[i] - low[i])) as Vec3,
    holes,
    colors,
    positions: positions.map(round),
    normals: normals.map(round),
    indices,
  }
}
