import { startCords } from '../core/cords.ts'
import { startMotion } from '../core/motion.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Project } from '../core/project.ts'
import type { Vec3 } from '../core/vec.ts'
import { createLoop, type Stance } from './fall.ts'

export type Play = ReturnType<typeof startPlay>

/** Lets a robot be moved by hand and by its motors, and shows it. It starts as it is built, unless it stands in another way. The project itself never changes. */
export function startPlay(
  { parts: all, cables = [] }: Project,
  library: Map<string, Part>,
  show: (parts: PlacedPart[]) => void,
  onStuck: (isStuck: boolean) => void,
  onError: (error: unknown) => void,
  stance?: Stance,
) {
  const motion = startMotion(all.filter((p) => library.has(p.part)), cables, library, stance?.parts)
  stance?.clicks.forEach(motion.switchMotor)
  const cords = startCords(all, cables, library, motion.bodyOf, stance?.parts, stance?.ways)
  function partsNow(): PlacedPart[] {
    const now = motion.parts()
    return [...now, ...cords.parts(now)]
  }

  let hold: { id: number; at: Vec3; to: Vec3 } | null = null
  /** Whether the part under the pointer is held in place by what it is joined to. */
  let isFixed = false
  const loop = createLoop(
    (seconds) => {
      const isMoving = motion.advance(Math.min(seconds, 0.05), hold)
      const isSettling = cords.move(motion.parts())
      show(partsNow())
      return isMoving || isSettling
    },
    () => isFixed || motion.isStalled(),
    onStuck,
    onError,
  )
  if (stance) loop.wake() // its motors may run, and its cables may be on their way

  return {
    stance: (): Stance => ({ parts: motion.parts(), ways: cords.ways(), clicks: motion.clicks() }),
    parts: partsNow,
    canMove: motion.canMove,
    motors: motion.motors,
    /** Takes hold of a part where it is touched, if it can move there. */
    take(id: number, at: Vec3): boolean {
      if (!motion.canMove(id)) return false
      const spot = motion.spotIn(id, at)
      isFixed = motion.isStuck(id, spot)
      if (isFixed) loop.wake()
      else hold = { id, at: spot, to: at }
      return !isFixed
    },
    pull(to: Vec3) {
      if (!hold) return
      hold.to = to
      loop.wake()
    },
    letGo() {
      hold = null
      isFixed = false
      loop.wake()
    },
    /** Runs a motor, turns it around, and then stops it. Returns whether it has anything to turn. */
    switchMotor(id: number): boolean {
      loop.remind()
      loop.wake()
      return motion.switchMotor(id)
    },
    stop: loop.stop,
  }
}
