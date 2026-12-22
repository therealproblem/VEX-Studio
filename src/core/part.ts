import type { Connector } from './connectors.ts'
import type { Mesh } from './shape.ts'
import type { Vec3 } from './vec.ts'

/** One line of vex-cad/parts/index.json: enough to list a part without loading its shape. */
export interface PartListing {
  id: string
  name: string
  /** Heading it is listed under. */
  group: string
}

/** A converted part, as stored in vex-cad/parts/<id>.json. Lengths are millimetres. */
export interface Part extends Omit<Mesh, 'faces'> {
  id: string
  name: string
  /** Lowest and highest corner of the box around the part. */
  box: [Vec3, Vec3]
  connectors: Connector[]
  /** Stretches of `indices` that share a CAD colour (0-1 RGB). */
  colors: { start: number; count: number; color: Vec3 }[]
}
