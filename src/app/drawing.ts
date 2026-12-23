import * as THREE from 'three'

/** Styles drawn with flat colours and lines, without perspective. The numbers tell the shader which is which. */
const LOOKS = { instructions: 0, blueprint: 1, vex: 2, cover: 3 }
export type DrawnStyle = keyof typeof LOOKS
/** Ways to draw the robot, wherever it is shown. */
export type Style = 'standard' | 'realistic' | DrawnStyle

export const isDrawn = (style: Style): style is DrawnStyle => style in LOOKS

/** Instance attribute: a number from 1 that tells parts apart, and 1 if the part is new in this step. */
export const MARK = 'mark'
/** Stands in place of that 1 on faded parts. Under a half, so they don't count as new. */
export const FADED_MARK = 0.25
/** Stands there on a plugged hole, to tell it from parts when aiming. Under a half too. */
export const PLUG_MARK = 0.4
/** How solid faded parts are. */
export const FADED_OPACITY = 0.5
/** Half floats count exactly up to 2048. Parts that share a number only lose the line between them. */
export const markOf = (id: number) => (id % 2047) + 1
const GUIDE = 2048

const partVertex = /* glsl */ `
  #include <common>
  #include <color_pars_vertex>
  in vec2 ${MARK};
  out vec3 vNormal;
  out vec3 vTint;
  flat out vec2 vMark;
  void main() {
    #include <color_vertex>
    vTint = vec3(1.0);
    #ifdef USE_INSTANCING_COLOR
      vTint = vec3(vColor);
    #endif
    mat4 toView = modelViewMatrix * instanceMatrix;
    vNormal = mat3(toView) * normal;
    vMark = ${MARK};
    gl_Position = projectionMatrix * toView * vec4(position, 1.0);
  }`

const partFragment = /* glsl */ `
  uniform vec3 color;
  uniform bool isGuide;
  uniform float shading;
  in vec3 vNormal;
  in vec3 vTint;
  flat in vec2 vMark;
  layout(location = 0) out vec4 paint;
  layout(location = 1) out vec4 surface;
  void main() {
    vec3 n = normalize(vNormal);
    vec3 shown = pow(color * vTint, vec3(1.0 / 2.2));
    float shade = isGuide ? 1.0 : mix(1.0, 0.74 + 0.3 * dot(n, normalize(vec3(-0.35, 0.8, 0.5))), shading);
    paint = vec4(min(shown * shade, 1.0), vMark.y);
    surface = vec4(n, isGuide ? ${GUIDE}.0 : vMark.x);
  }`

const pageVertex = /* glsl */ `
  out vec2 at;
  void main() {
    at = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`

/** Finds lines by comparing each pixel with its neighbours, so round parts get an outline too. */
const pageFragment = /* glsl */ `
  uniform sampler2D paint, surface, depth;
  uniform vec2 pixel;
  uniform float range, mmPerPixel, scale;
  uniform int look;
  uniform bool hasNew, onlyFaded;
  in vec2 at;
  out vec4 result;

  void main() {
    vec2 p = gl_FragCoord.xy / scale;
    vec4 own = texture(paint, at);
    if (onlyFaded && own.a != ${FADED_MARK}) discard;
    float id = texture(surface, at).w;
    float z = texture(depth, at).r;
    float crease = 0.0, border = 0.0, beside = own.a;
    for (int i = 0; i < 2; i++) {
      vec2 off = (i == 0 ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) * pixel;
      vec4 a = texture(surface, at + off), b = texture(surface, at - off);
      float bend = abs(texture(depth, at + off).r + texture(depth, at - off).r - 2.0 * z) * range;
      if (a.w != b.w) border = 1.0;
      if (dot(a.xyz, b.xyz) < 0.8 || bend > max(0.9, 4.0 * mmPerPixel)) crease = 1.0;
      beside = max(beside, max(texture(paint, at + off).a, texture(paint, at - off).a));
    }
    bool isPart = id > 0.0 && id < ${GUIDE}.0;
    crease *= isPart ? min(1.0, 0.3 / mmPerPixel) : 0.0; // from far away, small details would merge into one blot
    bool isGuide = id == ${GUIDE}.0;
    bool isNew = hasNew && beside > 0.5;
    vec3 color;

    if (look == BLUEPRINT) {
      vec2 square = abs(fract(p / 24.0) - 0.5) * 24.0;
      color = vec3(0.07, 0.22, 0.45) + (max(square.x, square.y) > 11.5 ? 0.045 : 0.0);
      vec3 ink = isNew ? vec3(1.0, 0.85, 0.3) : vec3(0.86, 0.93, 1.0);
      if (isPart) color = mix(vec3(0.07, 0.22, 0.45), ink, isNew ? 0.16 : 0.07);
      color = mix(color, ink, max(crease * 0.6, border));
      if (isGuide) color = vec3(1.0, 0.85, 0.3);
    } else {
      color = id > 0.0 ? own.rgb : look == COVER ? vec3(0.082, 0.455, 0.761) : vec3(1.0);
      if (id == 0.0) color = mix(color, vec3(0.1), border);
      else if (isPart) color *= mix(1.0, 0.42, crease) * mix(1.0, 0.35, border);
      if (hasNew && own.a < 0.5) {
        float near = 0.0;
        for (int i = 0; i < 24; i++) {
          float turn = float(i) * 0.3927; // sixteen around the outside, eight halfway in
          vec2 off = i < 16 ? vec2(cos(turn), sin(turn)) : vec2(cos(turn * 2.0), sin(turn * 2.0)) * 0.5;
          near = max(near, texture(paint, at + off * (look == 0 ? 2.5 : 3.5) * scale * pixel).a);
        }
        if (near > 0.5) color = look == COVER ? vec3(1.0) : vec3(0.86, 0.05, 0.48);
      }
    }
    result = vec4(color, onlyFaded ? ${FADED_OPACITY} : 1.0);
  }`

/** What draws a part, or a guide line, in the drawn styles. */
export const drawnMaterial = (color: THREE.ColorRepresentation, isGuide = false, shading = 1) =>
  new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: partVertex,
    fragmentShader: partFragment,
    side: THREE.DoubleSide,
    uniforms: { color: { value: new THREE.Color(color) }, isGuide: { value: isGuide }, shading: { value: shading } },
  })

/** Draws a scene of `drawnMaterial` parts as a printed page: flat colours, dark lines and no perspective. */
export function createDrawing(renderer: THREE.WebGLRenderer) {
  const target = new THREE.WebGLRenderTarget(1, 1, {
    count: 2,
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthTexture: new THREE.DepthTexture(1, 1, THREE.FloatType),
  })
  const uniforms = {
    paint: { value: target.textures[0] },
    surface: { value: target.textures[1] },
    depth: { value: target.depthTexture },
    pixel: { value: new THREE.Vector2() },
    range: { value: 1 },
    mmPerPixel: { value: 1 },
    scale: { value: 1 },
    look: { value: 0 },
    hasNew: { value: false },
    onlyFaded: { value: false },
  }
  const page = new THREE.Mesh(
    new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      defines: { BLUEPRINT: LOOKS.blueprint, COVER: LOOKS.cover },
      vertexShader: pageVertex,
      fragmentShader: pageFragment,
      uniforms,
      depthTest: false,
      transparent: true,
    }),
  )
  page.frustumCulled = false
  const flat = new THREE.OrthographicCamera()
  const size = new THREE.Vector2()

  /**
   * The same view as `camera` without perspective, which is what the drawn styles show.
   * `focus` is the point the camera turns around. Things there keep the size they have in the standard style.
   */
  function flatten(camera: THREE.PerspectiveCamera, focus: THREE.Vector3) {
    const up = camera.position.distanceTo(focus) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
    Object.assign(flat, { left: -up * camera.aspect, right: up * camera.aspect, top: up, bottom: -up })
    flat.position.copy(camera.position)
    flat.quaternion.copy(camera.quaternion)
    flat.updateProjectionMatrix()
    flat.updateMatrixWorld()
    return flat
  }

  /** Draws the page without the faded parts, then those over it. */
  function draw(scene: THREE.Scene, camera: THREE.PerspectiveCamera, focus: THREE.Vector3, style: DrawnStyle, hasNew: boolean, faded: THREE.Object3D[]) {
    renderer.getDrawingBufferSize(size)
    if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y)

    const forward = camera.getWorldDirection(new THREE.Vector3())
    let [near, far] = [Infinity, -Infinity]
    scene.traverseVisible((o) => {
      if (!(o instanceof THREE.InstancedMesh) || !o.count || !o.boundingSphere) return
      const middle = o.boundingSphere.center.clone().sub(camera.position).dot(forward)
      near = Math.min(near, middle - o.boundingSphere.radius)
      far = Math.max(far, middle + o.boundingSphere.radius)
    })
    if (near > far) [near, far] = [0, 1]
    Object.assign(flat, { near: near - 1, far: far + 1 })
    flatten(camera, focus)

    uniforms.pixel.value.set(1 / size.x, 1 / size.y)
    uniforms.range.value = flat.far - flat.near
    uniforms.mmPerPixel.value = (2 * flat.top) / size.y
    uniforms.scale.value = renderer.getPixelRatio()
    uniforms.look.value = LOOKS[style]
    uniforms.hasNew.value = hasNew
    for (const onlyFaded of faded.length ? [false, true] : [false]) {
      for (const o of faded) o.visible = onlyFaded
      uniforms.onlyFaded.value = onlyFaded
      renderer.setRenderTarget(target)
      renderer.render(scene, flat)
      renderer.setRenderTarget(null)
      renderer.autoClear = !onlyFaded
      renderer.render(page, flat)
      renderer.autoClear = true
    }
  }
  return { draw, flatten }
}
