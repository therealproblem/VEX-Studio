import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { isCableShape } from '../core/cables.ts'
import type { Part } from '../core/part.ts'
import type { Camera, PlacedPart } from '../core/project.ts'
import type { Vec3 } from '../core/vec.ts'
import { createDrawing, drawnMaterial, FADED_MARK, isDrawn, MARK, markOf, type Style } from './drawing.ts'
import { createFloor } from './floor.ts'

/** The camera comes no closer than this when it fits parts into the view. Millimetres. */
const CLOSEST = 100
/** Without perspective, what is behind the camera is on show too, so aiming starts this far back. Millimetres. */
const FAR_BACK = 100_000
/** Where to look at a step from: the usual side, then the others from above, then from below. A lower weight needs to show more. */
const SIDES = [
  { height: 170, turns: [0], weight: 2 },
  { height: 170, turns: [1, 2, 3, 4, 5, 6, 7], weight: 1.2 },
  { height: -170, turns: [0, 1, 2, 3, 4, 5, 6, 7], weight: 1 },
].flatMap(({ height, turns, weight }) =>
  turns.map((turn) => ({ from: new THREE.Vector3(140, height, 260).applyAxisAngle(new THREE.Vector3(0, 1, 0), (turn * Math.PI) / 4), weight })),
)

/** Ends the name of a batch of faded copies. They are drawn apart from the solid ones, because only they are see-through. */
const FADED = ' faded'

/** One stretch of a part's surface. Only the largest takes the colour the user picks. */
interface Layer {
  geometry: THREE.BufferGeometry
  color: THREE.Color
}

function buildLayers(part: Part): Layer[] {
  const position = new THREE.Float32BufferAttribute(part.positions, 3)
  const normal = new THREE.Float32BufferAttribute(part.normals, 3)
  const byColor = new Map<string, number[]>()
  for (const { start, count, color } of part.colors) {
    const key = color.join()
    const indices = byColor.get(key) ?? []
    byColor.set(key, indices)
    for (let i = start; i < start + count; i++) indices.push(part.indices[i])
  }
  return [...byColor]
    .sort((a, b) => b[1].length - a[1].length)
    .map(([key, indices]) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', position)
      geometry.setAttribute('normal', normal)
      geometry.setIndex(indices)
      const [r, g, b] = key.split(',').map(Number)
      return { geometry, color: new THREE.Color(r, g, b) }
    })
}

function addLights(scene: THREE.Scene) {
  const sky = new THREE.HemisphereLight('#ffffff', '#9aa3b2', 2.2)
  scene.add(sky)
  const sun = new THREE.DirectionalLight('#ffffff', 1.8)
  sun.position.set(1, 2, 1.5)
  scene.add(sun)
  return { sky, sun }
}

const matrixOf = ({ position, rotation }: PlacedPart) =>
  new THREE.Matrix4().compose(new THREE.Vector3(...position), new THREE.Quaternion(...rotation), new THREE.Vector3(1, 1, 1))

export type View = ReturnType<typeof createView>

export function createView(canvas: HTMLCanvasElement, library: Map<string, Part>) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
  renderer.setClearColor(0, 0)
  const scene = new THREE.Scene()
  const { sky, sun } = addLights(scene)
  const floor = createFloor()
  floor.renderOrder = -1 // so it shows through faded parts
  scene.add(floor)

  const camera = new THREE.PerspectiveCamera(40, 1, 1, 100_000)
  camera.position.copy(SIDES[0].from)
  const controls = new OrbitControls(camera, canvas)
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.ROTATE }

  /** Draws one frame soon, only when something changed, so an idle page costs nothing. */
  const { draw, flatten } = createDrawing(renderer)
  let style: Style = 'standard'
  let hasNew = false
  let queued = false
  function redraw() {
    if (queued) return
    queued = true
    requestAnimationFrame(() => {
      queued = false
      drawNow()
    })
  }
  function drawNow() {
    if (isDrawn(style)) draw(scene, camera, controls.target, style, hasNew)
    else renderer.render(scene, camera)
  }
  controls.addEventListener('change', redraw)
  /** Drawn lines have no smoothing of their own, so they are drawn larger and shrunk by the browser. */
  const sharpness = () => (isDrawn(style) ? Math.min(devicePixelRatio + 1, 3) : Math.min(devicePixelRatio, 1.5))
  function resize() {
    const { clientWidth, clientHeight } = canvas
    const size = renderer.getSize(new THREE.Vector2())
    const isSame = clientWidth === size.x && clientHeight === size.y && renderer.getPixelRatio() === sharpness()
    if (!clientWidth || !clientHeight || isSame) return
    renderer.setPixelRatio(sharpness()) // pictures for the manual change it
    renderer.setSize(clientWidth, clientHeight, false)
    camera.aspect = clientWidth / clientHeight
    camera.updateProjectionMatrix()
    redraw()
  }
  new ResizeObserver(resize).observe(canvas)

  /** Each shape is stored once and drawn in one go for all its copies. */
  const batches = new Map<string, { layers: Layer[]; meshes: THREE.InstancedMesh[]; room: number; ids: number[]; fresh: number }>()
  function materialOf(color: THREE.ColorRepresentation, batch: string) {
    if (isDrawn(style)) return drawnMaterial(color)
    const look = { color, ...(batch.endsWith(FADED) && { transparent: true, opacity: 0.35 }) }
    return style === 'realistic'
      ? new THREE.MeshPhysicalMaterial({ ...look, roughness: 0.42, clearcoat: 0.35, clearcoatRoughness: 0.25 })
      : new THREE.MeshStandardMaterial({ ...look, roughness: 0.6 })
  }

  function grow(id: string, needed: number) {
    const batch = batches.get(id) ?? { layers: buildLayers(library.get(id.replace(FADED, ''))!), meshes: [], room: 0, ids: [], fresh: 0 }
    batches.set(id, batch)
    if (batch.room >= needed) return batch
    for (const mesh of batch.meshes) {
      scene.remove(mesh)
      mesh.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    batch.room = Math.max(8, needed * 2)
    const marks = new THREE.InstancedBufferAttribute(new Float32Array(batch.room * 2), 2)
    batch.meshes = batch.layers.map(({ geometry, color }, i) => {
      geometry.setAttribute(MARK, marks)
      const mesh = new THREE.InstancedMesh(geometry, materialOf(i ? color : '#ffffff', id), batch.room)
      mesh.userData.part = id
      scene.add(mesh)
      return mesh
    })
    return batch
  }

  const outline = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: '#1f5fbf' }))
  outline.frustumCulled = false
  scene.add(outline)
  const boxEdges = new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)).getAttribute('position')

  /** Has no copies, but the drawn styles only draw instanced meshes. */
  const marker = new THREE.InstancedMesh<THREE.SphereGeometry, THREE.Material>(new THREE.SphereGeometry(1.6, 16, 12), new THREE.Material(), 1)
  marker.frustumCulled = false
  marker.renderOrder = 1
  scene.add(marker)

  /** Dots on the ports a cable can go in. */
  const dots = new THREE.InstancedMesh<THREE.SphereGeometry, THREE.Material>(new THREE.SphereGeometry(2.4, 16, 12), new THREE.Material(), 0)
  dots.frustumCulled = false
  scene.add(dots)

  function showPorts(spots: Vec3[]) {
    if (dots.instanceMatrix.count < spots.length) {
      dots.dispose()
      dots.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(spots.length * 16), 16)
    }
    spots.forEach((at, i) => dots.setMatrixAt(i, new THREE.Matrix4().makeTranslation(...at)))
    dots.count = spots.length
    dots.instanceMatrix.needsUpdate = true
    dots.computeBoundingSphere()
    redraw()
  }

  const guides = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.4, 0.4, 1, 8), drawnMaterial('#e0127c', true), 0)
  for (const { geometry } of [guides, dots, marker]) geometry.setAttribute(MARK, new THREE.InstancedBufferAttribute(new Float32Array(2), 2, false, 1e9)) // the same for all
  scene.add(guides)

  function showGuides(lines: [Vec3, Vec3][]) {
    if (guides.instanceMatrix.count < lines.length) {
      guides.dispose()
      guides.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(lines.length * 2 * 16), 16)
    }
    lines.forEach(([from, to], i) => {
      const [a, b] = [new THREE.Vector3(...from), new THREE.Vector3(...to)]
      const along = b.clone().sub(a)
      const length = along.length()
      const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize())
      guides.setMatrixAt(i, new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), turn, new THREE.Vector3(1, length, 1)))
    })
    guides.count = lines.length
    guides.instanceMatrix.needsUpdate = true
    guides.computeBoundingSphere()
  }

  /**
   * Shows these parts, outlines the selected ones, and marks where a carried part has snapped.
   * `lines` show where parts go. Only the drawn styles have them. The parts in `faded` can be seen through.
   */
  function show(parts: PlacedPart[], selected: Set<number>, snappedAt: Vec3 | null, lines: [Vec3, Vec3][] = [], faded = new Set<number>()) {
    hasNew = parts.some((p) => selected.has(p.id))
    showGuides(isDrawn(style) ? lines : [])
    const byShape = Map.groupBy(
      parts.filter((p) => library.has(p.part)),
      (p) => p.part + (faded.has(p.id) ? FADED : ''),
    )
    for (const id of new Set([...batches.keys(), ...byShape.keys()])) {
      // Selected ones go first, so they can also be drawn without the rest.
      const [chosen, others] = [true, false].map((is) => (byShape.get(id) ?? []).filter((p) => selected.has(p.id) === is))
      const placed = [...chosen, ...others]
      const batch = grow(id, placed.length)
      batch.ids = placed.map((p) => p.id)
      batch.fresh = chosen.length
      placed.forEach((p, i) => {
        const matrix = matrixOf(p)
        for (const mesh of batch.meshes) mesh.setMatrixAt(i, matrix)
        batch.layers[0].geometry.getAttribute(MARK).setXY(i, markOf(p.id), faded.has(p.id) ? FADED_MARK : Number(selected.has(p.id)))
        batch.meshes[0].setColorAt(i, p.color ? new THREE.Color(p.color) : batch.layers[0].color)
      })
      batch.layers[0].geometry.getAttribute(MARK).needsUpdate = true
      for (const mesh of batch.meshes) {
        mesh.count = placed.length
        mesh.instanceMatrix.needsUpdate = true
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
        mesh.computeBoundingSphere()
      }
    }

    // Each cable has a shape of its own, which is no use once the cable has moved.
    for (const [id, batch] of batches) {
      if (!isCableShape(id) || batch.ids.length) continue
      for (const mesh of batch.meshes) {
        scene.remove(mesh)
        mesh.dispose()
        ;(mesh.material as THREE.Material).dispose()
      }
      for (const { geometry } of batch.layers) geometry.dispose()
      batches.delete(id)
      library.delete(id)
    }

    const corners: number[] = []
    const point = new THREE.Vector3()
    for (const p of parts) {
      const shape = library.get(p.part)
      if (isDrawn(style) || !shape || !selected.has(p.id)) continue
      const box = new THREE.Box3(new THREE.Vector3(...shape.box[0]), new THREE.Vector3(...shape.box[1])).expandByScalar(0.4)
      const [size, center] = [box.getSize(new THREE.Vector3()), box.getCenter(new THREE.Vector3())]
      const matrix = matrixOf(p)
      for (let i = 0; i < boxEdges.count; i++) {
        point.fromBufferAttribute(boxEdges, i).multiply(size).add(center).applyMatrix4(matrix)
        corners.push(point.x, point.y, point.z)
      }
    }
    outline.geometry.dispose()
    outline.geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(corners, 3))

    marker.visible = snappedAt !== null
    if (snappedAt) marker.position.set(...snappedAt)
    redraw()
  }

  /** The camera as the style shows it. */
  const eye = () => (isDrawn(style) ? flatten(camera, controls.target) : camera)
  const raycaster = new THREE.Raycaster()
  function aim(x: number, y: number) {
    const pointer = new THREE.Vector2((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2)
    raycaster.setFromCamera(pointer, eye())
    if (isDrawn(style)) raycaster.ray.recast(-FAR_BACK)
  }

  /** The part under a point on the canvas. */
  function pick(x: number, y: number): { id: number; at: Vec3 } | null {
    aim(x, y)
    const meshes = [...batches.values()].flatMap((b) => b.meshes)
    const hit = raycaster.intersectObjects(meshes, false)[0]
    if (!hit) return null
    return { id: batches.get(hit.object.userData.part)!.ids[hit.instanceId!], at: hit.point.toArray() }
  }

  /** Where the pointer meets the level plane at `height`, or null if it points at the sky or far away. */
  function onLevel(x: number, y: number, height: number): Vec3 | null {
    aim(x, y)
    const { origin, direction } = raycaster.ray
    const reach = (height - origin.y) / direction.y
    const limit = Math.max(3000, 3 * camera.position.distanceTo(controls.target)) // zoomed out, everything is far
    const fromCamera = isDrawn(style) ? Math.abs(reach - FAR_BACK) : reach
    return reach > 0 && fromCamera < limit ? raycaster.ray.at(reach, new THREE.Vector3()).toArray() : null
  }

  /** The point from `from` to `to` that is closest to what the pointer is over. */
  function onLine(x: number, y: number, from: Vec3, to: Vec3): Vec3 {
    aim(x, y)
    const spot = new THREE.Vector3()
    raycaster.ray.distanceSqToSegment(new THREE.Vector3(...from), new THREE.Vector3(...to), undefined, spot)
    return spot.toArray()
  }

  /** Canvas position of a point, and its distance from the camera. */
  function project(at: Vec3) {
    const point = new THREE.Vector3(...at)
    const depth = point.distanceTo(camera.position)
    point.project(eye())
    return { x: ((point.x + 1) / 2) * canvas.clientWidth, y: ((1 - point.y) / 2) * canvas.clientHeight, depth, visible: isDrawn(style) || point.z < 1 }
  }

  /** Whether nothing but cables, faded parts and the parts in `ignore` hides a point. `slack` is how far inside its own part it may be, in mm. */
  function canSee(at: Vec3, slack: number, ignore: Set<number>): boolean {
    const [point, sight] = [new THREE.Vector3(...at), new THREE.Vector3(...lookFrom(at))]
    const away = isDrawn(style) ? FAR_BACK : point.distanceTo(camera.position)
    const reach = away - slack
    const ray = new THREE.Ray(point.addScaledVector(sight, -away), sight)
    // Not three's raycaster: that goes on to find every hit on every part, which takes far too long in a big robot.
    const own = new THREE.Ray()
    const matrix = new THREE.Matrix4()
    const [a, b, c, spot] = [0, 1, 2, 3].map(() => new THREE.Vector3())
    const isNear = (hit: THREE.Vector3 | null) => hit !== null && hit.distanceTo(own.origin) <= reach
    for (const [id, { meshes, ids }] of batches) {
      if (isCableShape(id) || id.endsWith(FADED)) continue
      const { box, positions, indices } = library.get(id)!
      const bounds = new THREE.Box3(new THREE.Vector3(...box[0]), new THREE.Vector3(...box[1]))
      for (const [i, part] of ids.entries()) {
        if (ignore.has(part)) continue
        meshes[0].getMatrixAt(i, matrix)
        own.copy(ray).applyMatrix4(matrix.invert())
        if (!bounds.containsPoint(own.origin) && !isNear(own.intersectBox(bounds, spot))) continue
        for (let t = 0; t < indices.length; t += 3) {
          a.fromArray(positions, indices[t] * 3)
          b.fromArray(positions, indices[t + 1] * 3)
          c.fromArray(positions, indices[t + 2] * 3)
          if (isNear(own.intersectTriangle(a, b, c, !isDrawn(style), spot))) return false
        }
      }
    }
    return true
  }

  function lookFrom(at: Vec3): Vec3 {
    if (isDrawn(style)) return camera.getWorldDirection(new THREE.Vector3()).toArray()
    return new THREE.Vector3(...at).sub(camera.position).normalize().toArray()
  }

  /** Level directions closest to the camera's right and forward, so "left" means left on screen. */
  function screenAxes(): { right: Vec3; forward: Vec3 } {
    const away = controls.target.clone().sub(camera.position)
    const forward: Vec3 = Math.abs(away.x) > Math.abs(away.z) ? [Math.sign(away.x), 0, 0] : [0, 0, Math.sign(away.z) || -1]
    return { forward, right: [-forward[2], 0, forward[0]] }
  }

  const cornersOf = (parts: PlacedPart[]) =>
    parts.flatMap((p) => {
      const box = library.get(p.part)?.box
      const matrix = matrixOf(p)
      return box ? [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(box[i & 1][0], box[(i >> 1) & 1][1], box[i >> 2][2]).applyMatrix4(matrix)) : []
    })

  const fit = (parts: PlacedPart[]) => fitCorners(cornersOf(parts), camera.position.clone().sub(controls.target))

  /** Moves the camera back or forth until everything between these corners fills the view, looking from `side`. */
  function fitCorners(corners: THREE.Vector3[], side: THREE.Vector3) {
    resize()
    if (!corners.length) return
    const center = new THREE.Box3().setFromPoints(corners).getCenter(controls.target)
    camera.position.copy(center).add(side)
    camera.lookAt(center)
    const toCamera = camera.quaternion.clone().invert()
    const up = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * 0.88 // the rest is margin
    const point = new THREE.Vector3()
    const reach = corners.map((corner) => {
      const { x, y, z } = point.copy(corner).sub(center).applyQuaternion(toCamera)
      // Drawn styles have no perspective, so what is nearer isn't larger.
      return (isDrawn(style) ? 0 : z) + Math.max(Math.abs(y) / up, Math.abs(x) / (up * camera.aspect))
    })
    camera.position.copy(center).add(side.clone().setLength(reach.reduce((most, r) => Math.max(most, r), CLOSEST)))
    controls.update()
    redraw()
  }

  const getCamera = (): Camera => ({ position: camera.position.toArray(), target: controls.target.toArray(), aspect: camera.aspect })

  function setCamera({ position, target, aspect }: Camera) {
    resize()
    controls.target.set(...target)
    // In a narrower view, step back so that nothing is cut off at the sides.
    camera.position.set(...position).sub(controls.target).multiplyScalar(Math.max(1, aspect / camera.aspect)).add(controls.target)
    controls.update()
    redraw()
  }

  /** Small pictures next to each other, one for each of `SIDES`. */
  const SMALL = { width: 160, height: 120 }
  const probe = new THREE.WebGLRenderTarget(SMALL.width * SIDES.length, SMALL.height)
  probe.scissorTest = true
  const probeMaterial = drawnMaterial('#ffffff')

  /** Fits the parts on show into the view, from the usual side unless another shows much more of the new ones. */
  function fitClearly(parts: PlacedPart[]) {
    let best = { side: SIDES[0].from, score: 0 }
    const others = scene.children.filter((o) => o.visible && !(o instanceof THREE.InstancedMesh) && !(o instanceof THREE.Light))
    const { background } = scene
    for (const o of others) o.visible = false
    scene.background = null
    scene.overrideMaterial = probeMaterial
    const corners = cornersOf(parts)
    /** Scores these sides by how much of the new parts shows with or without the others in front. */
    function scores(sides: typeof SIDES, hasOthers: boolean): number[] {
      for (const { meshes, ids, fresh } of batches.values()) for (const mesh of meshes) mesh.count = hasOthers ? ids.length : fresh
      sides.forEach(({ from }, i) => {
        fitCorners(corners, from)
        for (const area of [probe.viewport, probe.scissor]) area.set(i * SMALL.width, 0, SMALL.width, SMALL.height)
        renderer.setRenderTarget(probe)
        renderer.render(scene, camera)
      })
      // Read together, because each time the page has to wait for the graphics card.
      const width = sides.length * SMALL.width
      const pixels = new Uint8Array(width * SMALL.height * 4)
      renderer.readRenderTargetPixels(probe, 0, 0, width, SMALL.height, pixels)
      const seen = sides.map(() => 0)
      for (let i = 0; i < width * SMALL.height; i++) if (pixels[i * 4 + 3] > 127) seen[Math.floor((i % width) / SMALL.width)]++ // this material marks new parts in alpha
      return seen.map((count, i) => count * sides[i].weight)
    }
    // The others can only hide more, so drawing them is a waste when a side can't win even without them.
    const most = hasNew ? scores(SIDES, false) : []
    most.forEach((score, i) => {
      if (score <= best.score) return
      const [seen] = scores([SIDES[i]], true)
      if (seen > best.score) best = { side: SIDES[i].from, score: seen }
    })
    for (const { meshes, ids } of batches.values()) for (const mesh of meshes) mesh.count = ids.length
    renderer.setRenderTarget(null)
    scene.overrideMaterial = null
    scene.background = background
    for (const o of others) o.visible = true
    fitCorners(corners, best.side)
  }

  /** Draws a step for the manual, always in the light theme. The canvas must be off screen: it gets its own size back when it is next shown. */
  function picture(parts: PlacedPart[], fresh: Set<number>, from: Camera | undefined, width: number, height: number): Promise<Blob> {
    renderer.setPixelRatio(2) // so lines and outlines are as thick for their picture as on screen
    renderer.setSize(width / 2, height / 2, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    show(parts, fresh, null)
    if (from) setCamera(from)
    else fitClearly(parts)
    paintAround(false)
    drawNow()
    paintAround(isDark)
    return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('The picture could not be drawn.'))), 'image/jpeg', 0.92))
  }

  let isDark = false
  /** Colours what is around the parts. The drawn styles are a printed page, the same in both themes. */
  function paintAround(dark: boolean) {
    // The realistic light one is dark enough for white parts to stand out, the dark ones light enough for black parts.
    const [light, night] = style === 'realistic' ? ['#cfd4db', '#474d58'] : ['#f4f5f7', '#3b414b']
    scene.background = isDrawn(style) ? null : new THREE.Color(dark ? night : light)
    floor.material.uniforms.tint.value.set(dark ? '#656c78' : '#ffffff') // tints the lines
    outline.material.color.set(dark ? '#8fbcff' : '#1f5fbf')
  }
  function setDark(next: boolean) {
    isDark = next
    paintAround(isDark)
    redraw()
  }

  let hasFloor = true
  /** Parts that are split apart can hang below the floor, so the steps are shown without it. */
  function showFloor(isVisible: boolean) {
    hasFloor = isVisible
    floor.visible = hasFloor && !isDrawn(style)
    redraw()
  }

  /** What the realistic style reflects. Made the first time it is needed. */
  let room: THREE.Texture | null = null
  /** Changes how everything is drawn. Call `show` afterwards. */
  function setStyle(next: Style) {
    style = next
    const isRealistic = style === 'realistic'
    if (isRealistic && !room) {
      const maker = new THREE.PMREMGenerator(renderer)
      room = maker.fromScene(new RoomEnvironment(), 0.04).texture
      maker.dispose()
    }
    scene.environment = isRealistic ? room : null
    scene.environmentIntensity = 0.3
    sun.intensity = isRealistic ? 1.5 : 1.8
    sky.visible = !isRealistic
    paintAround(isDark)
    outline.visible = !isDrawn(style) // the drawn styles outline new parts themselves
    floor.visible = hasFloor && !isDrawn(style) // they are drawn on a blank page
    for (const [mesh, color] of [[marker, '#12a150'], [dots, '#1f5fbf']] as const) {
      mesh.material.dispose()
      mesh.material = isDrawn(style) ? drawnMaterial(color, true) : new THREE.MeshBasicMaterial({ color, transparent: true }) // so the floor isn't drawn over them
    }
    marker.material.depthTest = false
    renderer.setPixelRatio(sharpness())
    for (const [id, { layers, meshes }] of batches)
      meshes.forEach((mesh, i) => {
        ;(mesh.material as THREE.Material).dispose()
        mesh.material = materialOf(i ? layers[i].color : '#ffffff', id)
      })
    redraw()
  }

  return { show, showPorts, setStyle, setDark, pick, onLevel, onLine, project, canSee, lookFrom, screenAxes, fit, fitClearly, getCamera, setCamera, picture, showFloor, controls }
}

/** Draws a small picture of each part for the palette. */
export function drawThumbnails(parts: Part[]): Map<string, string> {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true })
  renderer.setSize(96, 96, false)
  const pictures = new Map<string, string>()
  for (const part of parts) {
    const scene = new THREE.Scene()
    addLights(scene)
    const layers = buildLayers(part)
    for (const { geometry, color } of layers) scene.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.6 })))
    const { center, radius } = new THREE.Box3(new THREE.Vector3(...part.box[0]), new THREE.Vector3(...part.box[1])).getBoundingSphere(new THREE.Sphere())
    const camera = new THREE.OrthographicCamera(-radius, radius, radius, -radius, 0, radius * 4)
    camera.position.copy(center).add(new THREE.Vector3(1, 1.1, 1.6).setLength(radius * 2))
    camera.lookAt(center)
    renderer.render(scene, camera)
    pictures.set(part.id, renderer.domElement.toDataURL())
    for (const { geometry } of layers) geometry.dispose()
  }
  renderer.dispose()
  renderer.forceContextLoss()
  return pictures
}
