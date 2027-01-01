import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { isCableShape } from '../core/cables.ts'
import type { Guide } from '../core/explode.ts'
import type { Part } from '../core/part.ts'
import type { Camera, PlacedPart } from '../core/project.ts'
import type { Vec3 } from '../core/vec.ts'
import { createDrawing, drawnMaterial, FADED_MARK, FADED_OPACITY, isDrawn, MARK, markOf, PLUG_MARK, type Style } from './drawing.ts'
import { createFloor } from './floor.ts'
import { createHiddenFinder } from './hidden.ts'

/** The camera comes no closer than this when it fits parts into the view. Millimetres. */
const CLOSEST = 100
/** Without perspective, what is behind the camera is on show too, so aiming starts this far back. Millimetres. */
const FAR_BACK = 100_000
/** Wide enough to fill a pin hole up to its rim. Millimetres. */
const PLUG_RADIUS = 2.8
/** The marks of plugs start here, above those of parts. */
const FIRST_PLUG = 4096
/** How much more a view gains from showing a plugged hole than from showing as much of a new part. More than this, and wheels are shown from behind. */
const PLUG_WORTH = 4
/** Where to look at a step from: the usual side, then the others from above, then from below. A lower weight needs to show more. */
const SIDES = [
  { height: 170, turns: [0], weight: 2 },
  { height: 170, turns: [1, 2, 3, 4, 5, 6, 7], weight: 1.2 },
  { height: -170, turns: [0, 1, 2, 3, 4, 5, 6, 7], weight: 1 },
].flatMap(({ height, turns, weight }) =>
  turns.map((turn) => ({ from: new THREE.Vector3(140, height, 260).applyAxisAngle(new THREE.Vector3(0, 1, 0), (turn * Math.PI) / 4), weight })),
)

/** Where pictures of single parts are taken from. */
const PART_SIDE = new THREE.Vector3(1, 1.1, 1.6)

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

const boxOf = ({ box: [low, high] }: Part) => new THREE.Box3(new THREE.Vector3(...low), new THREE.Vector3(...high))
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
  // A two-finger click on a trackpad is the right button. With Shift, panning becomes turning, which works even over parts.
  controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN }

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
      resize() // it may have been another size only for a moment, which goes unnoticed
      drawNow()
    })
  }
  function drawNow() {
    if (isDrawn(style)) draw(scene, camera, controls.target, style, hasNew, fadedMeshes())
    else renderer.render(scene, camera)
  }
  controls.addEventListener('change', () => {
    redraw()
    lookForHidden()
  })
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
  const fadedMeshes = () => [...batches].flatMap(([id, { ids, meshes }]) => (id.endsWith(FADED) && ids.length ? meshes : []))
  function materialOf(color: THREE.ColorRepresentation, batch: string) {
    if (isDrawn(style)) return drawnMaterial(color, false, style === 'vex' ? 0.35 : 1) // VEX's booklets have nearly flat colours
    const look = { color, ...(batch.endsWith(FADED) && { transparent: true, opacity: FADED_OPACITY }) }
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

  function putAt(mesh: THREE.InstancedMesh, places: THREE.Matrix4[]) {
    if (mesh.instanceMatrix.count < places.length) {
      mesh.dispose()
      mesh.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(places.length * 16), 16)
    }
    places.forEach((place, i) => mesh.setMatrixAt(i, place))
    mesh.count = places.length
    mesh.instanceMatrix.needsUpdate = true
    mesh.computeBoundingSphere()
    redraw()
  }
  const showPorts = (spots: Vec3[]) => putAt(dots, spots.map((at) => new THREE.Matrix4().makeTranslation(...at)))

  /** Around the sockets of motors: an arrow, counterclockwise around z, on those that run, and a ring on those that are off. */
  const arrow = mergeGeometries([new THREE.TorusGeometry(17, 2, 8, 40, 1.5 * Math.PI).rotateZ(Math.PI / 2), new THREE.ConeGeometry(6, 13, 16).translate(17, 4, 0)])
  const [arrows, rings] = [arrow, new THREE.TorusGeometry(17, 1.2, 8, 48)].map((geometry) => {
    const mesh = new THREE.InstancedMesh<THREE.BufferGeometry, THREE.Material>(geometry, new THREE.Material(), 0)
    mesh.frustumCulled = false
    mesh.renderOrder = 1
    scene.add(mesh)
    return mesh
  })

  /** Shows which way motors turn, seen against `dir`: 1 is counterclockwise, -1 clockwise, and 0 is off. */
  function showTurns(motors: { at: Vec3; dir: Vec3; way: number }[]) {
    const placesOf = (list: typeof motors) =>
      list.map(({ at, dir, way }) => {
        const facing = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(...dir).multiplyScalar(way || 1))
        return new THREE.Matrix4().compose(new THREE.Vector3(...at), facing, new THREE.Vector3(1, 1, 1))
      })
    putAt(arrows, placesOf(motors.filter((m) => m.way)))
    putAt(rings, placesOf(motors.filter((m) => !m.way)))
  }

  const guides = new THREE.InstancedMesh<THREE.CylinderGeometry, THREE.Material>(new THREE.CylinderGeometry(1, 1, 1, 24), new THREE.Material(), 0)
  let hasGuides = true
  /** Flat ink where the parts are flat or plain, and a shiny rod among realistic parts. Blueprints have an ink of their own. */
  function guideMaterial() {
    const color = '#e0127c'
    if (isDrawn(style)) return drawnMaterial(color, true)
    return style === 'realistic' ? new THREE.MeshPhysicalMaterial({ color, roughness: 0.3, clearcoat: 0.6 }) : new THREE.MeshBasicMaterial({ color })
  }
  guides.geometry.setAttribute(MARK, new THREE.InstancedBufferAttribute(new Float32Array(0), 2))
  for (const { geometry } of [dots, marker, arrows, rings]) geometry.setAttribute(MARK, new THREE.InstancedBufferAttribute(new Float32Array(2), 2, false, 1e9)) // the same for all
  scene.add(guides)

  function showGuides(list: Guide[], selected: Set<number>) {
    if (guides.instanceMatrix.count < list.length) {
      guides.dispose()
      guides.instanceMatrix = new THREE.InstancedBufferAttribute(new Float32Array(list.length * 2 * 16), 16)
      guides.geometry.setAttribute(MARK, new THREE.InstancedBufferAttribute(new Float32Array(list.length * 2 * 2), 2))
    }
    list.forEach(({ ends: [from, to], plugs }, i) => {
      const thick = plugs ? PLUG_RADIUS : style === 'vex' ? 0.88 : 0.4
      const [a, b] = [new THREE.Vector3(...from), new THREE.Vector3(...to)]
      const along = b.clone().sub(a)
      const length = along.length()
      const turn = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize())
      guides.setMatrixAt(i, new THREE.Matrix4().compose(a.add(b).multiplyScalar(0.5), turn, new THREE.Vector3(thick, length, thick)))
      const isWanted = plugs?.some((id) => selected.has(id))
      guides.geometry.getAttribute(MARK).setXY(i, isWanted ? FIRST_PLUG + i : 0, isWanted ? PLUG_MARK : 0)
    })
    guides.count = list.length
    guides.instanceMatrix.needsUpdate = true
    guides.geometry.getAttribute(MARK).needsUpdate = true
    guides.computeBoundingSphere()
  }

  /** What is on show. */
  let last = { parts: [] as PlacedPart[], selected: new Set<number>(), guides: [] as Guide[], faded: new Set<number>() }
  /** Parts that are faded because they hide the selected ones. */
  let blocking = new Set<number>()

  /**
   * Shows these parts, outlines the selected ones, and marks where a carried part has snapped.
   * The guides show where parts go, unless they are switched off. The parts in `faded` can be seen through.
   */
  function show(parts: PlacedPart[], selected: Set<number>, snappedAt: Vec3 | null, guides: Guide[] = [], faded = new Set<number>()) {
    last = { parts, selected, guides, faded }
    place()
    lookForHidden()

    const corners: number[] = []
    const point = new THREE.Vector3()
    for (const p of parts) {
      const shape = library.get(p.part)
      if (isDrawn(style) || !shape || !selected.has(p.id)) continue
      const box = boxOf(shape).expandByScalar(0.4)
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

  /** Puts the parts and guides on show where they belong. */
  function place() {
    const { parts, selected, guides } = last
    const faded = new Set([...last.faded, ...blocking].filter((id) => !selected.has(id)))
    hasNew = parts.some((p) => selected.has(p.id))
    showGuides(hasGuides ? guides : [], selected)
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
  }

  /** The camera as the style shows it. */
  const eye = () => (isDrawn(style) ? flatten(camera, controls.target) : camera)
  const raycaster = new THREE.Raycaster()
  function aim(x: number, y: number) {
    const pointer = new THREE.Vector2((x / canvas.clientWidth) * 2 - 1, 1 - (y / canvas.clientHeight) * 2)
    raycaster.setFromCamera(pointer, eye())
    if (isDrawn(style)) raycaster.ray.recast(-FAR_BACK)
  }

  /** The part under a point on the canvas, looking past those in `ignore`. `out` points away from its surface there. */
  function pick(x: number, y: number, ignore = new Set<number>()): { id: number; at: Vec3; out: Vec3 } | null {
    aim(x, y)
    const meshes = [...batches.values()].flatMap((b) => b.meshes)
    const idOf = (hit: THREE.Intersection) => batches.get(hit.object.userData.part)!.ids[hit.instanceId!]
    const hit = raycaster.intersectObjects(meshes, false).find((h) => !ignore.has(idOf(h)))
    if (!hit) return null
    const matrix = new THREE.Matrix4()
    ;(hit.object as THREE.InstancedMesh).getMatrixAt(hit.instanceId!, matrix)
    const out = hit.face!.normal.clone().transformDirection(matrix)
    if (out.dot(raycaster.ray.direction) > 0) out.negate()
    return { id: idOf(hit), at: hit.point.toArray(), out: out.toArray() }
  }

  /** The point under the pointer that is as deep in the picture as `at`. */
  function asDeepAs(x: number, y: number, at: Vec3): Vec3 {
    aim(x, y)
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camera.getWorldDirection(new THREE.Vector3()), new THREE.Vector3(...at))
    return raycaster.ray.intersectPlane(plane, new THREE.Vector3())?.toArray() ?? at
  }

  /** Where the pointer first meets one of these parts. It goes by the box around each, so pointing at a hole counts too. */
  function meet(x: number, y: number, parts: PlacedPart[]): Vec3 | null {
    aim(x, y)
    const own = new THREE.Ray()
    const spot = new THREE.Vector3()
    let reach = Infinity
    for (const p of parts) {
      const shape = library.get(p.part)
      if (!shape) continue
      const bounds = boxOf(shape)
      own.copy(raycaster.ray).applyMatrix4(matrixOf(p).invert())
      if (!bounds.containsPoint(own.origin) && own.intersectBox(bounds, spot)) reach = Math.min(reach, spot.distanceTo(own.origin))
    }
    return reach < Infinity ? raycaster.ray.at(reach, spot).toArray() : null
  }

  /**
   * Where the pointer meets the level plane at `height`. Towards the horizon that is very far off, and with the camera
   * about level with the plane it can be right at the camera, so it stops where parts can still be seen.
   */
  function onLevel(x: number, y: number, height: number): Vec3 {
    aim(x, y)
    const { origin, direction } = raycaster.ray
    const start = isDrawn(style) ? FAR_BACK : 0
    const away = camera.position.distanceTo(controls.target)
    const far = Math.max(1000, 3 * away) // zoomed out, everything is far
    const reach = (height - origin.y) / direction.y
    const at = raycaster.ray.at(start + (reach > 0 ? THREE.MathUtils.clamp(reach - start, away / 4, far) : far), new THREE.Vector3())
    return [at.x, height, at.z]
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

  /** Points on the parts in view, spread over the canvas. */
  function spotsInView(): Vec3[] {
    const { clientWidth, clientHeight } = canvas
    if (!clientWidth || !clientHeight) return []
    const isIn = isInView()
    const across = [0.1, 0.3, 0.5, 0.7, 0.9]
    const spots = across.flatMap((x) => across.flatMap((y) => pick(x * clientWidth, y * clientHeight) ?? [])).map(({ at }) => at)
    return spots.length ? spots : cornersOf(last.parts).map((corner) => corner.toArray()).filter(isIn) // small parts slip through
  }

  function isInView() {
    camera.updateMatrixWorld() // it may have moved since the last frame
    return (at: Vec3) => {
      const { x, y, visible } = project(at)
      return visible && x >= 0 && x <= canvas.clientWidth && y >= 0 && y <= canvas.clientHeight
    }
  }

  /**
   * Call this after changing the style, with the spots that were in view before. The drawn styles have no perspective, so
   * parts far from the point the camera turns around can end up outside the view or behind the camera. If most did, that
   * point moves to them, along the line the camera looks.
   */
  function keepInView(spots: Vec3[]) {
    if (!spots.length || spots.filter(isInView()).length >= spots.length / 2) return
    const forward = camera.getWorldDirection(new THREE.Vector3())
    const depths = spots.map((at) => new THREE.Vector3(...at).sub(camera.position).dot(forward)).sort((a, b) => a - b)
    const away = camera.position.distanceTo(controls.target)
    controls.target.copy(camera.position).addScaledVector(forward, depths[depths.length >> 1])
    if (!isDrawn(style)) camera.position.copy(controls.target).addScaledVector(forward, -away)
    controls.update()
    redraw()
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
      const { positions, indices } = library.get(id)!
      const bounds = boxOf(library.get(id)!)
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

  /** Takes the camera along by this much, without turning it. */
  function moveBy(by: Vec3) {
    const step = new THREE.Vector3(...by)
    camera.position.add(step)
    controls.target.add(step)
    controls.update()
  }

  function setCamera({ position, target, aspect }: Camera) {
    resize()
    controls.target.set(...target)
    // In a narrower view, step back so that nothing is cut off at the sides.
    camera.position.set(...position).sub(controls.target).multiplyScalar(Math.max(1, aspect / camera.aspect)).add(controls.target)
    controls.update()
    redraw()
  }

  /** The camera that shows all of these parts from a side, in a picture of this shape. Only for while the canvas is off screen, like `picture`. */
  function cameraFrom(parts: PlacedPart[], side: Vec3, aspect: number): Camera {
    camera.aspect = aspect
    camera.updateProjectionMatrix()
    fitCorners(cornersOf(parts), new THREE.Vector3(...side))
    return getCamera()
  }

  /** Small pictures next to each other, one for each of `SIDES`. */
  const SMALL = { width: 160, height: 120 }
  const probe = new THREE.WebGLRenderTarget(SMALL.width * SIDES.length, SMALL.height)
  probe.scissorTest = true
  const probeMaterial = drawnMaterial('#ffffff')

  /** Hides everything but parts and guides during `work`. */
  function withoutRest(work: () => void) {
    const rest = scene.children.filter((o) => o.visible && !(o instanceof THREE.InstancedMesh) && !(o instanceof THREE.Light))
    const { background } = scene
    for (const o of rest) o.visible = false
    scene.background = null
    work()
    scene.background = background
    for (const o of rest) o.visible = true
  }
  /** Shows all parts, or only the selected ones. */
  function showAll(is: boolean) {
    for (const { meshes, ids, fresh } of batches.values()) for (const mesh of meshes) mesh.count = is ? ids.length : fresh
  }

  const findHidden = createHiddenFinder(renderer, scene)
  /** Finds the parts that hide much of a selected part, or of a hole one goes in. Call `place` afterwards. */
  function findBlocking(): Set<number> {
    blocking = new Set()
    place()
    if (!hasNew || last.parts.every((p) => last.selected.has(p.id))) return blocking
    const from = eye().clone()
    if (isDrawn(style)) Object.assign(from, { near: -FAR_BACK, far: FAR_BACK }).updateProjectionMatrix()
    // shortcut: of parts that share a mark only one is faded, matters in robots with over 2047 parts
    const byMark = new Map(last.parts.map((p) => [markOf(p.id), p]))
    function setAside(marks: Set<number>) {
      for (const { layers, ids } of batches.values()) {
        const own = layers[0].geometry.getAttribute(MARK)
        ids.forEach((id, i) => marks.has(markOf(id)) && own.setY(i, FADED_MARK))
        own.needsUpdate = true
      }
    }
    const volume = (box: THREE.Box3) => (box.isEmpty() ? 0 : box.getSize(new THREE.Vector3()).toArray().reduce((v, side) => v * side, 1))
    /** A pin inside a beam is no reason to fade the beam. */
    function isInside(inner: PlacedPart, outer: PlacedPart) {
      const [own, around] = [inner, outer].map((p) => boxOf(library.get(p.part)!))
      own.applyMatrix4(matrixOf(outer).invert().multiply(matrixOf(inner)))
      return volume(own.clone().intersect(around)) > 0.4 * volume(own)
    }
    function mayFade(mark: number, hidden: number) {
      const [part, behind] = [byMark.get(mark), byMark.get(hidden)]
      return !!part && !isCableShape(part.part) && !(behind && isInside(behind, part))
    }
    let found = new Set<number>()
    // A shaft goes through many holes in a line. Seeing one of them is enough.
    const lines: { part: number; along: THREE.Ray }[] = []
    function groupOf(mark: number) {
      if (mark < FIRST_PLUG) return mark
      const { ends, plugs } = last.guides[mark - FIRST_PLUG]
      const [a, b] = ends.map((end) => new THREE.Vector3(...end))
      const known = lines.find(({ part, along }) => part === plugs![0] && [a, b].every((end) => along.at(end.clone().sub(along.origin).dot(along.direction), new THREE.Vector3()).distanceTo(end) < 0.5))
      if (known) return known
      const line = { part: plugs![0], along: new THREE.Ray(a, b.clone().sub(a).normalize()) }
      lines.push(line)
      return line
    }
    withoutRest(() => (found = findHidden(from, camera.aspect, showAll, setAside, mayFade, groupOf)))
    return new Set([...found].map((mark) => byMark.get(mark)!.id))
  }

  let isSeeThrough = false
  let search = 0
  /** Fades what is in the way once the view has been still for a moment. Until then the same parts stay faded. */
  function lookForHidden() {
    clearTimeout(search)
    if (!isSeeThrough || !(hasNew || blocking.size)) return
    search = window.setTimeout(lookNow, 120)
  }
  function lookNow() {
    if (!isSeeThrough) return
    blocking = findBlocking()
    place()
    redraw()
  }
  function setSeeThrough(is: boolean) {
    isSeeThrough = is
    blocking = new Set()
    place()
    redraw()
    lookForHidden()
  }

  function setGuides(is: boolean) {
    hasGuides = is
    place()
    redraw()
    lookForHidden()
  }

  /** Fits the parts on show into the view, from the usual side unless another shows much more of the new ones and of the holes they go in. */
  function fitClearly(parts: PlacedPart[]) {
    let best = { side: SIDES[0].from, score: 0 }
    const corners = cornersOf(parts)
    /** Scores these sides by how much of the new parts and plugged holes shows with or without the others in front. */
    function scores(sides: typeof SIDES, hasOthers: boolean): number[] {
      showAll(hasOthers)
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
      for (let i = 0; i < width * SMALL.height; i++) {
        const mark = pixels[i * 4 + 3] / 255 // where this material puts it
        if (mark > 0.3) seen[Math.floor((i % width) / SMALL.width)] += mark > 0.5 ? 1 : PLUG_WORTH // faded parts have less
      }
      return seen.map((count, i) => count * sides[i].weight)
    }
    // The others can only hide more, so drawing them is a waste when a side can't win even without them.
    if (hasNew)
      withoutRest(() => {
        scene.overrideMaterial = probeMaterial
        scores(SIDES, false).forEach((most, i) => {
          if (most <= best.score) return
          const [seen] = scores([SIDES[i]], true)
          if (seen > best.score) best = { side: SIDES[i].from, score: seen }
        })
        showAll(true)
        renderer.setRenderTarget(null)
        scene.overrideMaterial = null
      })
    fitCorners(corners, best.side)
  }

  /**
   * Draws a step for the manual, always in the light theme. The canvas must be off screen: it gets its own size back when it is next shown.
   * `from` is the camera, or only the side to look from. The guides show where parts go. Also tells whether anything hides the new parts, faded or not.
   * A draft is quicker: it has a quarter of the dots, and only looks for what hides the new parts if that is to be faded.
   */
  async function picture(parts: PlacedPart[], fresh: Set<number>, from: Camera | Vec3 | undefined, width: number, height: number, { guides = [] as Guide[], fades = isSeeThrough, isCover = false, isDraft = false } = {}): Promise<{ drawing: Blob; isBlocked: boolean }> {
    blocking = new Set()
    renderer.setPixelRatio(isDraft ? 1 : 2) // so lines and outlines are as thick for their picture as on screen
    renderer.setSize(width / 2, height / 2, false)
    camera.aspect = width / height
    camera.updateProjectionMatrix()
    show(parts, fresh, null, guides)
    if (Array.isArray(from)) fitCorners(cornersOf(parts), new THREE.Vector3(...from))
    else if (from) setCamera(from)
    else fitClearly(parts)
    const hidden = isDraft && !fades ? new Set<number>() : findBlocking()
    if (fades) blocking = hidden
    place()
    paintAround(false)
    if (isCover) draw(scene, camera, controls.target, 'cover', hasNew, [])
    else drawNow()
    paintAround(isDark)
    blocking = new Set()
    clearTimeout(search)
    // `toBlob` would wait until the page is idle, which can take Chrome 7 seconds.
    const drawing = await (await fetch(canvas.toDataURL('image/jpeg', 0.92))).blob()
    if (!drawing.size) throw new Error('The picture could not be drawn.')
    return { drawing, isBlocked: hidden.size > 0 }
  }

  /** Draws one part, as large as it is or as large as fits. All sizes are in millimetres. */
  async function partPicture({ part, color }: PlacedPart, widest: number, highest: number, dotsPerMm: number) {
    const placed: PlacedPart = { id: 1, part, position: [0, 0, 0], rotation: [0, 0, 0, 1], ...(color && { color }) }
    const corners = cornersOf([placed])
    const center = new THREE.Box3().setFromPoints(corners).getCenter(new THREE.Vector3())
    const toCamera = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(PART_SIDE, new THREE.Vector3(), camera.up)).invert()
    const reach = corners.map((corner) => corner.sub(center).applyQuaternion(toCamera))
    const [width, height] = (['x', 'y'] as const).map((axis) => 2 * Math.max(...reach.map((r) => r[axis])) + 1) // room for the outline
    const scale = Math.min(1, widest / width, highest / height)
    const away = PART_SIDE.clone().setLength(height / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)))
    const from = { position: center.clone().add(away).toArray(), target: center.toArray(), aspect: width / height }
    return { width: width * scale, height: height * scale, drawing: (await picture([placed], new Set(), from, width * scale * dotsPerMm, height * scale * dotsPerMm)).drawing }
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
    guides.material.dispose()
    guides.material = guideMaterial()
    outline.visible = !isDrawn(style) // the drawn styles outline new parts themselves
    floor.visible = hasFloor && !isDrawn(style) // they are drawn on a blank page
    for (const [mesh, color] of [[marker, '#12a150'], [dots, '#1f5fbf'], [arrows, '#12a150'], [rings, '#d22630']] as const) {
      mesh.material.dispose()
      mesh.material = isDrawn(style) ? drawnMaterial(color, true) : new THREE.MeshBasicMaterial({ color, transparent: true }) // so the floor isn't drawn over them
    }
    for (const mesh of [marker, arrows, rings]) mesh.material.depthTest = false
    renderer.setPixelRatio(sharpness())
    for (const [id, { layers, meshes }] of batches)
      meshes.forEach((mesh, i) => {
        ;(mesh.material as THREE.Material).dispose()
        mesh.material = materialOf(i ? layers[i].color : '#ffffff', id)
      })
    redraw()
  }

  return { show, showPorts, showTurns, setStyle, spotsInView, keepInView, setSeeThrough, lookNow, isSeeThrough: () => isSeeThrough, setGuides, hasGuides: () => hasGuides, blocking: () => blocking, setDark, pick, asDeepAs, meet, onLevel, onLine, project, canSee, lookFrom, screenAxes, fit, fitClearly, getCamera, setCamera, moveBy, getStyle: () => style, picture, cameraFrom, partPicture, showFloor, controls }
}

/** The side to look from after dragging this far, in heights of the picture. Turns as the 3D view does. */
export function turned(side: Vec3, right: number, down: number): Vec3 {
  const at = new THREE.Spherical().setFromVector3(new THREE.Vector3(...side))
  at.theta -= right * 2 * Math.PI
  at.phi -= down * 2 * Math.PI
  return new THREE.Vector3().setFromSpherical(at.makeSafe()).toArray()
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
    camera.position.copy(center).add(PART_SIDE.clone().setLength(radius * 2))
    camera.lookAt(center)
    renderer.render(scene, camera)
    pictures.set(part.id, renderer.domElement.toDataURL())
    for (const { geometry } of layers) geometry.dispose()
  }
  renderer.dispose()
  renderer.forceContextLoss()
  return pictures
}
