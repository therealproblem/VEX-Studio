import { asParts, cablesAddedIn, cablesWithin, fitCables, layCables } from '../core/cables.ts'
import { guidesFor, movedBy, planPulls, type Guide } from '../core/explode.ts'
import { language, partName, t } from '../core/language.ts'
import type { Part } from '../core/part.ts'
import { alike, type Camera, type PlacedPart, type Project, type Step } from '../core/project.ts'
import { findJoints } from '../core/snap.ts'
import { addedIn, builtBy } from '../core/steps.ts'
import { stretchTires } from '../core/stretch.ts'
import { add, length, type Vec3 } from '../core/vec.ts'
import type { Planner } from './planner.ts'
import { turned, type View } from './view.ts'
import { brokenSteps, cableTrouble, titleOf } from './words.ts'

/** Sharp enough for print: about 200 dots per inch on A4. */
const PICTURE = { width: 1600, height: 1300 }

// The VEX manual style. Its pages are as large as those of VEX's booklets, and all sizes here are in millimetres on them.
/** About 250 dots per inch. */
const DOTS_PER_MM = 10
/** More kinds of parts than this need the whole width of a page. */
const MOST_IN_HALF = 4
/** More than this take more than one row. */
const MOST_IN_ROW = 12
const LIST_ROWS = 24
/** The outline of a gear with twelve teeth, around the number of a step. */
const GEAR = Array.from({ length: 144 }, (_, i) => {
  const [turn, reach] = [(i / 72) * Math.PI, 40 + 8 * Math.cos((i / 6) * Math.PI)]
  return `${(50 + reach * Math.sin(turn)).toFixed(1)},${(50 - reach * Math.cos(turn)).toFixed(1)}`
}).join(' ')
/** The size a part's name starts with, such as 2x12 or 200mm. "2x Wide" is no size. */
const sizeIn = (name: string) => name.match(/^(\d+x\d+|[\d.]+ ?(mm|毫米)|[\d.]+x?(?= (?!Wide)))/)?.[0] ?? ''

/** Thrown to stop drawing pages that are no longer wanted. */
const STOPPED = new Error('The pages are no longer wanted.')

type Rest<All extends unknown[]> = All extends [unknown, ...infer Others] ? Others : never

/** What the pages are made from. */
interface Book {
  /** The steps of the plan, with the switches on the pages as they are now. */
  steps: Step[]
  parts: Map<number, PlacedPart>
  /** Everything to build with, in order of name. */
  all: PlacedPart[]
  /** Parts with the cables between them. */
  wired: (standing: PlacedPart[]) => PlacedPart[]
  /** What stands after a step, what is new, and the parts to take for it. */
  stepAt: (i: number) => { standing: PlacedPart[]; fresh: Set<number>; needed: PlacedPart[] }
  /** The pictures of a step: with the new parts still off and lines to where they go, then with them on. Only the second if nothing comes off. `sizeOf` tells how large one is that takes this share of the room. */
  shotsOf: (i: number, sizeOf: (share: number) => [width: number, height: number]) => Promise<HTMLElement>
  /** Goes before every picture and page, because once the pages aren't wanted the view is needed elsewhere. */
  goOn: () => void
  /** Adds a page with some of the steps. `make` is told how many pages come before it. */
  addSteps: (which: number[], make: (before: number) => Promise<HTMLElement>) => Promise<void>
}

/** The manual: a page for each step and a list of all parts, printed or saved as PDF by the browser. */
export function createManual(view: View, library: Map<string, Part>, pictures: Map<string, string>, plan: Planner, save: (steps: Step[]) => void) {
  const pages = document.getElementById('pages')!
  const note = document.getElementById('manual-note')!
  const print = document.getElementById('print') as HTMLButtonElement
  /** What the pages show, or are being drawn for. */
  let project: Project | null = null
  let isDone = false
  /** Goes up whenever the pages being drawn are no longer wanted. */
  let run = 0
  /** Pictures in use, to let go of when the pages are. */
  const urls: string[] = []

  const element = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...content: (Node | string)[]) => {
    const made = document.createElement(tag)
    made.className = className
    made.append(...content)
    return made
  }

  function keep(drawing: Blob) {
    urls.push(URL.createObjectURL(drawing))
    return urls.at(-1)!
  }
  const image = (src: string, alt: string) => Object.assign(new Image(), { src, alt })

  /** One line per kind of part, whatever its colour, with a picture and how many. */
  function partsList(parts: PlacedPart[], hasNumbers: boolean) {
    const rows = [...Map.groupBy(parts, (p) => p.part)].map(([part, same]) => {
      const picture = Object.assign(new Image(), { src: pictures.get(part)!, alt: '' })
      return element('li', '', picture, element('b', '', `${same.length} ×`), element('span', '', partName(library.get(part)!), ...(hasNumbers ? [element('small', '', part)] : [])))
    })
    return element('ul', rows.length > 9 ? 'needed small' : 'needed', ...rows)
  }

  /** Adds a page, or puts it in place of an older version. */
  async function addPage(page: HTMLElement, old?: HTMLElement) {
    if (old) old.replaceWith(page)
    else pages.append(page)
    // A picture that isn't ready yet would print as a blank.
    await Promise.all([...page.querySelectorAll('img')].map((img) => img.decode().catch(() => console.error(`No picture: ${img.src}`))))
  }

  function clear() {
    for (const url of urls.splice(0)) URL.revokeObjectURL(url)
    pages.replaceChildren()
  }

  /** A page for each step, then one with all parts. */
  async function drawSheets({ steps, all, stepAt, shotsOf, goOn, addSteps }: Book) {
    const numberOf = (page: number) => element('span', '', t('{0} of {1}', page, steps.length + 1))
    async function sheet(i: number) {
      const step = steps[i]
      const { needed } = stepAt(i)
      const shots = await shotsOf(i, (share) => [PICTURE.width, PICTURE.height * share])
      const lists = [
        ...(step.joins === undefined ? [] : [element('p', 'needed', t('Join piece {0} on.', step.joins))]),
        ...(step.joins === undefined || needed.length ? [partsList(needed, false)] : []),
      ]
      return element('section', 'page', element('h2', '', titleOf(step, i)), element('div', '', ...lists), shots, element('p', 'foot', numberOf(i + 1)))
    }
    for (const i of steps.keys()) await addSteps([i], () => sheet(i))
    goOn()
    const title = element('h2', '', t('All parts ({0})', all.length))
    await addPage(element('section', 'page all', title, partsList(all, true), element('p', 'foot', element('span', '', t('Unofficial. Not made or approved by VEX Robotics.')), numberOf(steps.length + 1))))
  }

  /** Pages like those of VEX's own booklets: a cover, all parts, then the steps two by two. */
  async function drawBooklet({ steps, parts, all, wired, stepAt, shotsOf, goOn, addSteps }: Book) {
    const mm = (size: number) => `calc(${size.toFixed(1)} * var(--mm))`
    const foot = (before: number) => element('p', 'foot', element('span', '', String(before + 1).padStart(2, '0')))

    const drawn = new Map<string, { width: number; height: number; src: string }>()
    /** A part in its own colour, as large as it really is where there is room. */
    async function portrait(placed: PlacedPart, widest: number, highest: number, alt: string) {
      const key = [placed.part, placed.color, widest].join()
      if (!drawn.has(key)) {
        goOn()
        const { drawing, ...size } = await view.partPicture(placed, widest, highest, DOTS_PER_MM)
        drawn.set(key, { ...size, src: keep(drawing) })
      }
      const { width, height, src } = drawn.get(key)!
      const img = image(src, alt)
      Object.assign(img.style, { width: mm(width), height: mm(height) })
      return img
    }

    /** The parts to take for a step, along the top. */
    async function strip(needed: PlacedPart[], joins?: number) {
      const items: HTMLElement[] = []
      for (const same of alike(needed)) {
        const name = partName(library.get(same[0].part)!)
        const size = sizeIn(name)
        const count = element('span', '', ...(size ? [element('i', 'size', size)] : []), element('b', '', `x${same.length}`))
        items.push(element('li', '', await portrait(same[0], 45, 20, ''), count, element('small', '', name.slice(size.length).trim())))
      }
      return element('div', 'strip', ...(joins === undefined ? [] : [element('p', '', t('Join piece {0} on.', joins))]), element('ul', items.length > MOST_IN_ROW ? 'needed many' : 'needed', ...items))
    }

    async function cell(i: number, isAlone: boolean) {
      const step = steps[i]
      const { needed } = stepAt(i)
      const shots = await shotsOf(i, (share) => (isAlone ? [204 * share * DOTS_PER_MM, 102 * DOTS_PER_MM] : [102 * DOTS_PER_MM, 102 * share * DOTS_PER_MM]))

      const number = element('span', 'gear', String(i + 1))
      number.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 100 100" aria-hidden="true"><polygon points="${GEAR}"/></svg>`)
      const label = [step.piece && t('Piece {0}', step.piece), step.name].filter(Boolean).join(t(', '))
      const title = element('h2', '', number, label)
      title.setAttribute('aria-label', titleOf(step, i))
      return element('article', '', await strip(needed, step.joins), title, shots)
    }

    const { drawing: robot } = await view.picture(wired([...parts.values()]), new Set([...parts.keys(), ...all.map((p) => p.id)]), undefined, 1500, 1050, { isCover: true })
    goOn()
    await addPage(element('section', 'page vex cover', element('h2', '', element('b', '', project!.name ?? ''), element('span', '', t('Build instructions'))), image(keep(robot), t('The finished robot')), element('p', '', t('Unofficial. Not made or approved by VEX Robotics.'))))

    const kinds = alike(all)
    for (let from = 0; from < kinds.length; from += LIST_ROWS) {
      const rows: HTMLElement[] = []
      for (const same of kinds.slice(from, from + LIST_ROWS)) {
        const name = partName(library.get(same[0].part)!)
        const size = sizeIn(name)
        const words = element('span', '', ...(size ? [element('i', 'size', size), ' '] : []), name.slice(size.length).trim(), element('small', '', same[0].part))
        rows.push(element('li', '', element('b', '', `${same.length}x`), words, await portrait(same[0], 24, 14, '')))
      }
      goOn()
      await addPage(element('section', 'page vex list', element('h2', '', t('All parts ({0})', all.length)), element('ul', 'needed', ...rows), foot(pages.children.length)))
    }

    const isWide = (i: number) => alike(stepAt(i).needed).length > MOST_IN_HALF
    for (let i = 0; i < steps.length; ) {
      const isAlone = isWide(i) || i + 1 === steps.length || isWide(i + 1)
      const which = isAlone ? [i] : [i, i + 1]
      i += which.length
      await addSteps(which, async (before) => {
        const cells: HTMLElement[] = []
        for (const k of which) cells.push(await cell(k, isAlone))
        return element('section', 'page vex', ...cells, foot(before))
      })
    }
  }

  function setDone(is: boolean) {
    isDone = is
    print.disabled = !is
    for (const made of pages.querySelectorAll('button')) made.disabled = !is
  }

  /** Says that drawing went wrong, unless it was stopped on purpose. `mine` is the run it was for. */
  const giveUp = (mine: number) => (error: unknown) => {
    if (error === STOPPED) return
    console.error(error)
    if (mine !== run) return
    project = null
    note.textContent = t('Something went wrong while making the manual. Go back to Steps, then try Manual again.')
  }

  async function draw(next: Project) {
    const mine = ++run
    const parts = new Map(next.parts.filter((p) => library.has(p.part)).map((p) => [p.id, p]))
    if (!parts.size) return void (note.textContent = t('Nothing here yet. Build something first.'))
    note.textContent = t('Drawing the pages…')
    const answer = await plan(next)
    const steps = [...answer.plan.steps]
    const fits = fitCables(next.cables, next.parts, library)
    const wired = (standing: PlacedPart[]) => [...stretchTires(standing, library), ...layCables(next.cables, standing, next.parts, library)]
    function stepAt(i: number) {
      const fresh = addedIn(steps, i)
      const standing = [...builtBy(steps, i)].map((id) => parts.get(id)!)
      const cables = cablesWithin(next.cables, new Set(standing.map((p) => p.id)))
      for (const c of cables) if (c.ends.some((end) => fresh.has(end.part))) fresh.add(c.id)
      const needed = [...(steps[i].joins === undefined ? steps[i].parts.map((id) => parts.get(id)!) : []), ...asParts(cablesAddedIn(steps, i, next.cables), fits)]
      return { standing, fresh, needed }
    }
    const nameOf = (p: PlacedPart) => partName(library.get(p.part)!)
    const all = [...parts.values(), ...asParts(cablesWithin(next.cables, new Set(parts.keys())), fits)].sort((a, b) => nameOf(a).localeCompare(nameOf(b), language, { numeric: true }))

    const goOn = () => {
      if (mine !== run) throw STOPPED
    }
    goOn() // planning takes a while, and by now the view may be needed elsewhere
    const isFaded = (i: number) => steps[i].seeThrough ?? view.isSeeThrough()
    /** The steps with new parts that are hidden. */
    const blocked = new Set<number>()
    /** What each picture shows, to turn it. `side` is where it is seen from. */
    const shots = new WeakMap<Element, { i: number; side: Vec3; aspect: number; seen: () => PlacedPart[]; draft: (side: Vec3) => Promise<Blob> }>()
    /** A picture for a step, which can be dragged to turn it. `seen` is asked again each time, because cables that aren't on show lose their shape. */
    async function shot(i: number, alt: string, seen: () => PlacedPart[], ...[fresh, from, width, height, options]: Rest<Parameters<View['picture']>>) {
      async function shoot(from?: Camera | Vec3, isDraft = false) {
        goOn()
        const { drawing, isBlocked } = await view.picture(seen(), fresh, from, width, height, { ...options, fades: isFaded(i), isDraft })
        goOn()
        if (isBlocked) blocked.add(i)
        return drawing
      }
      const made = element('div', 'shot', Object.assign(image(keep(await shoot(from)), alt), { draggable: false }))
      const { position, target } = view.getCamera()
      shots.set(made, { i, side: add(position, target, -1), aspect: width / height, seen, draft: (side) => shoot(side, true) })
      return made
    }
    const joints = findJoints([...parts.values()], library)
    const pulls = planPulls(answer.plan, [...parts.values()], library)
    const shotsOf: Book['shotsOf'] = async (i, sizeOf) => {
      const { camera } = steps[i]
      const { standing, fresh } = stepAt(i)
      const off = movedBy(pulls[i], standing.map((p) => p.id), i, 1)
      const still = standing.filter((p) => !length(off.get(p.id)!))
      const isApart = still.length < standing.length
      const cut = async (seen: () => PlacedPart[], from: Camera | Vec3 | undefined, share: number, alt: string, guides?: Guide[]) => {
        const made = await shot(i, alt, seen, fresh, from, ...sizeOf(share), { guides })
        made.style.flexGrow = String(share)
        return made
      }
      const shots: HTMLElement[] = []
      if (isApart) {
        const apart = stretchTires(standing.map((p) => ({ ...p, position: add(p.position, off.get(p.id)!) })), library)
        const side = camera && add(camera.position, camera.target, -1)
        shots.push(await cut(() => [...apart, ...wired(still).slice(still.length)], side, 0.6, '', guidesFor(joints, parts, off, library)))
      }
      const now = view.getCamera()
      shots.push(await cut(() => wired(standing), camera ?? (isApart ? add(now.position, now.target, -1) : undefined), isApart ? 0.4 : 1, t('The robot after step {0}, with the new parts outlined', i + 1)))
      return element('div', 'shots', ...shots)
    }
    const addSteps: Book['addSteps'] = async (which, make) => {
      async function put(old?: HTMLElement) {
        for (const i of which) blocked.delete(i)
        const page = await make(old ? [...pages.children].indexOf(old) : pages.children.length)
        goOn()
        if (which.some((i) => blocked.has(i))) page.querySelector('.foot')!.prepend(switchFor(page))
        for (const i of which) if (steps[i].camera) lastShot(page, i).append(resetFor(page, i))
        page.addEventListener('pointerdown', (e) => startTurn(page, e))
        await addPage(page, old)
        return page
      }
      /** Changes steps on this page, and draws only this page again. */
      async function change(page: HTMLElement, changed: number[], by: Partial<Step>) {
        for (const i of changed) steps[i] = { ...steps[i], ...by }
        project = { ...project!, steps: [...steps] } // so that saving it doesn't draw every page again
        save(project.steps!)
        setDone(false)
        const next = await put(page)
        goOn()
        setDone(true)
        return next
      }
      /** The picture of a whole step. Another can come before it, with the new parts still off. */
      const lastShot = (page: HTMLElement, i: number) => [...page.querySelectorAll('.shot')].findLast((e) => shots.get(e)!.i === i)!
      /** Goes back to the view that is picked automatically, in all pictures of a step. */
      function resetFor(page: HTMLElement, i: number) {
        const made = element('button', 'reset-view', t('Reset view'))
        made.title = t('Pick the view automatically')
        made.disabled = !isDone
        made.addEventListener('click', () => void change(page, [i], { camera: undefined }).catch(giveUp(mine)))
        return made
      }
      /** Turns a picture while it is dragged. Then its step is seen from there in all its pictures. */
      function startTurn(page: HTMLElement, start: PointerEvent) {
        const pressed = start.target as Element
        const made = pressed.closest('button') ? null : pressed.closest<HTMLElement>('.shot')
        const own = made && shots.get(made)
        if (!own || !isDone || start.button || start.pointerType === 'touch') return // touch scrolls the pages
        const img = made.querySelector('img')!
        let isHeld = true
        let side = own.side
        async function turn() {
          setDone(false)
          for (let drawn = own!.side; isHeld || drawn !== side; ) {
            goOn()
            if (drawn === side) {
              await new Promise(requestAnimationFrame)
              continue
            }
            drawn = side
            const src = URL.createObjectURL(await own!.draft(side))
            img.src = src
            await img.decode().catch(() => {}) // only a preview
            URL.revokeObjectURL(src)
          }
          goOn()
          const whole = shots.get(lastShot(page, own!.i))!
          await change(page, [own!.i], { camera: view.cameraFrom(whole.seen(), side, whole.aspect) })
        }
        made.setPointerCapture(start.pointerId)
        made.addEventListener('pointermove', (e) => {
          const [right, down] = [e.clientX - start.clientX, e.clientY - start.clientY]
          const isFirst = side === own.side
          if (!isHeld || (isFirst && Math.hypot(right, down) < 4)) return // a click
          side = turned(own.side, right / made.clientHeight, down / made.clientHeight)
          if (isFirst) turn().catch(giveUp(mine))
        })
        made.addEventListener('lostpointercapture', () => (isHeld = false), { once: true })
      }
      /** Fades what hides the new parts on this page, or doesn't. */
      function switchFor(page: HTMLElement) {
        const isOn = which.some(isFaded)
        const made = element('button', 'see-through', t('See through'))
        made.title = t('Fades what hides the new parts on this page')
        made.setAttribute('aria-pressed', String(isOn))
        made.disabled = !isDone
        made.addEventListener('click', () => {
          change(page, which, { seeThrough: !isOn })
            .then((next) => next.querySelector<HTMLElement>('.see-through')?.focus())
            .catch(giveUp(mine))
        })
        return made
      }
      await put()
    }
    const drawPages = view.getStyle() === 'vex' ? drawBooklet : drawSheets
    await drawPages({ steps, parts, all, wired, stepAt, shotsOf, goOn, addSteps })
    goOn()
    setDone(true)
    const missing = next.parts.length - parts.size
    const { stuck } = answer.plan
    note.textContent = [
      t('{0} pages.', pages.children.length),
      brokenSteps(answer.plan) || (stuck.length && t("Some parts overlap, so step 1 can't be right.")),
      ...(next.cables ?? []).map((c) => cableTrouble(c, next, fits, library)),
      missing && t('{0} parts are missing from your library, so they are left out.', missing),
    ]
      .filter(Boolean)
      .join(' ')
  }

  /** Draws the pages again the next time the manual is opened. */
  function forget() {
    project = null
    run++
  }

  /** Whether the pages show this project, or are being drawn for it. The name is only on the cover. */
  const isShown = (next: Project) => project?.parts === next.parts && project.cables === next.cables && project.steps === next.steps

  return {
    forget,
    open(next: Project) {
      const isSame = isShown(next)
      project = next
      if (isSame) {
        const name = pages.querySelector('.cover b')
        if (name) name.textContent = next.name ?? ''
        return
      }
      setDone(false)
      clear()
      draw(next).catch(giveUp(run))
    },
    close() {
      if (!isDone) forget() // stop drawing: the view is needed elsewhere
    },
  }
}
