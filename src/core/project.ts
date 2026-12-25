import { tieOf } from './anchors.ts'
import { LENGTHS, portsOf } from './cables.ts'
import { areSound, dropFromSteps } from './edit-steps.ts'
import { t } from './language.ts'
import { distance, type Quat, type Vec3 } from './vec.ts'

export interface Pose {
  position: Vec3
  rotation: Quat
}

export interface PlacedPart extends Pose {
  id: number
  /** Which part this is, such as 228-2500-003. */
  part: string
  /** #rrggbb. Left out while the part keeps its CAD colour. */
  color?: string
}

/** Where a step is looked at from, and how wide the view was for its height. */
export interface Camera {
  position: Vec3
  target: Vec3
  aspect: number
}

export interface Step {
  /** 0 is the robot. Other numbers are smaller pieces, built on their own and then joined on. */
  piece: number
  /** The new parts, in the order they go on. */
  parts: number[]
  /** Instead of new parts: joins this finished piece on. */
  joins?: number
  name?: string
  /** Left out while the app picks the view. */
  camera?: Camera
  /** Whether the manual fades what hides the new parts. Left out while it does as the rest of the app does. */
  seeThrough?: boolean
}

/** A port on a placed part: the part's id, and which of its ports. For a rope, belt or band, see `anchorsOf`. */
export interface PortRef {
  part: number
  port: number
}

/** A spot the user has pulled a cable to. `at` is in the part's own coordinates, so the cable comes along when the part moves. */
export interface Bend {
  part: number
  at: Vec3
}

export interface Cable {
  /** Never the same as a part's id. */
  id: number
  ends: [PortRef, PortRef]
  /** The length in millimetres. Left out while the app picks it. */
  size?: number
  /** Where the cable has to pass, from its first end to its second. Left out while the app picks the whole way. */
  bends?: Bend[]
  /** Which rope, belt or rubber band this is, such as 228-2500-430. Left out for a Smart Cable. */
  rope?: string
}

export interface Project {
  version: 1
  kit: 'vexiq'
  /** What the user calls the build. */
  name?: string
  parts: PlacedPart[]
  cables?: Cable[]
  /** The build steps, once the user has changed them. Until then they are worked out from the parts. */
  steps?: Step[]
}

export const EMPTY: Project = { version: 1, kit: 'vexiq', parts: [] }

export const nextId = (project: Project) => [...project.parts, ...(project.cables ?? [])].reduce((top, p) => Math.max(top, p.id), 0) + 1

/** Swaps in parts with a known id and adds the rest. */
export function putParts(project: Project, parts: PlacedPart[]): Project {
  const incoming = new Map(parts.map((p) => [p.id, p]))
  const kept = project.parts.map((p) => {
    const replacement = incoming.get(p.id)
    incoming.delete(p.id)
    return replacement ?? p
  })
  return { ...project, parts: [...kept, ...incoming.values()] }
}

/** Removes parts and cables. A cable also goes when a part it is plugged into does, and lets go of any other part that does. */
export function removeParts({ steps, cables, ...project }: Project, ids: Set<number>): Project {
  // Ids are used again, so the steps must not remember a part that is gone.
  const kept = steps && dropFromSteps(steps, ids)
  const plugged = cables
    ?.filter((c) => !ids.has(c.id) && !c.ends.some((end) => ids.has(end.part)))
    .map((c) => (c.bends?.some((b) => ids.has(b.part)) ? bend(c, c.bends.filter((b) => !ids.has(b.part))) : c))
  return { ...project, parts: project.parts.filter((p) => !ids.has(p.id)), ...(plugged?.length && { cables: plugged }), ...(kept?.length && { steps: kept }) }
}

/** The same cable, passing these spots. */
export const bend = ({ bends: _, ...cable }: Cable, bends: Bend[]): Cable => ({ ...cable, ...(bends.length && { bends }) })

/** Groups parts that look the same: same shape, same colour. */
export const alike = (parts: PlacedPart[]): PlacedPart[][] => [...Map.groupBy(parts, (p) => `${p.part} ${p.color ?? ''}`).values()]

/** Reads a saved project. Throws a message fit to show the user if anything in it is wrong. */
export function parseProject(text: string): Project {
  let data: any
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(t('This is not a VEX Studio project file.'))
  }
  if (data?.kit !== 'vexiq' || !Array.isArray(data.parts)) throw new Error(t('This is not a VEX Studio project file.'))
  if (data.version !== 1) throw new Error(t('This project was saved by a newer version of the app.'))
  const numbers = (value: unknown, count: number) =>
    Array.isArray(value) && value.length === count && value.every((v) => Number.isFinite(v) && Math.abs(v) < 1e6)
  const ids = new Set<number>()
  const parts = data.parts.map((p: any, i: number): PlacedPart => {
    const ok =
      Number.isSafeInteger(p?.id) &&
      p.id > 0 &&
      !ids.has(p.id) &&
      typeof p.part === 'string' &&
      numbers(p.position, 3) &&
      numbers(p.rotation, 4) &&
      Math.abs(Math.hypot(...p.rotation) - 1) < 1e-3 &&
      (p.color === undefined || /^#[0-9a-f]{6}$/i.test(p.color))
    if (!ok) throw new Error(t('Part {0} in this file is damaged, so the project was not opened.', i + 1))
    ids.add(p.id)
    return { id: p.id, part: p.part, position: p.position, rotation: p.rotation, ...(p.color && { color: p.color }) }
  })
  const name = typeof data.name === 'string' && data.name.trim()
  const project: Project = { ...EMPTY, ...(name && { name }), parts }

  if (data.cables !== undefined) {
    const broken = new Error(t('The cables in this file are damaged, so the project was not opened.'))
    if (!Array.isArray(data.cables)) throw broken
    const partOf = new Map<number, string>(parts.map((p: PlacedPart) => [p.id, p.part]))
    const taken = new Set<string>()
    const all = new Set(ids)
    project.cables = data.cables.map((c: any): Cable => {
      if (!Number.isSafeInteger(c?.id) || c.id <= 0 || all.has(c.id) || !Array.isArray(c.ends) || c.ends.length !== 2) throw broken
      if (c.rope === undefined ? c.size !== undefined && !LENGTHS.includes(c.size) : !tieOf(c.rope) || c.size !== undefined) throw broken
      if (c.bends !== undefined && (c.rope || !Array.isArray(c.bends) || !c.bends.every((b: any) => partOf.has(b?.part) && numbers(b.at, 3)))) throw broken
      all.add(c.id)
      const ends = c.ends.map((end: any): PortRef => {
        const key = `${c.rope ? 'rope ' : ''}${end?.part} ${end?.port}`
        if (!Number.isSafeInteger(end?.port) || end.port < 0 || !partOf.has(end.part) || (!c.rope && !portsOf(partOf.get(end.part)!)[end.port]) || taken.has(key)) throw broken
        taken.add(key)
        return { part: end.part, port: end.port }
      })
      return bend({ id: c.id, ends, ...(c.size && { size: c.size }), ...(c.rope && { rope: c.rope }) }, (c.bends ?? []).map(({ part, at }: Bend) => ({ part, at })))
    })
  }
  if (data.steps === undefined) return project

  const damaged = new Error(t('The build steps in this file are damaged, so the project was not opened.'))
  if (!Array.isArray(data.steps)) throw damaged
  const steps = data.steps.map((s: any): Step => {
    const { piece, parts, joins, name, camera, seeThrough } = s ?? {}
    const ok =
      Number.isSafeInteger(piece) &&
      piece >= 0 &&
      Array.isArray(parts) &&
      (joins === undefined || Number.isSafeInteger(joins)) &&
      (name === undefined || typeof name === 'string') &&
      (seeThrough === undefined || typeof seeThrough === 'boolean') &&
      (camera === undefined ||
        (numbers(camera?.position, 3) && numbers(camera.target, 3) && numbers([camera.aspect], 1) && camera.aspect > 0 && distance(camera.position, camera.target) > 1))
    if (!ok) throw damaged
    return {
      piece,
      parts,
      ...(joins !== undefined && { joins }),
      ...(name && { name }),
      ...(camera && { camera: { position: camera.position, target: camera.target, aspect: camera.aspect } }),
      ...(seeThrough !== undefined && { seeThrough }),
    }
  })
  if (!areSound(steps, ids)) throw damaged
  return { ...project, steps }
}

export interface History {
  past: Project[]
  present: Project
  future: Project[]
}

const UNDO_STEPS = 200

export const commit = (h: History, next: Project): History => ({
  past: [...h.past, h.present].slice(-UNDO_STEPS),
  present: next,
  future: [],
})
export const undo = (h: History): History =>
  h.past.length ? { past: h.past.slice(0, -1), present: h.past.at(-1)!, future: [h.present, ...h.future] } : h
export const redo = (h: History): History =>
  h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h
