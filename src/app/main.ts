import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { gridError, PITCH } from '../core/holes.ts'
import type { Part } from '../core/part.ts'

const GAP = PITCH * 2
const ROW_WIDTH = PITCH * 28

const canvas = document.querySelector<HTMLCanvasElement>('#view')!
const partList = document.querySelector<HTMLUListElement>('#parts')!
const details = document.querySelector<HTMLDListElement>('#details')!
const showHoles = document.querySelector<HTMLInputElement>('#show-holes')!

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true })
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
const scene = new THREE.Scene()
scene.background = new THREE.Color('#f4f5f7')
scene.add(new THREE.HemisphereLight('#ffffff', '#9aa3b2', 2.2))
const sun = new THREE.DirectionalLight('#ffffff', 1.8)
sun.position.set(1, 2, 1.5)
scene.add(sun)
const camera = new THREE.PerspectiveCamera(40, 1, 1, 5000)
const controls = new OrbitControls(camera, canvas)

/** Draws one frame soon, only when something changed, so an idle page costs nothing. */
let queued = false
function redraw() {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    renderer.render(scene, camera)
  })
}
controls.addEventListener('change', redraw)

new ResizeObserver(() => {
  const { clientWidth, clientHeight } = canvas
  renderer.setSize(clientWidth, clientHeight, false)
  camera.aspect = clientWidth / clientHeight
  camera.updateProjectionMatrix()
  redraw()
}).observe(canvas)

function buildMesh(part: Part): THREE.Mesh {
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(part.positions, 3))
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(part.normals, 3))
  geometry.setIndex(part.indices)
  const palette = [...new Set(part.colors.map((c) => c.color.join()))]
  for (const { start, count, color } of part.colors) geometry.addGroup(start, count, palette.indexOf(color.join()))
  const materials = palette.map(
    (key) => new THREE.MeshStandardMaterial({ color: new THREE.Color(...(key.split(',').map(Number) as [number, number, number])), roughness: 0.6 }),
  )
  return new THREE.Mesh(geometry, materials)
}

const holeShape = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true)
const holeMaterial = new THREE.MeshBasicMaterial({ color: '#e0218a', side: THREE.DoubleSide })

/** Sleeves lining each detected hole, sticking out slightly so they can be seen. */
function buildHoles(part: Part): THREE.InstancedMesh {
  const sleeves = new THREE.InstancedMesh(holeShape, holeMaterial, part.holes.length)
  const up = new THREE.Vector3(0, 1, 0)
  part.holes.forEach(({ center, axis, radius, depth }, i) => {
    const turn = new THREE.Quaternion().setFromUnitVectors(up, new THREE.Vector3(...axis))
    const scale = new THREE.Vector3(radius * 0.97, depth + 0.6, radius * 0.97)
    sleeves.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(...center), turn, scale))
  })
  return sleeves
}

const outline = new THREE.Box3Helper(new THREE.Box3(), new THREE.Color('#1f5fbf'))
outline.visible = false
scene.add(outline)

const shown: { part: Part; group: THREE.Group; box: THREE.Box3; button: HTMLButtonElement }[] = []

function look(at: THREE.Box3) {
  const sphere = at.getBoundingSphere(new THREE.Sphere())
  const reach = (sphere.radius * 1.15) / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2)) / Math.min(1, camera.aspect)
  controls.target.copy(sphere.center)
  camera.position.copy(sphere.center).add(new THREE.Vector3(0.35, 0.75, 1).setLength(reach))
  controls.update()
  redraw()
}

function select(index: number, moveCamera: boolean) {
  shown.forEach(({ button }, i) => button.setAttribute('aria-pressed', String(i === index)))
  const { part, box } = shown[index]
  outline.box.copy(box)
  outline.visible = true
  const diameters = [...new Set(part.holes.map((h) => (h.radius * 2).toFixed(2)))].sort()
  const offGrid = gridError(part.holes)
  const rows = [
    ['Size', `${part.size.map((v) => v.toFixed(2)).join(' × ')} mm`],
    ['Holes', String(part.holes.length)],
    ['Hole width', diameters.length ? `${diameters.join(', ')} mm` : 'none'],
    ['Pin holes off grid by', offGrid === null ? 'n/a' : `${offGrid.toFixed(2)} mm`],
    ['Triangles', (part.indices.length / 3).toLocaleString()],
  ]
  details.replaceChildren(
    ...rows.flatMap(([term, value]) => {
      const [dt, dd] = [document.createElement('dt'), document.createElement('dd')]
      dt.textContent = term
      dd.textContent = value
      return [dt, dd]
    }),
  )
  if (moveCamera) look(box)
  redraw()
}

showHoles.addEventListener('change', () => {
  for (const { group } of shown) group.children[1].visible = showHoles.checked
  redraw()
})

let pressed = { x: 0, y: 0 }
canvas.addEventListener('pointerdown', (e) => (pressed = { x: e.clientX, y: e.clientY }))
canvas.addEventListener('pointerup', (e) => {
  if (Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 4) return // that was an orbit, not a click
  const pointer = new THREE.Vector2((e.offsetX / canvas.clientWidth) * 2 - 1, 1 - (e.offsetY / canvas.clientHeight) * 2)
  const ray = new THREE.Raycaster()
  ray.setFromCamera(pointer, camera)
  const hit = ray.intersectObjects(shown.map(({ group }) => group.children[0]), false)[0]
  if (hit) select(shown.findIndex(({ group }) => group.children[0] === hit.object), false)
})

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(`/vex-cad/parts/${path}`)
  if (!response.ok) throw new Error(`${path}: ${response.status}`)
  return response.json()
}

try {
  const ids = await getJson<string[]>('index.json')
  const parts = await Promise.all(ids.map((id) => getJson<Part>(`${id}.json`)))

  // Lay the parts out in rows, standing on the floor.
  const cursor = { x: 0, z: 0, rowDepth: 0 }
  const all = new THREE.Box3()
  parts.forEach((part, index) => {
    const mesh = buildMesh(part)
    mesh.geometry.computeBoundingBox()
    const bounds = mesh.geometry.boundingBox!
    const [width, , depth] = part.size
    if (cursor.x > 0 && cursor.x + width > ROW_WIDTH) {
      cursor.x = 0
      cursor.z += cursor.rowDepth + GAP
      cursor.rowDepth = 0
    }
    const group = new THREE.Group()
    group.add(mesh, buildHoles(part))
    group.position.set(cursor.x - bounds.min.x, -bounds.min.y, cursor.z - bounds.min.z)
    const box = bounds.clone().translate(group.position)
    all.union(box)
    scene.add(group)
    cursor.x += width + GAP
    cursor.rowDepth = Math.max(cursor.rowDepth, depth)

    const button = document.createElement('button')
    button.textContent = part.name
    button.setAttribute('aria-pressed', 'false')
    button.addEventListener('click', () => select(index, true))
    const item = document.createElement('li')
    item.append(button)
    partList.append(item)
    shown.push({ part, group, box, button })
  })

  const squares = Math.ceil(Math.max(all.max.x, all.max.z) / PITCH) + 4
  const floor = new THREE.GridHelper(squares * PITCH, squares, '#b9c0cb', '#d5dae1')
  floor.position.set(all.max.x / 2, -0.2, all.max.z / 2)
  scene.add(floor)
  look(all)
} catch (error) {
  console.error(error)
  details.textContent = 'No parts to show. Run "npm run convert" first, then reload.'
}
