import { tethersOf } from '../core/cables.ts'
import { startCords } from '../core/cords.ts'
import type { Hold } from '../core/gravity.ts'
import type { Part } from '../core/part.ts'
import type { PlacedPart, Project } from '../core/project.ts'
import { stretchTires } from '../core/stretch.ts'
import { add, flatten, length, times, type Vec3 } from '../core/vec.ts'

export type Fall = Awaited<ReturnType<typeof startFall>>

/** How far a robot goes before the camera goes along, in millimetres. So the view stays as it is while a robot only settles or moves its arm. */
const LEASH = 50

/** Moves a robot from picture to picture for as long as anything in it moves, and tells when it gets stuck and when it comes loose. */
export function createLoop(move: (seconds: number) => boolean, isStuck: () => boolean, onStuck: (isStuck: boolean) => void, onError: (error: unknown) => void) {
  let frame = 0
  let last = 0
  let wasStuck = false
  function tick(time: number) {
    try {
      const isMoving = move(Math.max(0, time - last) / 1000)
      last = time
      if (isStuck() !== wasStuck) onStuck((wasStuck = !wasStuck))
      frame = isMoving ? requestAnimationFrame(tick) : 0
    } catch (error) {
      onError(error)
    }
  }
  return {
    wake() {
      if (frame) return
      last = performance.now()
      frame = requestAnimationFrame(tick)
    },
    /** What is still stuck says so again. */
    remind: () => (wasStuck = false),
    stop: () => cancelAnimationFrame(frame),
  }
}

/**
 * Puts the weight on a robot as it is built, lets it fall, lets its motors run and lets a hand pull at it, and shows it. The camera
 * is to `follow` a robot that drives away. The project itself never changes.
 */
export async function startFall(
  { parts: all, cables = [] }: Project,
  library: Map<string, Part>,
  show: (parts: PlacedPart[]) => void,
  follow: (by: Vec3) => void,
  onStuck: (isStuck: boolean) => void,
  onError: (error: unknown) => void,
) {
  const { startGravity } = await import('../core/gravity.ts') // far larger than the rest of the app, so it waits until it is used
  const built = stretchTires(all.filter((p) => library.has(p.part)), library)
  const gravity = await startGravity(built, cables, library, built, tethersOf(cables, all, library))
  const cords = startCords(all, cables, library, gravity.bodyOf)
  function partsNow(): PlacedPart[] {
    const now = gravity.parts()
    return [...now, ...cords.parts(now)]
  }

  /** Where a part was pressed, and the hand that pulls there once the pointer has moved. A click leaves the robot alone. */
  let pressed: Omit<Hold, 'to'> | null = null
  let hold: Hold | null = null
  let isBroken = false
  /** Where the robot was when the camera last went along with it. */
  let trail = gravity.middle()
  const loop = createLoop(
    (seconds) => {
      const isMoving = gravity.advance(seconds, hold)
      // Over the floor only, or nothing would be seen to fall. A hand takes the robot where it likes, and the camera goes on from where
      // it lets go: with the whole leash to spare, as a robot slides on a little when it is put down.
      const gone = flatten(add(gravity.middle(), trail, -1), [0, 1, 0])
      const by = times(gone, hold ? 1 : Math.max(0, 1 - LEASH / length(gone)))
      trail = add(trail, by)
      if (!hold && length(by)) follow(by)
      const isSettling = cords.move(gravity.parts())
      show(partsNow())
      return isMoving || isSettling
    },
    () => !hold && gravity.isStalled(), // a hand may hold a motor back
    onStuck,
    (error) => {
      isBroken = true
      onError(error)
    },
  )
  loop.wake()

  return {
    parts: partsNow,
    motors: gravity.motors,
    ways: gravity.ways,
    /** Takes hold of a part where it is touched, if a hand can hold it there. */
    take(id: number, at: Vec3): boolean {
      const spot = gravity.spotIn(id, at)
      pressed = spot ? { id, at: spot } : null
      return !!spot
    },
    pull(to: Vec3) {
      if (!pressed) return
      hold = { ...pressed, to }
      loop.wake()
    },
    letGo() {
      pressed = hold = null
    },
    /** Runs a motor, turns it around, and then stops it. Returns whether it has anything to turn. */
    switchMotor(id: number): boolean {
      loop.remind()
      loop.wake()
      return gravity.switchMotor(id)
    },
    stop() {
      loop.stop()
      if (!isBroken) gravity.stop()
    },
  }
}
