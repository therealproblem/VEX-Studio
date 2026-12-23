import occtimportjs from 'occt-import-js'
import { Color } from 'three'
import { alignSockets, findConnectors, type Connector } from '../../src/core/connectors.ts'
import type { Part } from '../../src/core/part.ts'
import { HALF_PITCH, type Mesh } from '../../src/core/shape.ts'
import { add, anySide, mean, times, type Vec3 } from '../../src/core/vec.ts'
import { kitColor } from './colors.ts'

export interface PartEntry {
  id: string
  name: string
  file: string
  /**
   * For wheels, balls and twist lock collars: what this part joins, the shared diameter, and where, if that isn't the
   * part's centre. With `dir` it only goes on one way: out of the end of the rim, or out of the opening of the tire.
   */
  wheel?: { kind: 'rim' | 'tire'; size: number; at?: Vec3[]; dir?: Vec3 }
  /** Sprockets: how many. A chain link fits in each gap between two teeth. */
  teeth?: number
  /** Snap points for shapes the finder can't read. */
  connectors?: Connector[]
  /** Id of a part with the same snap points, for shapes the finder can't read. */
  like?: string
  /** Colours the CAD has wrong, as { CAD colour: kit colour }. */
  recolor?: Record<string, string>
  /** Colours for bodies by their CAD name, or only for their faces inside a box. The last match wins. */
  paint?: { color: string; body?: string; within?: [Vec3, Vec3] }[]
}

type Body = Mesh & { colors: Vec3[] }

const occt = await occtimportjs()
const PLAIN = '#cbcbcb'
/** What the CAD program gives a part that nobody painted. */
const UNPAINTED = '#cad1ee'

/** Reads each solid body in a STEP file, in millimetres. */
export function readStep(name: string, step: Uint8Array, { recolor = {}, paint = [] }: Pick<PartEntry, 'recolor' | 'paint'> = {}): Body[] {
  const result = occt.ReadStepFile(step, {
    linearUnit: 'millimeter',
    linearDeflectionType: 'absolute_value',
    linearDeflection: 0.1,
    angularDeflection: 0.5,
  })
  if (!result.success || !result.meshes.length) throw new Error(`${name}: not a readable STEP file`)
  const colorOf = (cad?: Vec3): Vec3 => {
    const shown = cad && `#${new Color(...cad).getHexString()}`
    const color = !shown || shown === UNPAINTED ? (kitColor(name) ?? PLAIN) : recolor[shown]
    return color ? (new Color(color).toArray() as Vec3) : cad!
  }
  return result.meshes.map((body) => {
    if (!body.attributes.normal) throw new Error(`${name}: body "${body.name}" has no normals`)
    const positions = body.attributes.position.array
    const indices = body.index.array
    const isInside = ({ first, last }: { first: number; last: number }, [low, high]: [Vec3, Vec3]) =>
      indices.slice(first * 3, (last + 1) * 3).every((i) => low.every((v, axis) => positions[i * 3 + axis] >= v && positions[i * 3 + axis] <= high[axis]))
    return {
      positions,
      normals: body.attributes.normal.array,
      indices,
      faces: body.brep_faces,
      colors: body.brep_faces.map((face) => {
        const painted = paint.findLast((p) => (!p.body || p.body === body.name) && (!p.within || isInside(face, p.within)))
        return painted ? (new Color(painted.color).toArray() as Vec3) : colorOf(face.color ?? body.color)
      }),
    }
  })
}

/** Turns one STEP file into a single light mesh with its snap points. */
export function convertStep({ id, name, wheel, connectors: known, recolor, paint, teeth = 0 }: PartEntry, step: Uint8Array): Part {
  const bodies = readStep(name, step, { recolor, paint })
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
  const connectors = known ? [...known] : alignSockets(bodies.flatMap((body) => findConnectors(body, whole)))
  if (wheel) {
    const size = add(high, low, -1)
    const dir = wheel.dir ?? (size.map((v) => (v === Math.min(...size) ? 1 : 0)) as Vec3)
    for (const at of wheel.at ?? [mean([low, high])])
      connectors.push({ kind: wheel.kind, size: wheel.size, at, dir, side: anySide(dir), through: !wheel.dir, ...(wheel.dir && { tip: true }) })
  }

  const gaps = Array.from({ length: teeth }, (_, i): Connector[] => {
    const turned = (2 * Math.PI * i) / teeth
    const side: Vec3 = [Math.cos(turned), Math.sin(turned), 0]
    // Chain hinges are half a pitch apart, measured straight from one gap to the next.
    const gap = { at: times(side, HALF_PITCH / 2 / Math.sin(Math.PI / teeth)), dir: [0, 0, 1] as Vec3, side, through: true, lean: Math.PI / teeth }
    return [{ kind: 'tire', size: 3.2, ...gap }, { kind: 'rim', size: 4.4, ...gap }]
  }).flat()

  const round = (v: number) => Math.round(v * 1e4) / 1e4 + 0
  const tidy = (v: Vec3) => v.map(round) as Vec3
  const tidied = (c: Connector): Connector => ({ ...c, at: tidy(c.at), dir: tidy(c.dir), side: tidy(c.side) })
  return {
    id,
    name,
    box: [tidy(low), tidy(high)],
    // Sorted so that stepping through a beam's holes runs along the beam. A sprocket's gaps come last, because the first
    // snap point is the one that lines the part up with the grid.
    connectors: [...connectors.map(tidied).sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1] || a.at[2] - b.at[2]), ...gaps.map(tidied)],
    colors,
    positions: whole.positions.map(round),
    normals: whole.normals.map(round),
    indices: whole.indices,
  }
}

/** The snap points of `twin`, moved to fit `part`. Some twins are drawn a hole or two to the side. */
export function connectorsLike(twin: Part, part: Part): Connector[] {
  const shift = add(mean(part.box), mean(twin.box), -1).map((v) => Math.round(v / HALF_PITCH) * HALF_PITCH) as Vec3
  return twin.connectors.map((c) => ({ ...c, at: add(c.at, shift) }))
}
