import type { Part } from './part.ts'
import type { PlacedPart } from './project.ts'
import { findJoints } from './snap.ts'
import { add, compose, cross, distance, dot, inverse, least, rotate, times, type Vec3 } from './vec.ts'

const PREFIX = 'stretched '
/** How many times its length a tire can be stretched to. Judged by feel. Around more than that it stays round. */
const STRETCH = 1.5

/** A spot as a tire's hole sees it: across the hole both ways. */
type Flat = [number, number]

/** The corners of the smallest outline without dents around these spots, anticlockwise. */
function outlineOf(spots: Flat[]): Flat[] {
  const sorted = spots.toSorted((a, b) => a[0] - b[0] || a[1] - b[1])
  const bends = (o: Flat, a: Flat, b: Flat) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const half = (row: Flat[]) => {
    const kept: Flat[] = []
    for (const spot of row) {
      while (kept.length > 1 && bends(kept.at(-2)!, kept.at(-1)!, spot) <= 0) kept.pop()
      kept.push(spot)
    }
    return kept.slice(0, -1)
  }
  return [...half(sorted), ...half(sorted.toReversed())]
}
const lengthAround = (corners: Flat[]) => corners.reduce((sum, [x, y], i) => sum + Math.hypot(x - corners.at(i - 1)![0], y - corners.at(i - 1)![1]), 0)

/** A tire that is on no wheel and is stretched around other parts. */
export interface Stretched {
  /** Its shape as it is stretched, in the library. */
  part: string
  /** The parts that go through its hole. */
  around: number[]
  /** The way along its hole. */
  axis: Vec3
  /** Whether it could be stretched around these parts as well, as far as they lie ahead of it along `axis` (1) or against it (-1). */
  fits(more: PlacedPart[], ahead: number): boolean
}

/**
 * Each tire that is on no wheel and is stretched around the parts that go through its hole. Their shapes as they are stretched
 * go in the library.
 * shortcut: only the corners of those parts count, so a long smooth part isn't felt where a tire goes around it, and the rubber
 * stays as thick as it is. Upgrade by cutting their triangles at the tire's sides, and by thinning rubber as it gets longer.
 * shortcut: a shape stays in the library once it is made, and a tire that slides across parts takes a few dozen on its way. Upgrade
 * by dropping those that no part has any more, as the shapes of cables are.
 */
export function findStretched(parts: PlacedPart[], library: Map<string, Part>): Map<number, Stretched> {
  const stretched = new Map<number, Stretched>()
  const seatOf = (p: PlacedPart) => {
    const [seat, more] = library.get(p.part)?.connectors ?? []
    return seat?.kind === 'tire' && seat.through && seat.size && !more && !p.part.startsWith(PREFIX) ? seat : null
  }
  if (!parts.some(seatOf)) return stretched
  /** The middle of each part and how far it reaches from there at most. */
  const balls = parts.flatMap((p) => {
    const box = library.get(p.part)?.box
    return box ? [{ p, at: add(p.position, rotate(p.rotation, times(add(...box), 0.5))), reach: distance(...box) / 2 }] : []
  })
  for (const tire of parts) {
    const seat = seatOf(tire)
    if (!seat) continue
    const [own, ball] = [library.get(tire.part)!, balls.find(({ p }) => p === tire)!]
    const near = balls.filter(({ p, at, reach }) => p !== tire && distance(at, ball.at) < reach + ball.reach).map(({ p }) => p)
    if (findJoints([tire, ...near], library).some(({ male, female }) => male[0] === tire.id || female[0] === tire.id)) continue

    const across = cross(seat.dir, seat.side)
    /** A direction of the tire's own as its hole sees it: across the hole both ways, and along it. */
    const seen = (way: Vec3): Vec3 => [dot(way, seat.side), dot(way, across), dot(way, seat.dir)]
    const hole = seat.size! / 2
    const half = Math.max(...own.box.map((corner) => Math.abs(seen(add(corner, seat.at, -1))[2])))
    const back = inverse(tire.rotation)
    /** The corners of a part that lie between two heights along the hole, as the hole sees them. */
    const spotsOf = (q: PlacedPart, from: number, to: number) => {
      const [turned, moved] = [compose(back, q.rotation), add(rotate(back, add(q.position, tire.position, -1)), seat.at, -1)]
      const { positions } = library.get(q.part)!
      const between: Flat[] = []
      for (let i = 0; i < positions.length; i += 3) {
        const [x, y, z] = seen(add(rotate(turned, [positions[i], positions[i + 1], positions[i + 2]]), moved))
        if (z >= from && z <= to) between.push([Math.round(x * 100) / 100, Math.round(y * 100) / 100])
      }
      return between
    }
    const wrapped = near.map((q) => ({ id: q.id, spots: spotsOf(q, -half, half) })).filter(({ spots }) => spots.some(([x, y]) => Math.hypot(x, y) < hole))
    const corners = outlineOf(wrapped.flatMap(({ spots }) => spots))
    if (corners.length < 3) continue
    /** Each side of the outline: where it starts, where it goes, and the angle of the way out of the outline there. */
    const sides = corners.map((from, i) => {
      const to = corners[(i + 1) % corners.length]
      const along: Flat = [to[0] - from[0], to[1] - from[1]]
      return { from, along, long: Math.hypot(...along), out: Math.atan2(-along[0], along[1]) }
    })
    const [around, limit] = [lengthAround(corners), STRETCH * 2 * Math.PI * hole]
    if (around <= 2 * Math.PI * hole || around > limit) continue

    const key = `${PREFIX}${tire.part} ${corners.join(' ')}`
    if (!library.has(key)) {
      const spots = Array.from({ length: own.positions.length / 3 }, (_, i) => seen(add([own.positions[i * 3], own.positions[i * 3 + 1], own.positions[i * 3 + 2]], seat.at, -1)))
      const thick = spots.reduce((most, [x, y]) => Math.max(most, Math.hypot(x, y)), hole) - hole
      // The rubber's inner side runs along each side of the outline and turns at each corner. A corner counts for as long as the
      // middle of the rubber is around it, so the tread stays even.
      const whole = around + Math.PI * thick
      /** Where the inner side is after this much of the way around, and the angle of the way out there. */
      const spotAt = (gone: number): { at: Flat; out: number } => {
        for (const [i, side] of sides.entries()) {
          const before = sides.at(i - 1)!
          const turn = least(side.out - before.out)
          const corner = (turn * thick) / 2
          if (gone < corner) return { at: side.from, out: before.out + (gone / corner) * turn }
          gone -= corner
          if (gone < side.long) return { at: [side.from[0] + (side.along[0] * gone) / side.long, side.from[1] + (side.along[1] * gone) / side.long], out: side.out }
          gone -= side.long
        }
        return { at: sides[0].from, out: sides.at(-1)!.out }
      }
      const placed = (x: number, y: number, z: number) => add(add(times(seat.side, x), across, y), seat.dir, z)
      const positions: number[] = []
      const normals: number[] = []
      spots.forEach(([x, y, z], i) => {
        const angle = Math.atan2(y, x)
        // The way around starts where the way out of the outline is the same as out of the round tire.
        const share = ((((angle - sides.at(-1)!.out) / (2 * Math.PI)) % 1) + 1) % 1
        const { at, out } = spotAt(whole * share)
        const far = Math.hypot(x, y) - hole
        positions.push(...add(placed(at[0] + Math.cos(out) * far, at[1] + Math.sin(out) * far, z), seat.at))
        // What faced out of the round tire at this angle faces out of the outline now.
        const [nx, ny, nz] = seen([own.normals[i * 3], own.normals[i * 3 + 1], own.normals[i * 3 + 2]])
        const [cos, sin] = [Math.cos(out - angle), Math.sin(out - angle)]
        normals.push(...placed(nx * cos - ny * sin, nx * sin + ny * cos, nz))
      })
      const box = [Math.min, Math.max].map((most) => [0, 1, 2].map((k) => positions.reduce((found, v, i) => (i % 3 === k ? most(found, v) : found), positions[k])) as Vec3) as [Vec3, Vec3]
      library.set(key, { ...own, positions, normals, box })
    }
    const fits = (more: PlacedPart[], ahead: number) => lengthAround(outlineOf([...corners, ...more.flatMap((q) => (ahead > 0 ? spotsOf(q, -half, Infinity) : spotsOf(q, -Infinity, half)))])) <= limit
    stretched.set(tire.id, { part: key, around: wrapped.map(({ id }) => id), axis: rotate(tire.rotation, seat.dir), fits })
  }
  return stretched
}

/** The same parts, but each tire that is stretched around others has the shape of that. */
export const stretchTires = (parts: PlacedPart[], library: Map<string, Part>, found = findStretched(parts, library)): PlacedPart[] =>
  found.size ? parts.map((p) => (found.has(p.id) ? { ...p, part: found.get(p.id)!.part } : p)) : parts
