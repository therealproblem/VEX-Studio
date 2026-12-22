import type { Part } from '../core/part.ts'
import { commit, EMPTY, nextId, parseProject, putParts, redo, removeParts, undo, type History, type PlacedPart, type Project } from '../core/project.ts'
import { HALF_PITCH } from '../core/shape.ts'
import { findJoints, follow, inWorld, joinedTo, pullOff } from '../core/snap.ts'
import { add, compose, NO_TURN, times, turn, type Vec3 } from '../core/vec.ts'
import { aimCarry, carriedParts, startCarry, turnCarry, type Carry } from './carry.ts'
import { createStepsPanel } from './steps-panel.ts'
import { createView, drawThumbnails } from './view.ts'

const STORE = 'vex-studio.project'
const COLORS = { White: '#f2f2f2', Grey: '#9a9da1', Black: '#2b2d30', Red: '#d22630', Orange: '#ff8200', Yellow: '#ffcd00', Green: '#00933b', Blue: '#0077c8', Purple: '#5f259f', Pink: '#e0458b' }

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const canvas = get<HTMLCanvasElement>('view')
const palette = get('palette')
const search = get<HTMLInputElement>('search')
const file = get<HTMLInputElement>('file')
const button = (id: string) => get<HTMLButtonElement>(id)

const library = new Map<string, Part>()
const pictures = new Map<string, string>()
const view = createView(canvas, library)
const steps = createStepsPanel(view, library, pictures)
let history: History = { past: [], present: EMPTY, future: [] }
let selected = new Set<number>()
let carry: Carry | null = null
let copied: PlacedPart[] = []
let pointer = { x: 0, y: 0 }

// ---- Drawing the current state

const say = (text: string) => (get('message').textContent = text)

function render() {
  const count = history.present.parts.length
  get('saved').textContent = `${count} ${count === 1 ? 'part' : 'parts'}. ${saveState}`
  if (steps.isOpen()) return void (get('hint').textContent = 'Pick a step, or use the arrow keys. Drag to look around, scroll to zoom. Esc goes back to building.')

  const held = carry ? carriedParts(carry) : []
  const parts = putParts(history.present, held).parts
  view.show(parts, carry ? new Set(held.map((p) => p.id)) : selected, carry?.snappedAt ?? null)

  const nothing = !selected.size && !carry
  button('undo').disabled = !history.past.length
  button('redo').disabled = !history.future.length
  button('copy').disabled = !selected.size || !!carry
  for (const id of ['rotate', 'tip', 'delete']) button(id).disabled = nothing
  for (const b of get('colors').querySelectorAll('button')) b.disabled = nothing
  for (const b of palette.querySelectorAll('button'))
    b.setAttribute('aria-pressed', String(carry?.kind === 'new' && carry.lead.part === b.dataset.part))

  get('hint').textContent = carry
    ? 'Click to place. R rotate, T tip over, Tab next hole, Esc stop.'
    : selected.size
      ? 'Drag to move. Shift-drag splits it: what you pull away from stays. Arrow keys nudge, E and Q raise and lower, R rotate, T tip over.'
      : 'Pick a part on the left. Drag empty space to look around, scroll to zoom.'
}

// ---- Saving

let saveState = ''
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

function setHistory(next: History) {
  history = next
  const ids = new Set(history.present.parts.map((p) => p.id))
  selected = new Set([...selected].filter((id) => ids.has(id)))
  if (history.present !== lastSaved) saveState = 'Saving…'
  clearTimeout(saveTimer)
  saveTimer = window.setTimeout(saveNow, 300)
  render()
}

const change = (next: Project) => {
  say('')
  setHistory(commit(history, next))
}

function mentionMissing(project: Project) {
  const missing = project.parts.filter((p) => !library.has(p.part))
  if (missing.length)
    say(`${missing.length} ${missing.length === 1 ? 'part' : 'parts'} can't be shown. Missing from your library: ${[...new Set(missing.map((p) => p.part))].join(', ')}`)
}

function restore() {
  const text = localStorage.getItem(STORE)
  if (!text) return
  try {
    history = { past: [], present: parseProject(text), future: [] }
    lastSaved = history.present
    saveState = 'Saved in this browser'
    mentionMissing(history.present)
  } catch (error) {
    localStorage.setItem(`${STORE}.damaged`, text) // keep it: the next save would overwrite it
    say(`Your last project couldn't be opened. ${(error as Error).message}`)
  }
}

function saveFile() {
  const link = document.createElement('a')
  link.href = URL.createObjectURL(new Blob([JSON.stringify(history.present)], { type: 'application/json' }))
  link.download = 'robot.vexstudio.json'
  link.click()
  URL.revokeObjectURL(link.href)
}

async function openFile() {
  const chosen = file.files?.[0]
  file.value = '' // so the same file can be chosen again
  if (!chosen) return
  try {
    const project = parseProject(await chosen.text())
    drop(false)
    change(project)
    say(`Opened ${chosen.name}. Undo brings back what you had.`)
    mentionMissing(project)
    view.fit(project.parts)
  } catch (error) {
    say((error as Error).message)
  }
}

// ---- Editing

const selectedParts = () => history.present.parts.filter((p) => selected.has(p.id))

/** The selected parts and everything joined to them. Moving and turning work on this, so joints never come apart by accident. */
function selectedPiece() {
  const piece = joinedTo(selected, findJoints(history.present.parts, library))
  return history.present.parts.filter((p) => piece.has(p.id))
}

function pickUp(kind: Carry['kind'], parts: PlacedPart[], lead: PlacedPart, grabbed: Vec3 | null = null) {
  carry = startCarry(kind, parts, lead, grabbed, history.present.parts, library)
  aim()
}

function aim() {
  if (carry) aimCarry(carry, view, library, pointer.x, pointer.y)
  render()
}

/** Lets go of the held parts, keeping them where they are or putting everything back. */
function drop(keep: boolean) {
  if (!carry) return
  const done = carry
  carry = null
  if (!keep) return render()
  const parts = carriedParts(done)
  // After a move, stay on the part that was picked: Delete and colours must not hit the whole piece.
  if (done.kind !== 'move') selected = new Set(parts.map((p) => p.id))
  change(putParts(history.present, parts))
  if (done.kind !== 'new') return
  // Keep handing out the same part, turned the same way.
  const next = { ...done.lead, id: nextId(history.present) }
  pickUp('new', [next], next)
  Object.assign(carry!, { rotation: done.rotation, spin: done.spin, flip: done.flip, grip: done.grip })
  aim()
}

function takeNew(part: string) {
  const id = nextId(history.present)
  const isSame = carry?.kind === 'new' && carry.lead.part === part
  carry = null
  if (isSame) return render()
  selected = new Set()
  pointer = { x: canvas.clientWidth / 2, y: canvas.clientHeight / 2 }
  const placed: PlacedPart = { id, part, position: [0, 0, 0], rotation: NO_TURN }
  pickUp('new', [placed], placed)
  canvas.focus()
}

function carryCopies(parts: PlacedPart[]) {
  if (!parts.length) return
  drop(false)
  const first = nextId(history.present)
  const copies = parts.map((p, i) => ({ ...p, id: first + i }))
  pickUp('copy', copies, copies.at(-1)!)
}

/** Turns the selected piece around the selected part. */
function turnSelection(axis: Vec3, radians: number) {
  const lead = selectedParts().at(-1)
  if (!lead) return
  const to = { position: lead.position, rotation: compose(turn(axis, radians), lead.rotation) }
  change(putParts(history.present, selectedPiece().map((p) => follow(p, lead, to))))
}

const angle = (fine: boolean) => (fine ? Math.PI / 12 : Math.PI / 2)

function rotateParts(fine: boolean) {
  if (!carry) return turnSelection([0, 1, 0], angle(fine))
  turnCarry(carry, turn([0, 1, 0], angle(fine)), angle(fine))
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
  if (carry && carry.kind !== 'move') return drop(false)
  carry = null
  if (selected.size) change(removeParts(history.present, selected))
}

function paint(color: string | undefined) {
  const apply = ({ color: _, ...p }: PlacedPart): PlacedPart => (color ? { ...p, color } : p)
  if (carry) {
    carry.parts = carry.parts.map(apply)
    carry.lead = carry.parts.find((p) => p.id === carry!.lead.id)!
    return render()
  }
  change(putParts(history.present, selectedParts().map(apply)))
}

function nudge(by: Vec3, fine: boolean) {
  if (carry || !selected.size) return
  const step = times(by, fine ? HALF_PITCH / 2 : HALF_PITCH)
  change(putParts(history.present, selectedPiece().map((p) => ({ ...p, position: add(p.position, step) }))))
}

function travel(step: typeof undo) {
  drop(false)
  say('')
  setHistory(step(history))
}

/** Switches between building and looking at the steps. Nothing can be edited while the steps are open. */
function openSteps(isOpen: boolean) {
  drop(false)
  selected = new Set()
  say('')
  get('parts-panel').hidden = isOpen
  for (const bar of document.querySelectorAll<HTMLElement>('[role=toolbar]:not([aria-label=View])')) bar.hidden = isOpen
  button('build').setAttribute('aria-pressed', String(!isOpen))
  button('plan').setAttribute('aria-pressed', String(isOpen))
  view.showFloor(!isOpen)
  if (isOpen) steps.open(history.present)
  else steps.close()
  render()
  showAll()
}

const showAll = () => (steps.isOpen() ? steps.fit() : view.fit(history.present.parts))

// ---- Pointer

let press: { x: number; y: number; part: ReturnType<typeof view.pick>; moved: boolean } | null = null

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
    if (e.button !== 0 || steps.isOpen()) return
    press = { ...pointer, part: carry ? null : view.pick(pointer.x, pointer.y), moved: false }
    // Dragging a part moves it. Dragging anywhere else turns the camera.
    view.controls.enabled = !press.part
    if (press.part) canvas.setPointerCapture(e.pointerId) // so letting go outside the view still counts
  },
  { capture: true },
)

canvas.addEventListener('pointermove', (e) => {
  track(e)
  // Shift-drag waits a little longer, to be sure which way the pull goes.
  if (press && Math.hypot(pointer.x - press.x, pointer.y - press.y) > (e.shiftKey ? 12 : 4)) press.moved = true
  if (press?.moved && press.part && !carry) {
    const { id, at } = press.part
    if (!selected.has(id)) selected = new Set([id])
    const parts = !e.shiftKey ? selectedPiece() : selected.size > 1 ? selectedParts() : pulledParts(id, press)
    pickUp('move', parts, parts.find((p) => p.id === id)!, at)
  }
  if (carry && (!press || press.part)) aim()
})

canvas.addEventListener('pointerup', (e) => {
  track(e)
  const done = press
  press = null
  view.controls.enabled = true
  if (e.button !== 0 || !done) return
  if (carry?.kind === 'move') return drop(true)
  if (done.moved) return aim() // the camera turned, so the held part has moved on screen
  if (carry) {
    aim()
    return drop(true)
  }
  const id = done.part?.id
  if (!e.shiftKey) selected = new Set(id === undefined ? [] : [id])
  else if (id !== undefined && !selected.delete(id)) selected.add(id)
  render()
})

canvas.addEventListener('pointercancel', () => {
  press = null
  view.controls.enabled = true
  if (carry?.kind === 'move') drop(false)
})

// ---- Keys and buttons

function stepsKey(e: KeyboardEvent) {
  const actions: Record<string, () => void> = {
    ArrowDown: () => steps.go(1),
    ArrowRight: () => steps.go(1),
    ArrowUp: () => steps.go(-1),
    ArrowLeft: () => steps.go(-1),
    Escape: () => openSteps(false),
    f: showAll,
  }
  const isSave = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's'
  const isSlider = e.target instanceof HTMLInputElement && e.key.startsWith('Arrow')
  const action = isSave ? saveFile : e.ctrlKey || e.metaKey || isSlider ? undefined : actions[e.key]
  if (!action) return
  e.preventDefault()
  action()
}

window.addEventListener('keydown', (e) => {
  const typing = e.target instanceof HTMLInputElement && e.target.type === 'search'
  if (typing && e.key !== 'Escape') return
  if (steps.isOpen()) return stepsKey(e)
  const { right, forward } = view.screenAxes()
  const up: Vec3 = [0, 1, 0]
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const plain: Record<string, () => void> = {
    Escape: () => (carry ? drop(false) : ((selected = new Set()), render())),
    Delete: remove,
    Backspace: remove,
    r: () => rotateParts(e.shiftKey),
    t: () => tipParts(e.shiftKey),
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
  const whileHolding: Record<string, () => void> = {
    Tab: () => ((carry!.grip += e.shiftKey ? -1 : 1), aim()),
    Enter: () => drop(true),
  }
  // Tab and Enter only belong to the model while the 3D view has the focus. Elsewhere they work the page.
  const action = e.ctrlKey || e.metaKey ? withCtrl[key] : (carry && e.target === canvas && whileHolding[key]) || plain[key]
  if (!action) return
  e.preventDefault()
  action()
})

const onClick: Record<string, (e: MouseEvent) => void> = {
  new: () => {
    drop(false)
    if (!history.present.parts.length) return
    change(EMPTY)
    say('Started a new project. Undo brings back the old one.')
  },
  open: () => file.click(),
  save: saveFile,
  undo: () => travel(undo),
  redo: () => travel(redo),
  copy: () => carryCopies(selectedParts()),
  rotate: (e) => rotateParts(e.shiftKey),
  tip: (e) => tipParts(e.shiftKey),
  delete: remove,
  fit: showAll,
  build: () => steps.isOpen() && openSteps(false),
  plan: () => steps.isOpen() || openSteps(true),
}
for (const [id, action] of Object.entries(onClick)) button(id).addEventListener('click', action)
file.addEventListener('change', openFile)

for (const [name, color] of [['Original', undefined], ...Object.entries(COLORS)] as [string, string | undefined][]) {
  const swatch = document.createElement('button')
  swatch.title = name
  swatch.setAttribute('aria-label', name)
  if (color) swatch.style.background = color
  else swatch.textContent = name
  swatch.addEventListener('click', () => paint(color))
  get('colors').append(swatch)
}

search.addEventListener('input', () => {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
  let found = 0
  for (const item of palette.querySelectorAll('li')) {
    const text = item.textContent!.toLowerCase() + ' ' + item.querySelector('button')!.dataset.part
    item.hidden = !words.every((w) => text.includes(w))
    if (!item.hidden) found++
  }
  palette.querySelector('p')?.remove()
  if (!found) palette.append(Object.assign(document.createElement('p'), { textContent: 'No parts match.' }))
})

window.addEventListener('pagehide', saveNow)
document.addEventListener('visibilitychange', () => document.hidden && saveNow())
window.addEventListener('storage', (e) => {
  if (e.key === STORE) say('This project was changed in another tab. Reload to see it, or keep working here to replace it.')
})

// ---- Start

// shortcut: loads every part up front, load them on demand once the full library is in.
async function loadLibrary() {
  const read = async (path: string) => {
    const response = await fetch(`/vex-cad/parts/${path}`)
    if (!response.ok) throw new Error(`${path}: ${response.status}`)
    return response.json()
  }
  const parts: Part[] = await Promise.all(((await read('index.json')) as string[]).map((id) => read(`${id}.json`)))
  for (const [id, picture] of drawThumbnails(parts)) pictures.set(id, picture)
  for (const part of parts) {
    library.set(part.id, part)
    const item = document.createElement('li')
    const choose = document.createElement('button')
    const picture = document.createElement('img')
    choose.dataset.part = part.id
    picture.src = pictures.get(part.id)!
    picture.alt = ''
    choose.append(picture, part.name)
    choose.addEventListener('click', () => takeNew(part.id))
    item.append(choose)
    palette.append(item)
  }
}

try {
  await loadLibrary()
  restore()
  render()
  view.fit(history.present.parts)
} catch (error) {
  console.error(error)
  say('No parts to show. Run "npm run convert" first, then reload.')
}

// Lets the browser test find a snap point on screen.
if (import.meta.env.DEV) {
  const locate = (id: number, connector: number) => {
    const placed = history.present.parts.find((p) => p.id === id)!
    return view.project(inWorld(library.get(placed.part)!.connectors[connector], placed).at)
  }
  Object.assign(window, { studio: { locate, library, project: () => history.present, joints: () => findJoints(history.present.parts, library), steps: steps.look } })
}
