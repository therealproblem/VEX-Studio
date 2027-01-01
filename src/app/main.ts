import { openAnchors, tieOf } from '../core/anchors.ts'
import { MOTOR } from '../core/bodies.ts'
import { addLengths, bendAt, CABLE, endAt, fitCables, grabAt, layCables, LENGTHS, openingsIn, openPorts, samePort, waysOf } from '../core/cables.ts'
import { isWords, language, partName, searchWords, setLanguage, t, type Language } from '../core/language.ts'
import { flip, mirror, otherSide } from '../core/mirror.ts'
import type { Part, PartListing } from '../core/part.ts'
import { bend, commit, EMPTY, nextId, parseProject, putParts, redo, removeParts, undo, type Bend, type Cable, type Camera, type History, type PlacedPart, type PortRef, type Pose, type Project, type Step } from '../core/project.ts'
import { HALF_PITCH } from '../core/shape.ts'
import { findJoints, follow, inWorld, joinedTo, pullOff, rowEnds } from '../core/snap.ts'
import { add, compose, NO_TURN, times, turn, type Vec3 } from '../core/vec.ts'
import basebot from '../demos/basebot.json?raw'
import clawbotGen1 from '../demos/clawbot-gen1.json?raw'
import clawbot from '../demos/clawbot.json?raw'
import driveBaseGen1 from '../demos/drive-base-gen1.json?raw'
import { aimCarry, carriedParts, HIDDEN_SNAP_DISTANCE, SNAP_DISTANCE, startCarry, stretchCarry, turnCarry, windCarry, type Carry } from './carry.ts'
import type { Style } from './drawing.ts'
import { startFall, type Fall, type Stance } from './fall.ts'
import { createManual } from './manual.ts'
import { nameBox } from './name-box.ts'
import { createPlanner } from './planner.ts'
import { startPlay, type Play } from './play.ts'
import { createStepsPanel } from './steps-panel.ts'
import { createView } from './view.ts'
import { cableTrouble } from './words.ts'

const STORE = 'vex-studio.project'
const LANGUAGE_STORE = 'vex-studio.language'
const THEME_STORE = 'vex-studio.theme'
const STYLE_STORE = 'vex-studio.style'
const SEE_THROUGH_STORE = 'vex-studio.see-through'
const COLORS = { White: '#f2f2f2', Grey: '#9a9da1', Black: '#2b2d30', Red: '#d22630', Orange: '#ff8200', Yellow: '#ffcd00', Green: '#00933b', Blue: '#0077c8', Purple: '#5f259f', Pink: '#e0458b' }

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const canvas = get<HTMLCanvasElement>('view')
const palette = get('palette')
const search = get<HTMLInputElement>('search')
const file = get<HTMLInputElement>('file')
const stylePicker = get<HTMLSelectElement>('style')
const lengthPicker = get<HTMLSelectElement>('length')
const button = (id: string) => get<HTMLButtonElement>(id)

/** Shapes loaded so far. */
const library = new Map<string, Part>()
/** Thumbnail of every part there is, loaded or not. */
const pictures = new Map<string, string>()
const view = createView(canvas, library)
const savedStyle = localStorage.getItem(STYLE_STORE)
if ([...stylePicker.options].some((o) => o.value === savedStyle)) stylePicker.value = savedStyle!
view.setStyle(stylePicker.value as Style)
function setSeeThrough(is: boolean) {
  view.setSeeThrough(is)
  button('see-through').setAttribute('aria-pressed', String(is))
}
setSeeThrough(localStorage.getItem(SEE_THROUGH_STORE) === 'on')
const plan = createPlanner(library)
function saveSteps(next?: Step[]) {
  const { steps: _, ...project } = history.present
  change(next ? { ...project, steps: next } : project)
}
const steps = createStepsPanel(view, library, pictures, plan, saveSteps)
const manual = createManual(view, library, pictures, plan, new Map(Object.entries(COLORS).map(([name, color]) => [color, name])), saveSteps)
const showName = nameBox(get('build-name'), () => history.present.name ?? '', (name) => {
  const { name: _, ...project } = history.present
  change({ ...project, ...(name && { name }) })
})
let mode: 'build' | 'steps' | 'manual' | 'motion' | 'gravity' = 'build'
/** Where the camera stood when building was last left. */
let buildView: (Camera & { spots: Vec3[] }) | null = null
let history: History = { past: [], present: EMPTY, future: [] }
let selected = new Set<number>()
let carry: Carry | null = null
/** The part picked in the palette, while its shape loads. */
let wanted: string | null = null
/** While cables are being plugged in or ropes tied: which, the port the next one starts from, and the one being pointed at. */
let wiring: { part: string; from: PortRef | null; over: PortRef | null; moving?: Cable } | null = null
/** The cable being dragged: what it does before and after the spot that is held, and where that spot is now. */
let pull: (ReturnType<typeof grabAt> & { cable: Cable; spot: Vec3; to: Bend | null; opening: Vec3 | null }) | null = null
let copied: PlacedPart[] = []
/** The robot as it falls, once gravity has started. */
let fall: Fall | null = null
/** The robot while it can be moved by hand and by its motors. */
let play: Play | null = null
/** How the robot stood, and all of it with its cables, when it was last moved the other way: with its weight or without. It goes on from there. */
let left: { stance: Stance; parts: PlacedPart[] } | null = null
let pointer = { x: 0, y: 0 }

// ---- Drawing the current state

let said = () => ''
/** Shows a message. It is asked for again when the language changes. */
function say(message: typeof said) {
  said = message
  get('message').textContent = said()
}
const sayNothing = () => say(() => '')

/** Shows what can be done now. Each key in the text looks like one. */
function showHint(text: string) {
  const pieces = text.split(/(Shift|Tab|Esc|Enter|Delete|[Aa]rrow keys|方向键|\b[EQRTXY]\b)/) // every second one is a key
  get('hint').replaceChildren(...pieces.map((piece, i) => (i % 2 ? Object.assign(document.createElement('kbd'), { textContent: piece }) : piece)))
}

function render() {
  const count = history.present.parts.length
  get('saved').textContent = t('{0}. {1}', count === 1 ? t('1 part') : t('{0} parts', count), saveState && t(saveState))
  showName()
  button('undo').disabled = !history.past.length
  button('redo').disabled = !history.future.length
  if (mode !== 'build') {
    showHint(
      mode === 'steps'
        ? t('Pick a step, or use the arrow keys. Drag to look around, scroll to zoom. Esc goes back to building.')
        : mode === 'manual'
          ? t('This is how the manual prints. Drag a picture to turn it. Change steps under Steps. Esc goes back to building.')
          : mode === 'motion'
            ? t('Drag a part, and all that is joined or geared to it moves along. Click a motor, or use the arrow keys and Enter, to run, reverse and stop it. Your robot stays as built. Esc goes back to building.')
            : t('This is what gravity does to your robot. Drag a part to pull at it, and empty space to look around. Click a motor, or use the arrow keys and Enter, to run, reverse and stop it. Your robot stays as built. Esc goes back to building.'),
    )
    if (isMoving()) showMoving(wholeRobot())
    return
  }

  const held = carry ? carriedParts(carry) : []
  const turned = carry?.turned ?? []
  const parts = putParts(history.present, [...held, ...turned]).parts
  const spots = wiring ? freePorts() : []
  const over = wiring && spots.find((s) => wiring?.over && samePort(s, wiring.over))
  const cables = pull ? pulledCables() : otherCables()
  const outlined = new Set(carry ? held.map((p) => p.id) : selected)
  if (wiring?.from && over) {
    const id = wiring.moving?.id ?? nextId(history.present)
    cables.push(cableTo(id, over)) // how it would look
    outlined.add(id)
  } else if (wiring?.moving) cables.push(wiring.moving)
  const start = wiring?.from && freePorts([], null).find((s) => samePort(s, wiring!.from!))
  view.showPorts(pull ? pullTargets().map((o) => o.top) : spots.map((s) => s.at))
  view.show([...parts, ...layCables(cables, parts, history.present.parts, library)], outlined, carry?.snappedAt ?? over?.at ?? start?.at ?? pull?.opening ?? null, [], new Set(turned.map((p) => p.id)))

  const nothing = !selectedParts().length && !carry
  for (const id of ['copy', 'mirror']) button(id).disabled = !selectedParts().length || !!carry
  button('delete').disabled = !selected.size && !carry
  for (const id of ['rotate', 'tip', 'roll', 'color']) button(id).disabled = nothing
  if (nothing) get('colors').hidePopover()
  const cableHint = pull
    ? pullTargets().length
      ? t('Let go where the cable should pass. Let go at a dot to put it through a Cable Anchor. Esc cancel.')
      : t('Let go where the cable should pass. Esc cancel.')
    : wiring?.moving
      ? spots.length > 1 // its own is one of them
        ? t('Let go at the port to plug this end into. Esc cancel.')
        : t('There is no other free port for this end. Esc cancel.')
      : showLength()
  const taken = wanted ?? (wiring && !wiring.moving ? wiring.part : carry?.kind === 'new' ? carry.lead.part : null)
  palette.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false')
  if (taken) palette.querySelector(`[data-part="${taken}"]`)!.setAttribute('aria-pressed', 'true')

  const tie = wiring && tieOf(wiring.part)
  const hint = tie
    ? tieHint(tie, !!wiring!.from, spots.length > 0)
    : wiring && !wiring.moving
    ? !spots.length
      ? wiring.from
        ? t('Nothing to connect it to. A cable goes between the Robot Brain and a motor or sensor. Esc stop.')
        : t('No free ports. Add a Robot Brain and a motor or sensor first. Esc stop.')
      : wiring.from
        ? t('Now click the port for the other end. Drag to look around, Tab next port, Esc stop.')
        : t('Click a port to plug the cable in. Drag to look around, Tab next port, Esc stop.')
    : carry
    ? canStretch()
      ? carry.lean
        ? t('Click to place, drag for a row, Shift-drag around the sprocket. R rotate, T tip over, Y roll sideways, Tab next hole, Esc stop.')
        : t('Click to place, drag for a row, Shift-right-drag to look around. R rotate, T tip over, Y roll sideways, Tab next hole, Esc stop.')
      : t('Click to place. R rotate, T tip over, Y roll sideways, Tab next hole, Esc stop.')
    : !nothing
      ? t('Drag to move (Shift splits), double-click for all joined. Arrow keys nudge, E up, Q down, R, T, Y turn, X mirrors.')
      : selected.size
        ? cableHint
        : t('Pick a part on the left. Drag empty space to look around, scroll to zoom.')
  showHint(hint)

  if (nothing || carry || wiring) return
  const [{ part }] = selectedParts()
  const name = document.createElement('strong')
  name.textContent = selected.size > 1 ? t('{0} parts', selected.size) : partName(library.get(part) ?? { id: part, name: part })
  name.title = name.textContent // for when it doesn't fit
  get('hint').prepend(t('Selected:'), ' ', name, ' ')
}

/** What to do next with a rope, belt or band. */
function tieHint(tie: NonNullable<ReturnType<typeof tieOf>>, hasStart: boolean, hasSpots: boolean): string {
  if (tie === 'rope') {
    if (hasStart) return hasSpots ? t('Now click a pin or spool for the other end. Drag to look around, Tab next one, Esc stop.') : t('This rope reaches no other free pin or spool. Move one closer or take a longer rope. Esc stop.')
    return hasSpots ? t('Click a free pin or a spool for one end of the rope. Drag to look around, Tab next one, Esc stop.') : t('Nothing to tie it to. A rope goes on the free end of a pin or in a spool. Add one first. Esc stop.')
  }
  if (tie === 'belt') {
    if (hasStart) return hasSpots ? t('Now click the other pulley. Drag to look around, Tab next one, Esc stop.') : t('This belt fits around no other pulley in line with that one. Move one or take another size. Esc stop.')
    return hasSpots ? t('Click the first pulley. Drag to look around, Tab next one, Esc stop.') : t('No free pulleys. A belt goes around two pulleys. Add them first. Esc stop.')
  }
  if (hasStart) return hasSpots ? t('Now click a pin or standoff for the other end. Drag to look around, Tab next one, Esc stop.') : t('This band reaches nothing else it can go around. Move something closer or take a larger band. Esc stop.')
  return hasSpots ? t('Click a free pin or a standoff for one end of the band. Drag to look around, Tab next one, Esc stop.') : t('Nothing to put it on. A rubber band goes on the free end of a pin, a standoff or a Rubber Band Anchor. Add one first. Esc stop.')
}

/** Offers the lengths for the picked cable. Returns what there is to say about it. */
function showLength(): string {
  const cable = pickedCable()
  lengthPicker.hidden = !cable || !!cable.rope
  button('auto-path').hidden = !cable?.bends
  const unplug = t('Press Delete to unplug this cable.')
  if (!cable) return unplug
  const { parts } = history.present
  const cables = history.present.cables!
  const fits = fitCables(cables, parts, library)
  const tie = cable.rope && tieOf(cable.rope)
  if (tie) {
    const remove = { rope: t('Press Delete to remove this rope.'), belt: t('Press Delete to remove this belt.'), band: t('Press Delete to remove this rubber band.') }[tie]
    return `${cableTrouble(cable, history.present, fits, library)} ${remove}`.trim()
  }
  const best = fitCables(cables.map(({ size: _, ...c }) => c), parts, library).get(cable.id)?.size
  lengthPicker.replaceChildren(
    new Option(best ? t('Automatic: {0} mm', best) : t('Automatic length'), ''),
    ...LENGTHS.map((size) => new Option(t('{0} mm', size), String(size))),
  )
  lengthPicker.value = String(cable.size ?? '')
  const needs = fits.get(cable.id)?.needs
  return `${cableTrouble(cable, history.present, fits, library) || (needs ? t('This cable must be at least {0} mm long.', needs) : '')} ${t('Drag the cable or its ends.')} ${unplug}`.trim()
}

// ---- Saving

let saveState: '' | 'Saving…' | 'Saved in this browser' | 'NOT saved in this browser. Use Save file.' = ''
let saveTimer = 0
let lastSaved: Project = EMPTY

function saveNow() {
  clearTimeout(saveTimer)
  if (history.present === lastSaved) return
  try {
    localStorage.setItem(STORE, JSON.stringify(history.present))
    lastSaved = history.present
    saveState = 'Saved in this browser'
  } catch {
    saveState = 'NOT saved in this browser. Use Save file.'
  }
  render()
}

let planTimer = 0
/** Works out the steps once building pauses, so that they are ready when Steps or Manual is opened. */
function planAhead() {
  clearTimeout(planTimer)
  planTimer = window.setTimeout(() => {
    if (mode === 'build' && history.present.parts.length) plan(history.present).catch(() => {}) // opening the steps tries again, and says so if it fails
  }, 1000)
}

function setHistory(next: History) {
  history = next
  const ids = new Set([...history.present.parts, ...(history.present.cables ?? [])].map((p) => p.id))
  selected = new Set([...selected].filter((id) => ids.has(id)))
  saveState = history.present === lastSaved ? 'Saved in this browser' : 'Saving…' // undo can bring back what is saved
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(saveNow, 300)
  planAhead()
  if (mode === 'steps') steps.open(history.present)
  if (mode === 'manual') manual.open(history.present)
  render()
}

const change = (next: Project) => {
  sayNothing()
  setHistory(commit(history, next))
}

const read = async (path: string) => {
  const response = await fetch(`/vex-cad/parts/${path}`)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.json()
}

/** Loads the shapes of these parts, and of what they look like in a mirror. Any that can't be loaded stay out of the library. */
async function loadShapes(parts: string[]) {
  const needed = [...new Set([...parts, ...parts.map(otherSide)])].filter((id) => pictures.has(id) && !library.has(id))
  await Promise.all(
    needed.map((id) =>
      read(`${id}.json`).then(
        (part: Part) => library.set(id, part),
        (error) => console.error(error),
      ),
    ),
  )
  if (needed.includes(CABLE)) addLengths(library, pictures)
}

/** The kinds of parts a project needs the shapes of. */
const shapesIn = ({ parts, cables }: Project) => [...parts.map((p) => p.part), ...(cables ?? []).map((c) => c.rope ?? CABLE)]

function mentionMissing(project: Project) {
  const missing = project.parts.filter((p) => !library.has(p.part))
  if (missing.length)
    say(() => {
      const names = [...new Set(missing.map((p) => p.part))].join(t(', '))
      return missing.length === 1
        ? t("1 part can't be shown. Missing from your library: {0}", names)
        : t("{0} parts can't be shown. Missing from your library: {1}", missing.length, names)
    })
}

async function restore() {
  const text = localStorage.getItem(STORE)
  if (!text) return
  try {
    const project = parseProject(text)
    await loadShapes(shapesIn(project))
    if (isMoving()) setMode('build')
    history = { past: [], present: project, future: [] }
    lastSaved = project
    saveState = 'Saved in this browser'
    mentionMissing(history.present)
    planAhead()
  } catch (error) {
    localStorage.setItem(`${STORE}.damaged`, text) // keep it: the next save would overwrite it
    say(() => t("Your last project couldn't be opened. {0}", (error as Error).message))
  }
}

function saveFile() {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([JSON.stringify(history.present)], { type: 'application/json' }))
  link.download = `${history.present.name ?? 'robot'}.vexstudio.json`
  link.click()
  URL.revokeObjectURL(link.href)
}

function openFile() {
  const chosen = file.files?.[0]
  file.value = '' // so the same file can be chosen again
  if (chosen) void openProject(chosen.text(), () => chosen.name)
}

async function openProject(text: string | Promise<string>, name: () => string) {
  try {
    const project = parseProject(await text)
    await loadShapes(shapesIn(project))
    if (isMoving()) setMode('build')
    drop(false)
    change(project)
    say(() => t('Opened {0}. Undo brings back what you had.', name()))
    mentionMissing(project)
    view.fit(project.parts)
  } catch (error) {
    say(() => (error as Error).message)
  }
}

// ---- Editing

/** The cable that is picked, if nothing else is. */
const pickedCable = () => (selected.size === 1 && !carry && !wiring && !pull ? history.present.cables?.find((c) => selected.has(c.id)) : undefined)
const selectedParts = () => history.present.parts.filter((p) => selected.has(p.id))

/** The selected parts and everything joined to them. Moving and turning work on this, so joints never come apart by accident. */
function selectedPiece() {
  const piece = joinedTo(selected, findJoints(history.present.parts, library))
  return history.present.parts.filter((p) => piece.has(p.id))
}

function pickUp(kind: Carry['kind'], parts: PlacedPart[], lead: PlacedPart, grabbed: Vec3 | null = null) {
  wanted = null
  carry = startCarry(kind, parts, lead, grabbed, history.present.parts, library)
  aim()
}

/** Whether dragging lays a row of the held part, as with chain links. */
const canStretch = () => carry?.kind === 'new' && !!rowEnds(library.get(carry.lead.part)!)

function aim() {
  if (carry?.lean && press?.row && press.around) windCarry(carry, press.row, view, pointer.x, pointer.y)
  else if (carry && press?.row) stretchCarry(carry, press.row, view, library, pointer.x, pointer.y)
  else if (carry) aimCarry(carry, view, library, pointer.x, pointer.y)
  render()
}

/** Lets go of the held parts, keeping them where they are or putting everything back. */
function drop(keep: boolean) {
  if (press) press.row = press.cable = null
  wanted = null
  wiring = null
  if (pull) {
    const cables = pulledCables()
    pull = null
    return keep ? change({ ...history.present, cables }) : render()
  }
  if (!carry) return render()
  const done = carry
  carry = null
  if (!keep) return render()
  const parts = carriedParts(done)
  // After a move, stay on the part that was picked: Delete and colours must not hit the whole piece.
  if (done.kind !== 'move') selected = new Set(parts.map((p) => p.id))
  change(putParts(history.present, [...parts, ...done.turned]))
  if (done.kind !== 'new') return
  // Keep handing out the same part, turned the same way.
  const next = { ...done.lead, id: nextId(history.present) }
  pickUp('new', [next], next)
  Object.assign(carry!, { rotation: done.rotation, spin: done.spin, flip: done.flip, grip: done.grip })
  aim()
}

async function takeNew(part: string) {
  const isSame = wanted === part || wiring?.part === part || (carry?.kind === 'new' && carry.lead.part === part)
  carry = null
  wiring = null
  wanted = isSame ? null : part
  selected = new Set()
  render()
  if (isSame) return
  await loadShapes([part])
  if (wanted !== part) return // something else was picked or done meanwhile
  if (!library.has(part)) {
    drop(false)
    return say(() => t("That part couldn't be loaded. Try it again."))
  }
  if (part === CABLE || tieOf(part)) {
    wanted = null
    wiring = { part, from: null, over: null }
    canvas.focus()
    return render()
  }
  const id = nextId(history.present)
  pointer = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }
  const placed: PlacedPart = { id, part, position: [0, 0, 0], rotation: NO_TURN }
  pickUp('new', [placed], placed)
  canvas.focus()
}

// ---- Cables

/** All cables but the one whose plug is being moved. */
const otherCables = () => (history.present.cables ?? []).filter((c) => c !== wiring?.moving)

/** Where the held cable, rope, belt or band can go. */
function freePorts(cables = otherCables(), from = wiring!.from) {
  const { parts } = history.present
  return tieOf(wiring!.part) ? openAnchors(parts, cables, from, library.get(wiring!.part)!, library) : openPorts(parts, cables, from)
}

/** What is held, from where it starts to its other end. */
const cableTo = (id: number, { part, port }: PortRef): Cable =>
  wiring!.moving
    ? { ...wiring!.moving, ends: wiring!.moving.ends.map((end) => (samePort(end, wiring!.from!) ? end : { part, port })) as Cable['ends'] }
    : { id, ends: [wiring!.from!, { part, port }], ...(tieOf(wiring!.part) && { rope: wiring!.part }) }

/** Finds the port at the pointer: the nearest one on screen. One behind something has to be pointed at more exactly. */
function aimCable() {
  const tie = tieOf(wiring!.part)
  const ports = freePorts()
  // Pointing anywhere at a pulley or pin will do.
  const on = tie && view.pick(pointer.x, pointer.y)?.id
  const pointed = ports.filter((p) => p.part === on)
  const near = (pointed.length ? pointed : ports)
    .map((port) => {
      const { x, y, visible } = view.project(port.at)
      return { port, off: visible ? Math.hypot(x - pointer.x, y - pointer.y) : Infinity }
    })
    .filter(({ off }) => pointed.length || off < SNAP_DISTANCE)
    .sort((a, b) => a.off - b.off)
  const found = pointed.length ? near[0] : near.find(({ port }) => view.canSee(port.at, 1, new Set(tie ? [port.part] : []))) ?? near.find(({ off }) => off < HIDDEN_SNAP_DISTANCE)
  wiring!.over = found?.port ?? null
  render()
}

function nextPort(by: 1 | -1) {
  const ports = freePorts()
  if (!ports.length) return
  const at = ports.findIndex((p) => wiring!.over && samePort(p, wiring!.over))
  wiring!.over = ports.at(at < 0 && by < 0 ? -1 : (at + by) % ports.length)!
  render()
}

/** Plugs the cable in where it is aimed. After the second end, the next cable is ready to go. */
function plugIn() {
  const { part, from, over, moving } = wiring!
  if (!over) return
  if (moving) {
    const cables = [...otherCables(), cableTo(moving.id, over)]
    const isSame = moving.ends.some((end) => samePort(end, over))
    wiring = null
    return isSame ? render() : change({ ...history.present, cables })
  }
  const next = from && cableTo(nextId(history.present), over)
  wiring = { part, from: from ? null : { part: over.part, port: over.port }, over: null }
  if (!next) return render()
  change({ ...history.present, cables: [...(history.present.cables ?? []), next] })
}

// ---- Dragging a cable

/** How far the middle of a cable stays from the surface it is dragged over. */
const OFF_SURFACE = 4

/** Takes hold of a cable: of its plug near an end, or else of the cord. */
function startPull(id: number, at: Vec3) {
  const { parts, cables = [] } = history.present
  const cable = cables.find((c) => c.id === id)!
  const way = waysOf(cables, parts, library).get(id)!
  const end = endAt(way, at)
  selected = new Set([id])
  if (end === null) pull = { ...grabAt(cable, way, at, parts), cable, spot: at, to: null, opening: null }
  else wiring = { part: CABLE, from: cable.ends[1 - end], over: null, moving: cable }
}

/** All cables, with the one being dragged as it is now. It comes last, so that the others needn't be worked out again. */
function pulledCables(): Cable[] {
  const { cable, before, to, after } = pull!
  return [...history.present.cables!.filter((c) => c !== cable), bend(cable, [...before, ...(to ? [to] : []), ...after])]
}

/** The openings that the dragged cable doesn't go through elsewhere. */
const pullTargets = () => openingsIn(history.present.parts).filter((o) => ![...pull!.before, ...pull!.after].some((b) => b.part === o.part))

/** Puts the held spot in an opening near the pointer, or else on the surface under it, or else in the air. */
function aimPull() {
  const { parts, cables = [] } = history.present
  const hit = view.pick(pointer.x, pointer.y, new Set(cables.map((c) => c.id)))
  const near = pullTargets()
    .map((opening) => {
      const { x, y, visible } = view.project(opening.top)
      return { opening, off: opening.part === hit?.id ? 0 : visible ? Math.hypot(x - pointer.x, y - pointer.y) : Infinity }
    })
    .filter(({ off }) => off < SNAP_DISTANCE)
    .sort((a, b) => a.off - b.off)
  const found = near.find(({ opening, off }) => off < HIDDEN_SNAP_DISTANCE || view.canSee(opening.top, 1, new Set()))?.opening
  pull!.spot = found?.spot ?? (hit ? add(hit.at, hit.out, OFF_SURFACE) : view.asDeepAs(pointer.x, pointer.y, pull!.spot))
  pull!.opening = found?.top ?? null
  pull!.to = found ? { part: found.part, at: found.at } : bendAt(pull!.spot, parts.find((p) => p.id === (hit?.id ?? pull!.end))!)
  render()
}

function resetPath() {
  const picked = pickedCable()!
  change({ ...history.present, cables: history.present.cables!.map((c) => (c === picked ? bend(c, []) : c)) })
}

// ---- Copying, turning and removing

/** Hangs copies on the pointer by one of them, or by a spot on it. */
function carryCopies(parts: PlacedPart[], kind: Carry['kind'] = 'copy', lead = parts.at(-1), grabbed: Vec3 | null = null) {
  if (!lead) return
  drop(false)
  const first = nextId(history.present)
  const copies = parts.map((p, i) => ({ ...p, id: first + i }))
  pickUp(kind, copies, copies[parts.indexOf(lead)], grabbed)
}

/**
 * The same with left and right swapped, as seen on screen. If the parts are joined to others, the nearest of those joints
 * is where the copy hangs from, so that it goes on the other side the same way.
 */
function carryMirrored(parts: PlacedPart[]) {
  if (!parts.length) return
  const across = view.screenAxes().right
  const { mirrored, odd } = mirror(parts, across, library)
  const own = new Map(mirrored.map((p) => [p.id, p]))
  const joints = findJoints(history.present.parts, library).filter(({ male, female }) => own.has(male[0]) !== own.has(female[0]))
  const ends = joints.map(({ male, female }) => {
    const [id, i] = own.has(male[0]) ? male : female
    const part = parts.find((p) => p.id === id)!
    return { lead: own.get(id), at: inWorld(library.get(part.part)!.connectors[i], part).at }
  })
  const [end] = ends.sort((a, b) => view.project(a.at).depth - view.project(b.at).depth)
  carryCopies(mirrored, 'mirror', end?.lead, end && flip(end.at, across))
  const names = () => [...new Set(odd.map(({ part }) => partName(library.get(part) ?? { id: part, name: part })))].join(t(', '))
  say(() => (odd.length ? t('No mirror image, so left out: {0}.', names()) : ''))
}

/** Turns the selected piece around the selected part. */
function turnSelection(axis: Vec3, radians: number) {
  const lead = selectedParts().at(-1)
  if (!lead) return
  const to = { position: lead.position, rotation: compose(turn(axis, radians), lead.rotation) }
  change(putParts(history.present, selectedPiece().map((p) => follow(p, lead, to))))
}

const angle = (fine: boolean) => (fine ? Math.PI / 12 : Math.PI / 2)

function rotateParts(axis: Vec3, fine: boolean) {
  if (!carry) return turnSelection(axis, angle(fine))
  if (press?.row) return // a row being laid follows the pointer alone
  turnCarry(carry, turn(axis, angle(fine)), angle(fine))
  aim()
}

function tipParts(fine: boolean) {
  const { right } = view.screenAxes()
  if (!carry) return turnSelection(right, angle(fine))
  if (carry.snappedAt) carry.flip = !carry.flip
  else turnCarry(carry, turn(right, angle(fine)), angle(fine))
  aim()
}

function remove() {
  if (pull || wiring?.moving) return drop(false)
  if (carry && carry.kind !== 'move') return drop(false)
  carry = null
  if (selected.size) change(removeParts(history.present, selected))
}

function paint(color?: string) {
  get('colors').hidePopover()
  const apply = ({ color: _, ...p }: PlacedPart): PlacedPart => (color ? { ...p, color } : p)
  if (carry) {
    carry.parts = carry.parts.map(apply)
    carry.lead = carry.parts.find((p) => p.id === carry!.lead.id)!
    return render()
  }
  if (selectedParts().length) change(putParts(history.present, selectedParts().map(apply)))
}

function nudge(by: Vec3, fine: boolean) {
  if (carry || !selectedParts().length) return
  const step = times(by, fine ? HALF_PITCH / 2 : HALF_PITCH)
  change(putParts(history.present, selectedPiece().map((p) => ({ ...p, position: add(p.position, step) }))))
}

function travel(step: typeof undo) {
  drop(false)
  sayNothing()
  setHistory(step(history))
}

/** Whether the robot moves by itself or by hand, rather than being built. */
const isMoving = () => mode === 'motion' || mode === 'gravity'
const showMoving = (parts: PlacedPart[]) => view.show(parts, selected, null)

function giveUp(error: unknown) {
  console.error(error)
  if (!isMoving()) return
  const failed = mode
  setMode('build')
  say(() => (failed === 'motion' ? t('Motion stopped working. Try it again.') : t('Gravity stopped working. Try it again.')))
}

function takeHold() {
  try {
    const tell = (isStuck: boolean) => say(() => (isStuck ? t("That can't move. What it is joined or geared to holds it in place.") : ''))
    play = startPlay(history.present, library, showMoving, tell, giveUp, left?.stance)
    if (!play.canMove()) say(() => t('Nothing can move here yet. Parts turn on a single pin, on a shaft or in a motor.'))
  } catch (error) {
    giveUp(error)
  }
}

/** Runs a motor, turns it around, and then stops it. */
function switchMotor(id: number) {
  const robot = play ?? fall
  if (!robot || history.present.parts.find((p) => p.id === id)?.part !== MOTOR) return
  const isOn = robot.switchMotor(id)
  say(() => (isOn ? '' : t('This motor has nothing it can turn.')))
}

/** Outlines the next motor, for Enter to run. */
function pickMotor(by: 1 | -1) {
  const { motors } = (play ?? fall)!
  if (!motors.length) return
  const at = motors.findIndex((id) => selected.has(id))
  selected = new Set([motors.at(at < 0 && by < 0 ? -1 : (at + by) % motors.length)!])
  canvas.focus()
  render()
  view.lookNow() // nothing holds still while a motor runs
}

async function letGo() {
  const [model, start] = [history.present, left]
  try {
    const tell = (isStuck: boolean) => say(() => (isStuck ? t('A motor is stuck. What it turns is too heavy, or something is in its way.') : ''))
    const next = await startFall(model, library, showMoving, view.moveBy, tell, giveUp, start?.stance)
    // Gravity may have been turned off meanwhile, and even on again.
    if (mode !== 'gravity' || fall || history.present !== model || left !== start) next.stop()
    else fall = next
  } catch (error) {
    if (mode === 'gravity') giveUp(error) // not Motion, if that was turned on meanwhile
  }
}

function setMode(next: typeof mode) {
  if (next === mode) return
  press = null // or a part being dragged would be picked up again
  selected = new Set()
  drop(false)
  sayNothing()
  if (mode === 'build') buildView = { ...view.getCamera(), spots: view.spotsInView() }
  if (mode === 'steps') steps.close()
  if (mode === 'manual') manual.close()
  const robot = play ?? fall
  // Gravity may not have started yet. Then the robot still stands as it was left before.
  left = next === 'motion' || next === 'gravity' ? (robot ? { stance: robot.stance(), parts: robot.parts() } : left) : null
  fall?.stop()
  play?.stop()
  fall = play = null
  mode = next
  for (const e of document.querySelectorAll<HTMLElement>('[data-mode]')) e.hidden = !e.dataset.mode!.split(' ').includes(mode)
  for (const [id, own] of [['build', 'build'], ['plan', 'steps'], ['book', 'manual'], ['motion', 'motion'], ['gravity', 'gravity']]) button(id).setAttribute('aria-pressed', String(own === mode))
  button('fit').disabled = mode === 'manual'
  view.showFloor(mode === 'build' || isMoving())
  paintView()
  if (mode === 'steps') steps.open(history.present)
  if (mode === 'manual') manual.open(history.present)
  if (mode === 'build' || (isMoving() && !left)) {
    view.setCamera(buildView!)
    view.keepInView(buildView!.spots) // the style may have changed meanwhile
  }
  if (mode === 'motion') takeHold()
  if (mode === 'gravity') void letGo()
  render()
}

function wholeRobot() {
  const { parts, cables } = history.present
  return (play ?? fall)?.parts() ?? left?.parts ?? [...parts, ...layCables(cables, parts, parts, library)]
}

const showAll = () => {
  if (mode === 'steps') steps.fit()
  else view.fit(wholeRobot())
}

// ---- Pointer

type Hit = ReturnType<typeof view.pick>
/**
 * `hit` is what was under the pointer, and `part` or `cable` the same if that can be dragged. Ropes, belts and bands can't.
 * `row` is where the held part was, if dragging lays a row of it. With `around`, the row follows the sprocket it starts on.
 */
let press: { x: number; y: number; hit: Hit; part: Hit; cable: Hit; row: Pose | null; around: boolean; moved: boolean } | null = null

/** What the last press selected. Nothing if it was a drag or placed something, which browsers also count towards a double click. */
let clicked: number | undefined

/** What comes along when a part is Shift-dragged from where it was pressed to where the pointer is now. */
function pulledParts(id: number, from: { x: number; y: number }) {
  const [x, y] = [pointer.x - from.x, pointer.y - from.y]
  const pulled = pullOff(id, history.present.parts, library, (at) => {
    const spot = view.project(at)
    const [left, up] = [from.x - spot.x, from.y - spot.y]
    return (left * x + up * y) / (Math.hypot(left, up) * Math.hypot(x, y)) || 0
  })
  return history.present.parts.filter((p) => pulled.has(p.id))
}

const track = (e: PointerEvent) => {
  const box = canvas.getBoundingClientRect()
  pointer = { x: e.clientX - box.left, y: e.clientY - box.top }
}

canvas.addEventListener(
  'pointerdown',
  (e) => {
    track(e)
    clicked = undefined
    if (e.button !== 0) return
    const hit = carry || wiring || (mode !== 'build' && !isMoving()) ? null : view.pick(pointer.x, pointer.y)
    const cable = history.present.cables?.find((c) => c.id === hit?.id)
    if (canStretch()) aim()
    const isLoose = mode === 'build' || (hit && (play ?? fall)?.take(hit.id, hit.at))
    press = { ...pointer, hit, part: cable || !isLoose ? null : hit, cable: cable && !cable.rope && mode === 'build' ? hit : null, row: canStretch() ? carry!.pose : null, around: e.shiftKey, moved: false }
    // Dragging a part moves it or lays a row of it, and dragging a cable pulls it. Dragging anywhere else turns the camera.
    view.controls.enabled = !press.part && !press.cable && !press.row
    if (!view.controls.enabled) canvas.setPointerCapture(e.pointerId) // so letting go outside the view still counts
  },
  { capture: true },
)

canvas.addEventListener('pointermove', (e) => {
  track(e)
  if (press) press.around = e.shiftKey
  // Shift-drag waits a little longer, to be sure which way the pull goes.
  if (press && Math.hypot(pointer.x - press.x, pointer.y - press.y) > (e.shiftKey ? 12 : 4)) press.moved = true
  if (isMoving()) return press?.moved && press.part ? (play ?? fall)?.pull(view.asDeepAs(pointer.x, pointer.y, press.part.at)) : undefined
  if (press?.moved && press.part && !carry) {
    const { id, at } = press.part
    if (!selected.has(id)) selected = new Set([id])
    const parts = !e.shiftKey ? selectedPiece() : selected.size > 1 ? selectedParts() : pulledParts(id, press)
    pickUp('move', parts, parts.find((p) => p.id === id)!, at)
  }
  if (press?.moved && press.cable && !pull && !wiring) startPull(press.cable.id, press.cable.at)
  if (pull) return aimPull()
  if (carry && (!press || press.part || (press.row && press.moved))) aim()
  if (wiring && (!press || wiring.moving)) aimCable()
})

canvas.addEventListener('pointerup', (e) => {
  track(e)
  const done = press
  press = null
  view.controls.enabled = true
  ;(play ?? fall)?.letGo()
  if (e.button !== 0 || !done) return pull || wiring?.moving ? drop(false) : undefined
  if (isMoving()) return done.moved || !done.hit ? undefined : switchMotor(done.hit.id)
  if (pull) return drop(true)
  if (carry?.kind === 'move' || (done.row && done.moved)) return drop(true)
  if (wiring) {
    aimCable()
    if (wiring.moving) return wiring.over ? plugIn() : drop(false)
    return done.moved ? undefined : plugIn()
  }
  if (done.moved) return aim() // the camera turned, so the held part has moved on screen
  if (mode === 'steps') return steps.click(view.pick(pointer.x, pointer.y)?.id)
  if (carry) {
    aim()
    return drop(true)
  }
  const id = (clicked = done.hit?.id)
  if (!e.shiftKey) selected = new Set(id === undefined ? [] : [id])
  else if (id !== undefined && !selected.delete(id)) selected.add(id)
  render()
})

/** A double click takes everything joined to the part. With Shift, that is added to what was selected. */
canvas.addEventListener('dblclick', (e) => {
  if (clicked === undefined) return
  const piece = joinedTo([clicked], findJoints(history.present.parts, library))
  selected = new Set([...(e.shiftKey ? selected : []), ...piece])
  render()
})

canvas.addEventListener('pointercancel', () => {
  if (press?.row) carry!.parts = [carry!.lead]
  press = null
  view.controls.enabled = true
  ;(play ?? fall)?.letGo()
  if (carry?.kind === 'move' || pull || wiring?.moving) drop(false)
})

// ---- Keys and buttons

/** Keys for everything but building, where parts can't be edited. */
function otherKey(e: KeyboardEvent) {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const inSteps: Record<string, () => void> = {
    ArrowDown: () => (e.altKey ? steps.move(1) : steps.go(1)),
    ArrowRight: () => steps.go(1),
    ArrowUp: () => (e.altKey ? steps.move(-1) : steps.go(-1)),
    ArrowLeft: () => steps.go(-1),
    f: showAll,
  }
  const whileMoving: Record<string, () => void> = {
    ArrowDown: () => pickMotor(1),
    ArrowRight: () => pickMotor(1),
    ArrowUp: () => pickMotor(-1),
    ArrowLeft: () => pickMotor(-1),
    ...(e.target === canvas && !e.repeat && { Enter: () => selected.forEach(switchMotor) }),
  }
  const inStepsWithCtrl: Record<string, () => void> = { z: () => travel(e.shiftKey ? redo : undo), y: () => travel(redo) }
  const isSteps = mode === 'steps'
  const action =
    e.ctrlKey || e.metaKey
      ? key === 's' ? saveFile : isSteps && inStepsWithCtrl[key]
      : key === 'Escape' ? () => setMode('build') : isSteps ? inSteps[key] : ((play ?? fall) && whileMoving[key]) || (isMoving() && key === 'f' && showAll)
  if (!action) return
  e.preventDefault()
  action()
}

window.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement && ['search', 'text'].includes(e.target.type)
  if (typing && e.key !== 'Escape') return
  // Sliders and pick lists use the arrow keys themselves.
  if (e.key.startsWith('Arrow') && (e.target instanceof HTMLSelectElement || (e.target instanceof HTMLInputElement && e.target.type === 'range'))) return
  if (e.key === 'Escape' && document.querySelector(':popover-open')) return // the browser closes it
  const moving = { m: 'motion', g: 'gravity' }[e.key.toLowerCase()]
  if (moving && !e.ctrlKey && !e.metaKey) {
    if (!e.repeat) button(moving).click()
    return
  }
  if (mode !== 'build') return otherKey(e)
  const { right, forward } = view.screenAxes()
  const up: Vec3 = [0, 1, 0]
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const plain: Record<string, () => void> = {
    Escape: () => (carry || wanted || wiring || pull ? drop(false) : ((selected = new Set()), render())),
    Delete: remove,
    Backspace: remove,
    r: () => rotateParts(up, e.shiftKey),
    t: () => tipParts(e.shiftKey),
    y: () => rotateParts(forward, e.shiftKey),
    x: () => carryMirrored(selectedParts()),
    f: showAll,
    e: () => nudge(up, e.shiftKey),
    q: () => nudge(times(up, -1), e.shiftKey),
    PageUp: () => nudge(up, e.shiftKey),
    PageDown: () => nudge(times(up, -1), e.shiftKey),
    ArrowRight: () => nudge(right, e.shiftKey),
    ArrowLeft: () => nudge(times(right, -1), e.shiftKey),
    ArrowUp: () => nudge(forward, e.shiftKey),
    ArrowDown: () => nudge(times(forward, -1), e.shiftKey),
  }
  const withCtrl: Record<string, () => void> = {
    z: () => travel(e.shiftKey ? redo : undo),
    y: () => travel(redo),
    d: () => carryCopies(selectedParts()),
    c: () => (copied = selectedParts()),
    v: () => carryCopies(copied),
    a: () => ((selected = new Set(history.present.parts.map((p) => p.id))), render()),
    s: saveFile,
  }
  const whileWiring: Record<string, () => void> = {
    Tab: () => nextPort(e.shiftKey ? -1 : 1),
    Enter: plugIn,
  }
  const whileHolding: Record<string, () => void> = {
    Tab: () => ((carry!.grip += e.shiftKey ? -1 : 1), aim()),
    Enter: () => drop(true),
  }
  // Tab and Enter only belong to the model while the 3D view has the focus. Elsewhere they work the page.
  const action = e.ctrlKey || e.metaKey ? withCtrl[key] : (e.target === canvas && ((carry && whileHolding[key]) || (wiring && whileWiring[key]))) || plain[key]
  if (!action) return
  e.preventDefault()
  action()
})

// Shift can go down or up in the middle of a drag, while the pointer rests.
for (const type of ['keydown', 'keyup'] as const)
  window.addEventListener(type, (e) => {
    if (e.key !== 'Shift' || !press?.row) return
    press.around = e.shiftKey
    if (press.moved) aim()
  })

const onClick: Record<string, (e: MouseEvent) => void> = {
  new: () => {
    drop(false)
    if (!history.present.parts.length && !history.present.name) return
    change(EMPTY)
    say(() => t('Started a new project. Undo brings back the old one.'))
  },
  choose: () => file.click(),
  clawbot: () => void openProject(clawbot, () => t('Clawbot')),
  basebot: () => void openProject(basebot, () => t('BaseBot')),
  'clawbot-gen1': () => void openProject(clawbotGen1, () => t('Clawbot (1st generation)')),
  'drive-base-gen1': () => void openProject(driveBaseGen1, () => t('Drive base (1st generation)')),
  save: saveFile,
  'see-through': () => {
    setSeeThrough(!view.isSeeThrough())
    localStorage.setItem(SEE_THROUGH_STORE, view.isSeeThrough() ? 'on' : 'off')
    manual.forget()
    if (mode === 'manual') manual.open(history.present)
  },
  undo: () => travel(undo),
  redo: () => travel(redo),
  copy: () => carryCopies(selectedParts()),
  mirror: () => carryMirrored(selectedParts()),
  rotate: (e) => rotateParts([0, 1, 0], e.shiftKey),
  tip: (e) => tipParts(e.shiftKey),
  roll: (e) => rotateParts(view.screenAxes().forward, e.shiftKey),
  original: () => paint(),
  delete: remove,
  'auto-path': resetPath,
  fit: showAll,
  build: () => setMode('build'),
  plan: () => setMode('steps'),
  book: () => setMode('manual'),
  motion: () => setMode(mode === 'motion' ? 'build' : 'motion'),
  gravity: () => setMode(mode === 'gravity' ? 'build' : 'gravity'),
  print: () => window.print(),
  dark: () => {
    const isDark = button('dark').getAttribute('aria-pressed') !== 'true'
    chooseTheme(isDark)
    localStorage.setItem(THEME_STORE, isDark ? 'dark' : 'light')
  },
  language: () => {
    chooseLanguage(language === 'en' ? 'zh-CN' : 'en')
    localStorage.setItem(LANGUAGE_STORE, language)
  },
}
for (const [id, action] of Object.entries(onClick)) button(id).addEventListener('click', action)
file.addEventListener('change', openFile)
stylePicker.addEventListener('change', () => {
  const spots = view.spotsInView()
  view.setStyle(stylePicker.value as Style)
  manual.forget()
  if (mode === 'steps') steps.render()
  if (mode === 'manual') manual.open(history.present)
  render()
  view.keepInView(spots)
  localStorage.setItem(STYLE_STORE, stylePicker.value)
})
lengthPicker.addEventListener('change', () => {
  const picked = pickedCable()!
  const { size: _, ...cable } = picked
  const next = lengthPicker.value ? { ...cable, size: Number(lengthPicker.value) } : cable
  change({ ...history.present, cables: history.present.cables!.map((c) => (c === picked ? next : c)) })
})

for (const [name, color] of Object.entries(COLORS)) {
  const swatch = document.createElement('button')
  swatch.dataset.tip = name
  swatch.setAttribute('aria-label', name)
  swatch.style.background = color
  swatch.addEventListener('click', () => paint(color))
  button('original').before(swatch)
}

/** Each text that stays on the page, as a function that puts it in the chosen language. */
const labels: (() => void)[] = []

/** Names the keys in a tooltip as they are on this computer's keyboard. */
const withKeys = (tip: string) => (navigator.platform.startsWith('Mac') ? tip.replace('Ctrl+', 'Cmd+').replace('Alt+', 'Option+') : tip)

/** Finds the English texts in part of the page, so they follow the language from now on. */
function findLabels(root: Element) {
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = texts.nextNode() as Text | null; node; node = texts.nextNode() as Text | null) {
    const [text, english, whole] = [node, node.data.trim(), node.data]
    if (isWords(english)) labels.push(() => (text.data = whole.replace(english, t(english))))
  }
  for (const element of [root, ...root.querySelectorAll('*')])
    for (const name of ['aria-label', 'data-tip', 'placeholder']) {
      const english = element.getAttribute(name) ?? ''
      if (isWords(english)) labels.push(() => element.setAttribute(name, withKeys(t(english))))
    }
}

function chooseLanguage(next: Language) {
  setLanguage(next)
  document.documentElement.lang = next
  // The button offers the other language, in that language.
  const other = next === 'en' ? 'zh-CN' : 'en'
  Object.assign(button('language'), { lang: other, textContent: other === 'en' ? 'English' : '中文' })
  for (const translate of labels) translate()
  say(said)
  manual.forget()
  if (mode === 'steps') steps.translate()
  if (mode === 'manual') manual.open(history.present)
  render()
}

/** The manual stays light, so it isn't drawn again. */
function chooseTheme(isDark: boolean) {
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light'
  button('dark').setAttribute('aria-pressed', String(isDark))
  paintView()
}

/** The steps are shown as the manual prints them, so the 3D view stays light there. */
function paintView() {
  view.setDark(mode !== 'steps' && button('dark').getAttribute('aria-pressed') === 'true')
}

search.addEventListener('input', () => {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
  // Short numbers are sizes. Only longer ones are looked for in the part number too.
  const matches = ({ search, part }: DOMStringMap) => words.every((w) => search!.includes(w) || (w.length > 2 && part!.includes(w)))
  for (const group of palette.querySelectorAll('details')) {
    const items = [...group.querySelectorAll('li')]
    for (const item of items) item.hidden = !matches(item.querySelector('button')!.dataset)
    const found = items.filter((item) => !item.hidden).length
    group.querySelector('small')!.textContent = String(found)
    group.hidden = !found
    // Searching opens the groups with a match. Clearing it goes back to how they were.
    group.dataset.wasOpen ??= String(group.open)
    group.open = words.length ? true : group.dataset.wasOpen === 'true'
    if (!words.length) delete group.dataset.wasOpen
  }
  get('no-match').hidden = !!palette.querySelector('details:not([hidden])')
  palette.scrollTop = 0
})

window.addEventListener('pagehide', saveNow)
document.addEventListener('visibilitychange', () => document.hidden && saveNow())
window.addEventListener('storage', (e) => {
  if (e.key === STORE) say(() => t('This project was changed in another tab. Reload to see it, or keep working here to replace it.'))
})

// ---- Start

const theme = localStorage.getItem(THEME_STORE)
chooseTheme(theme ? theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches)
findLabels(document.body)
const chosen = localStorage.getItem(LANGUAGE_STORE) ?? navigator.language
chooseLanguage(chosen.startsWith('zh') ? 'zh-CN' : 'en')

/** Lists the parts by group. Only names and thumbnails: a shape is loaded when its part is first used. */
function fillPalette(listings: PartListing[]) {
  for (const [name, parts] of Map.groupBy(listings, (p) => p.group)) {
    const group = document.createElement('details')
    const heading = document.createElement('summary')
    const list = document.createElement('ul')
    heading.append(`${name} `, Object.assign(document.createElement('small'), { textContent: String(parts.length) }))
    for (const part of parts) {
      const item = document.createElement('li')
      const choose = document.createElement('button')
      const picture = document.createElement('img')
      const label = new Text(partName(part))
      labels.push(() => (label.data = partName(part)))
      choose.dataset.part = part.id
      choose.dataset.search = searchWords(part)
      choose.setAttribute('aria-pressed', 'false')
      picture.loading = 'lazy'
      picture.src = pictures.get(part.id)!
      picture.alt = ''
      choose.append(picture, label)
      choose.addEventListener('click', () => takeNew(part.id))
      item.append(choose)
      list.append(item)
    }
    group.append(heading, list)
    findLabels(heading)
    palette.append(group)
  }
}

try {
  const listings: PartListing[] = await read('index.json')
  for (const { id } of listings) pictures.set(id, `/vex-cad/parts/${id}.png`)
  await restore()
  fillPalette(listings)
  chooseLanguage(language) // for the parts just listed
  showAll()
} catch (error) {
  console.error(error)
  say(() => t('No parts to show. Run "npm run convert" first, then reload.'))
}
button('open').disabled = false // any sooner, and the parts of what is opened could not be shown

// Lets the browser test find a snap point on screen.
if (import.meta.env.DEV) {
  const locate = (id: number, connector: number) => {
    const placed = history.present.parts.find((p) => p.id === id)!
    return view.project(inWorld(library.get(placed.part)!.connectors[connector], placed).at)
  }
  const locatePort = (part: number, port: number) => {
    const placed = history.present.parts.filter((p) => p.id === part)
    return view.project(openPorts(placed, [], null)[port].at)
  }
  /** Where a cable is on screen, from 0 at its first end to 1 at the other. */
  const locateCable = (id: number, along: number) => {
    const way = waysOf(history.present.cables, history.present.parts, library).get(id)!
    return view.project(way[Math.round(along * (way.length - 1))])
  }
  Object.assign(window, { studio: { locate, locatePort, locateCable, library, project: () => history.present, joints: () => findJoints(history.present.parts, library), steps: steps.look, faded: () => [...view.blocking()], moving: wholeRobot, onScreen: view.project } })
}
