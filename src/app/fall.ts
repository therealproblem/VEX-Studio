import { layAlong, layCables, waysOf } from '../core/cables.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Project } from '../core/project.ts'
import { follow } from '../core/snap.ts'
import type { Vec3 } from '../core/vec.ts'

export type Fall = Awaited<ReturnType<typeof startFall>>

/** Where the parts of a robot are, and the way each cable and rope goes between them. */
export interface Stance {
  parts: PlacedPart[]
  ways: Map<number, Vec3[]>
}

/** Lets a robot fall until it lies still, and shows it on the way. It starts as it is built, unless it stands in another way. The project itself never changes. */
export async function startFall(
  { parts: all, cables = [] }: Project,
  library: Map<string, Part>,
  show: (parts: PlacedPart[]) => void,
  onError: (error: unknown) => void,
  stance?: Stance,
) {
  const { startGravity } = await import('../core/gravity.ts') // far larger than the rest of the app, so it waits until it is used
  const { parts, ways } = stance ?? { parts: all.filter((p) => library.has(p.part)), ways: waysOf(cables, all, library) }
  const plugged = cables.filter((c) => ways.has(c.id))
  const gravity = await startGravity(parts, library, plugged.map((c) => ({ ends: [c.ends[0].part, c.ends[1].part], path: ways.get(c.id)! })))
  const drawn = plugged.map((c) => layAlong(c, ways.get(c.id)!, parts, library))
  const loops = cables.filter((c) => !ways.has(c.id)) // belts and bands stretch along with what they are on
  const indexOf = new Map(parts.map((p, i) => [p.id, i]))

  function partsNow(): PlacedPart[] {
    const now = gravity.parts()
    const paths = gravity.paths()
    const cords = plugged.map((c, k) => {
      const [path, i] = [paths[k], indexOf.get(c.ends[0].part)!]
      return path ? layAlong(c, path, now, library) : follow(drawn[k], parts[i], now[i])
    })
    return [...now, ...cords, ...layCables(loops, now, all, library)]
  }

  let frame = 0
  let last = performance.now()
  let isBroken = false
  function tick(time: number) {
    try {
      const isMoving = gravity.advance(Math.max(0, time - last) / 1000)
      last = time
      show(partsNow())
      if (isMoving) frame = requestAnimationFrame(tick)
    } catch (error) {
      isBroken = true
      onError(error)
    }
  }
  frame = requestAnimationFrame(tick)

  return {
    parts: partsNow,
    stop() {
      cancelAnimationFrame(frame)
      if (!isBroken) gravity.stop()
    },
  }
}
