import * as THREE from 'three'
import { FADED_MARK, MARK, PLUG_MARK } from './drawing.ts'

/** Something counts as hidden when less of it than this shows. */
const ENOUGH = 0.5
/** What covers less than this of something hidden isn't in the way. */
const LEAST = 0.08
/** How many parts one behind the other can be faded. */
const LAYERS = 6
/** Enough pixels for a single hole in a big robot. */
const WIDTH = 400

/** Paints everything in a colour that stands for its mark. Faded parts, guide lines and the sides of plugs are left out. */
const markMaterial = () =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      in vec2 ${MARK};
      flat out float vMark;
      flat out int isPlug;
      void main() {
        vMark = ${MARK}.x;
        isPlug = abs(${MARK}.y - ${PLUG_MARK}) < 0.01 ? 1 : 0;
        bool isOut = ${MARK}.x == 0.0 || ${MARK}.y == ${FADED_MARK} || (isPlug == 1 && abs(normal.y) < 0.5);
        gl_Position = isOut ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      flat in float vMark;
      flat in int isPlug;
      layout(location = 0) out vec4 result;
      void main() {
        if (isPlug == 1 && !gl_FrontFacing) discard;
        result = vec4(mod(vMark, 256.0) / 255.0, floor(vMark / 256.0) / 255.0, 0.0, 1.0);
      }`,
  })

/** Makes a function that finds which parts hide the new ones. It works with marks, which stand for parts and plugs. */
export function createHiddenFinder(renderer: THREE.WebGLRenderer, scene: THREE.Scene) {
  const target = new THREE.WebGLRenderTarget(1, 1)
  target.scissorTest = true
  const material = markMaterial()

  /** `showAll` and `setAside` change what is on show. `mayFade` says whether a part may be faded to show another. Of things in the same group, one that shows is enough. */
  return (camera: THREE.Camera, aspect: number, showAll: (is: boolean) => void, setAside: (marks: Set<number>) => void, mayFade: (mark: number, hidden: number) => boolean, groupOf: (mark: number) => unknown): Set<number> => {
    const height = Math.max(1, Math.round(WIDTH / aspect))
    const area = WIDTH * height
    target.setSize(WIDTH, height * 2)
    /** Draws in the lower half, or the one above it. */
    function draw(half: 0 | 1) {
      for (const place of [target.viewport, target.scissor]) place.set(0, half * height, WIDTH, height)
      renderer.setRenderTarget(target)
      renderer.render(scene, camera)
    }
    /** Reads as many halves as are needed, together, because each time the page has to wait for the graphics card. */
    function read(halves: 1 | 2) {
      const pixels = new Uint8Array(area * halves * 4)
      renderer.readRenderTargetPixels(target, 0, 0, WIDTH, height * halves, pixels)
      return Uint16Array.from({ length: area * halves }, (_, i) => pixels[i * 4] + pixels[i * 4 + 1] * 256)
    }

    scene.overrideMaterial = material
    const blocking = new Set<number>()
    showAll(false)
    draw(1)
    showAll(true)
    draw(0)
    let shown = read(2)
    const wanted = shown.subarray(area)
    for (let layer = 0; layer < LAYERS; layer++) {
      /** For everything wanted: its size, and how much of that is covered by what. */
      const covers = new Map<number, { size: number; by: Map<number, number> }>()
      wanted.forEach((mark, i) => {
        if (!mark) return
        const own = covers.get(mark) ?? { size: 0, by: new Map() }
        covers.set(mark, own)
        own.size++
        if (shown[i] !== mark) own.by.set(shown[i], (own.by.get(shown[i]) ?? 0) + 1)
      })
      const before = blocking.size
      const shares = [...covers].map(([mark, { size, by }]) => ({ mark, size, by, covered: [...by.values()].reduce((sum, n) => sum + n, 0) / size }))
      for (const group of Map.groupBy(shares, ({ mark }) => groupOf(mark)).values()) {
        const { mark: hidden, size, by, covered } = group.reduce((best, one) => (one.covered < best.covered ? one : best))
        if (1 - covered >= ENOUGH) continue
        for (const [mark, n] of by) if (n >= LEAST * size && !covers.has(mark) && mayFade(mark, hidden)) blocking.add(mark)
      }
      if (blocking.size === before) break
      setAside(blocking)
      draw(0)
      shown = read(1)
    }
    renderer.setRenderTarget(null)
    scene.overrideMaterial = null
    return blocking
  }
}
