import { layAlong, layCables, waysOf } from '../core/cables.ts'
import { startMotion } from '../core/motion.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Project } from '../core/project.ts'
import { follow } from '../core/snap.ts'
import { add, distance, NO_TURN, rotate, type Vec3 } from '../core/vec.ts'
import type { Stance } from './fall.ts'

export type Play = ReturnType<typeof startPlay>

/** Lets a robot be moved by hand and by its motors, and shows it. The project itself never changes. */
export function startPlay(
  { parts: all, cables = [] }: Project,
  library: Map<string, Part>,
  show: (parts: PlacedPart[]) => void,
  onStuck: (isStuck: boolean) => void,
  onError: (error: unknown) => void,
) {
  const parts = all.filter((p) => library.has(p.part))
  const motion = startMotion(parts, cables, library)
  const ways = waysOf(cables.filter((c) => !c.rope), all, library)
  const plugged = cables.filter((c) => ways.has(c.id))
  const tied = cables.filter((c) => c.rope) // these hang or stretch between what they are on
  const indexOf = new Map(parts.map((p, i) => [p.id, i]))
  /** The parts that hold each cable, with how far along its way: its plugs, and in between what it has to pass. */
  const holds = new Map(
    plugged.map(({ id, ends, bends = [] }) => {
      const way = ways.get(id)!
      const nearest = (at: Vec3) => way.reduce((best, spot, i) => (distance(spot, at) < distance(way[best], at) ? i : best), 0)
      const passed = bends.flatMap(({ part, at }) => {
        const placed = parts[indexOf.get(part)!]
        return placed ? [{ part, i: nearest(add(placed.position, rotate(placed.rotation, at))) }] : []
      })
      return [id, [{ part: ends[0].part, i: 0 }, ...passed, { part: ends[1].part, i: way.length - 1 }]]
    }),
  )

  function stance(): Stance {
    const now = motion.parts()
    /** Where a spot would be if it moved with a part. */
    const moved = (id: number, position: Vec3) => follow({ position, rotation: NO_TURN }, parts[indexOf.get(id)!], now[indexOf.get(id)!]).position
    const cords = plugged.map((c): [number, Vec3[]] => {
      const own = holds.get(c.id)!
      const between = (spot: Vec3, i: number) => {
        const [a, b] = [own.findLast((h) => h.i <= i)!, own.find((h) => h.i > i)]
        return b ? add(moved(a.part, spot), add(moved(b.part, spot), moved(a.part, spot), -1), (i - a.i) / (b.i - a.i)) : moved(a.part, spot)
      }
      return [c.id, ways.get(c.id)!.map(between)]
    })
    return { parts: now, ways: new Map([...cords, ...waysOf(tied, now, library)]) }
  }

  function partsNow(): PlacedPart[] {
    const { parts: now, ways } = stance()
    const cords = cables.filter((c) => ways.has(c.id)).map((c) => layAlong(c, ways.get(c.id)!, now, library))
    return [...now, ...cords, ...layCables(tied.filter((c) => !ways.has(c.id)), now, all, library)]
  }

  let hold: { id: number; at: Vec3; to: Vec3 } | null = null
  /** Whether the part under the pointer is held in place by what it is joined to. */
  let isFixed = false
  let wasStuck = false
  let frame = 0
  let last = 0
  function tick(time: number) {
    try {
      const isMoving = motion.advance(Math.max(0, Math.min(time - last, 50)) / 1000, hold)
      last = time
      show(partsNow())
      const isStuck = isFixed || motion.isStalled()
      if (isStuck !== wasStuck) onStuck((wasStuck = isStuck))
      frame = isMoving ? requestAnimationFrame(tick) : 0
    } catch (error) {
      onError(error)
    }
  }
  function wake() {
    if (frame) return
    last = performance.now()
    frame = requestAnimationFrame(tick)
  }

  return {
    stance,
    parts: partsNow,
    canMove: motion.canMove,
    motors: motion.motors,
    /** Takes hold of a part where it is touched, if it can move there. */
    take(id: number, at: Vec3): boolean {
      if (!motion.canMove(id)) return false
      const spot = motion.spotIn(id, at)
      isFixed = motion.isStuck(id, spot)
      if (isFixed) wake()
      else hold = { id, at: spot, to: at }
      return !isFixed
    },
    pull(to: Vec3) {
      if (!hold) return
      hold.to = to
      wake()
    },
    letGo() {
      hold = null
      isFixed = false
      wake()
    },
    /** Runs a motor, turns it around, and then stops it. Returns whether it has anything to turn. */
    switchMotor(id: number): boolean {
      wasStuck = false // so that one which still can't turn says so again
      wake()
      return motion.switchMotor(id)
    },
    stop: () => cancelAnimationFrame(frame),
  }
}
