import occtimportjs from 'occt-import-js'
import { alignSockets, findConnectors, type Connector } from '../../src/core/connectors.ts'
import type { Part } from '../../src/core/part.ts'
import type { Mesh } from '../../src/core/shape.ts'
import { add, anySide, times, type Vec3 } from '../../src/core/vec.ts'

export interface PartEntry {
  id: string
  name: string
  file: string
  /** For wheels: what this part joins, and the shared diameter. It sits at the part's centre. */
  wheel?: { kind: 'rim' | 'tire'; size: number }
}

type Body = Mesh & { colors: Vec3[] }

const occt = await occtimportjs()
const GREY: Vec3 = [0.6, 0.6, 0.6]

/** Reads each solid body in a STEP file, in millimetres. */
export function readStep(name: string, step: Uint8Array): Body[] {
  const result = occt.ReadStepFile(step, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'absolute_value',
    linearDeflection: 0.1,
    angularDeflection: 0.5,
  })
  if (!result.success || !result.meshes.length) throw new Error(`${name}: not a readable STEP file`)
  return result.meshes.map((body) => {
    if (!body.attributes.normal) throw new Error(`${name}: body "${body.name}" has no normals`)
    return {
      positions: body.attributes.position.array,
      normals: body.attributes.normal.array,
      indices: body.index.array,
      faces: body.brep_faces,
      colors: body.brep_faces.map((face) => face.color ?? body.color ?? GREY),
    }
  })
}

/** Turns one STEP file into a single light mesh with its snap points. */
export function convertStep({ id, name, wheel }: PartEntry, step: Uint8Array): Part {
  const bodies = readStep(name, step)
  const whole: Mesh = { positions: [], normals: [], indices: [], faces: [] }
  const colors: Part['colors'] = []
  for (const body of bodies) {
    const firstVertex = whole.positions.length / 3
    const firstTriangle = whole.indices.length / 3
    for (const v of body.positions) whole.positions.push(v)
    for (const v of body.normals) whole.normals.push(v)
    for (const i of body.indices) whole.indices.push(i + firstVertex)
    body.faces.forEach((face, i) => {
      const start = (firstTriangle + face.first) * 3
      const count = (face.last - face.first + 1) * 3
      const previous = colors.at(-1)
      if (previous && previous.start + previous.count === start && previous.color.join() === body.colors[i].join()) previous.count += count
      else colors.push({ start, count, color: body.colors[i] })
    })
  }

  const low: Vec3 = [Infinity, Infinity, Infinity]
  const high: Vec3 = [-Infinity, -Infinity, -Infinity]
  whole.positions.forEach((v, i) => {
    low[i % 3] = Math.min(low[i % 3], v)
    high[i % 3] = Math.max(high[i % 3], v)
  })

  // Per body, so that lined-up holes in touching bodies stay separate.
  const connectors = alignSockets(bodies.flatMap((body) => findConnectors(body, whole)))
  if (wheel) {
    const size = add(high, low, -1)
    const dir = size.map((v) => (v === Math.min(...size) ? 1 : 0)) as Vec3
    connectors.push({ ...wheel, at: times(add(low, high), 0.5), dir, side: anySide(dir), through: true })
  }

  const round = (v: number) => Math.round(v * 1e4) / 1e4 + 0
  const tidy = (v: Vec3) => v.map(round) as Vec3
  return {
    id,
    name,
    box: [tidy(low), tidy(high)],
    // Sorted so that stepping through a beam's holes runs along the beam.
    connectors: connectors
      .map((c): Connector => ({ ...c, at: tidy(c.at), dir: tidy(c.dir), side: tidy(c.side) }))
      .sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2]),
    colors,
    positions: whole.positions.map(round),
    normals: whole.normals.map(round),
    indices: whole.indices,
  }
}
