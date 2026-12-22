import type { Hole, Mesh, Vec3 } from './holes.ts'

/** A converted part, as stored in vex-cad/parts/<id>.json. Lengths are millimetres. */
export interface Part extends Omit<Mesh, 'faces'> {
  id: string
  name: string
  /** Width, height and depth of the box around the part. */
  size: Vec3
  holes: Hole[]
  /** Stretches of `indices` that share a CAD colour (0-1 RGB). */
  colors: { start: number; count: number; color: Vec3 }[]
}
