import { readFileSync } from 'node:fs'
import type { PlacedPart, Project } from '../src/core/project.ts'
import type { Quat, Vec3 } from '../src/core/vec.ts'

const PITCH = 12.7
const HALF = Math.SQRT1_2
const FLAT_ALONG_X: Quat = [HALF, 0, 0, HALF]
const FLAT_ALONG_Z: Quat = [-0.5, 0.5, 0.5, 0.5]
const UPRIGHT: Quat = [-HALF, 0, 0, HALF]
const [BEAM, PIN, SHORT_STANDOFF, LONG_STANDOFF] = ['228-2500-026', '228-2500-060', '228-2500-067', '228-2500-070']

/**
 * A robot for speed tests, all in one piece: the drivetrain with floors of crossed beams above it, held apart by
 * standoffs. 12 floors make 2,019 parts in about 31 x 31 x 55 cm.
 */
export function bigRobot(floors = 12): Project {
  const drivetrain: Project = JSON.parse(readFileSync(new URL('../e2e/drivetrain.json', import.meta.url), 'utf8'))
  const parts: PlacedPart[] = [...drivetrain.parts]
  const put = (part: string, position: Vec3, rotation: Quat, color?: string) =>
    parts.push({ id: parts.length + 1, part, position: position.map((v) => Math.round(v * 1e4) / 1e4) as Vec3, rotation, ...(color && { color }) })
  // Holes are numbered 0 to 23 both ways, around the middle beam of the drivetrain.
  const x = (i: number) => 69.85 + (i - 11.5) * PITCH
  const z = (j: number) => -92.075 + (j - 11.5) * PITCH

  const deck = 41.12 + PITCH / 4 // the top of the middle beam
  for (const i of [11, 12]) for (const j of [9, 10, 13, 14]) put(LONG_STANDOFF, [x(i), deck + 4 * PITCH, z(j)], UPRIGHT)
  for (let floor = 0; floor < floors; floor++) {
    const bottom = deck + 4 * PITCH + floor * 3 * PITCH
    const color = [undefined, '#d22630', '#0077c8'][floor % 3]
    for (let row = 0; row < 6; row++)
      for (const half of [6, 18]) {
        put(BEAM, [x(half - 0.5), bottom + PITCH / 4, z(row * 4 + 1.5)], FLAT_ALONG_X, color)
        put(BEAM, [x(row * 4 + 1.5), bottom + (PITCH * 3) / 4, z(half - 0.5)], FLAT_ALONG_Z, color)
      }
    for (let a = 0; a < 6; a++)
      for (let b = 0; b < 6; b++) {
        const [i, j] = [a * 4 + 1, b * 4 + 1]
        for (const [di, dj] of [[0, 0], [1, 0], [0, 1]]) put(PIN, [x(i + di), bottom + PITCH / 2, z(j + dj)], UPRIGHT)
        if (floor < floors - 1) put(SHORT_STANDOFF, [x(i + 1), bottom + 3 * PITCH, z(j + 1)], UPRIGHT)
      }
  }
  return { ...drivetrain, parts }
}
