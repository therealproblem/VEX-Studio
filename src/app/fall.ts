import { layAlong, layCables, waysOf } from '../core/cables.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Project } from '../core/project.ts'
import { follow } from '../core/snap.ts'

export type Fall = Awaited<ReturnType<typeof startFall>>

/** Lets a robot fall until it lies still, and shows it on the way. The project itself never changes. */
export async function startFall({ parts: all, cables = [] }: Project, library: Map<string, Part>, show: (parts: PlacedPart[]) => void, onError: (error: unknown) => void) {
  const { startGravity } = await import('../core/gravity.ts') // far larger than the rest of the app, so it waits until it is used
  const parts = all.filter((p) => library.has(p.part))
  const ways = waysOf(cables, all, library)
  const plugged = cables.filter((c) => ways.has(c.id))
  const gravity = await startGravity(parts, library, plugged.map((c) => ({ ends: [c.ends[0].part, c.ends[1].part], path: ways.get(c.id)! })))
  const drawn = new Map(layCables(cables, all, all, library).map((c) => [c.id, c]))
  const loops = cables.filter((c) => !ways.has(c.id)) // belts and bands stretch along with what they are on
  const indexOf = new Map(parts.map((p, i) => [p.id, i]))

  function partsNow(): PlacedPart[] {
    const now = gravity.parts()
    const paths = gravity.paths()
    const cords = plugged.map((c, k) => {
      const [path, i] = [paths[k], indexOf.get(c.ends[0].part)!]
      return path ? layAlong(c, path, now, library) : follow(drawn.get(c.id)!, parts[i], now[i])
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
