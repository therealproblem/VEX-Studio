import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { mirror, otherSide } from '../../src/core/mirror.ts'
import type { Part, PartListing } from '../../src/core/part.ts'
import { parseProject, type PlacedPart } from '../../src/core/project.ts'
import { findJoints, inWorld } from '../../src/core/snap.ts'
import { add, compose, distance, mean, rotate, turn, type Vec3 } from '../../src/core/vec.ts'

// The VEX files stay off git, so these checks only run where the parts have been converted.
const folder = 'vex-cad/parts'
const shapesOf = (ids: string[]) =>
  new Map([...new Set(ids.flatMap((id) => [id, otherSide(id)]))].map((id): [string, Part] => [id, JSON.parse(readFileSync(`${folder}/${id}.json`, 'utf8'))]))

/** Which of these snap points the placed part has none of its own for. */
const missing = (points: { kind: string; at: Vec3 }[], placed: PlacedPart, library: Map<string, Part>) => {
  const own = library.get(placed.part)!.connectors.map((c) => inWorld(c, placed))
  return points.filter((p) => !own.some((o) => o.kind === p.kind && distance(o.at, p.at) < 0.1))
}

describe.skipIf(!existsSync(folder))('mirroring', () => {
  test('one side of a robot gives the other side', () => {
    const { parts } = parseProject(readFileSync('src/demos/drive-base-gen1.json', 'utf8'))
    const library = shapesOf(parts.map((p) => p.part))
    const across = (p: PlacedPart) => add(p.position, rotate(p.rotation, mean(library.get(p.part)!.box)))[2]
    const [near, far] = [parts.filter((p) => across(p) > 1), parts.filter((p) => across(p) < -1)]
    const { mirrored } = mirror(near, [0, 0, 1], library)
    const found = new Set(mirrored.map((m) => far.find((p) => p.part === m.part && !missing(library.get(m.part)!.connectors.map((c) => inWorld(c, m)), p, library).length)))
    expect(found.size).toBe(48)
    expect(far.filter((p) => !found.has(p)).map((p) => p.part)).toEqual(['228-2540']) // the Robot Brain isn't quite in the middle
    expect(findJoints(mirrored, library)).toHaveLength(findJoints(near, library).length)
  })

  test('every part has a mirror image or is known to have none', () => {
    const listing: PartListing[] = JSON.parse(readFileSync(`${folder}/index.json`, 'utf8'))
    const library = shapesOf(listing.map((p) => p.id))
    const tilted = compose(turn([0, 1, 0], 1), turn([1, 0, 0], 2))
    const placed = listing.map(({ id: part }, id): PlacedPart => ({ id, part, position: [10, 20, 30], rotation: tilted, color: '#d22630' }))
    const { mirrored, odd } = mirror(placed, [1, 0, 0], library)
    for (const { part, position, rotation, ...rest } of mirrored) {
      const seen = library.get(placed[rest.id].part)!.connectors.map((c) => inWorld(c, placed[rest.id])).map(({ kind, at: [x, y, z] }) => ({ kind, at: [-x, y, z] as Vec3 }))
      expect(missing(seen, { part, position, rotation, ...rest }, library), part).toEqual([])
      expect(rest.color).toBe('#d22630')
    }
    expect(mirrored.filter((p) => p.part !== placed[p.id].part)).toHaveLength(28) // left ones for right ones and the other way around
    expect(odd.map((p) => library.get(p.part)!.name)).toEqual([
      '3-Way Perpendicular 1x2 Plate',
      'Robot Brain',
      'Smart Cable',
      'Pneumatic Control Unit',
      'Worm Gear',
      '25mm Half Tube 60 Degree Turn Small',
      '1.5x Pitch Screw Segment (CW)',
      '3x Pitch 6-Blade Fan (CCW)',
      '4x Pitch 6-Blade Fan (CCW)',
      'Airplane Nose Hook',
      'Propeller Clutch (CCW)',
      'Zip Flyer Propeller (CCW)',
    ])
  }, 30_000)
})
