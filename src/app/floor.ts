import * as THREE from 'three'
import { PITCH } from '../core/shape.ts'

const vertex = /* glsl */ `
  out vec3 ray;
  void main() {
    // Goes 1 mm deep into the view, so a spot's depth is how many rays away it is.
    vec3 seen = vec3(position.x / projectionMatrix[0][0], position.y / projectionMatrix[1][1], -1.0);
    ray = seen * mat3(viewMatrix);
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }`

const fragment = /* glsl */ `
  uniform mat4 projectionMatrix;
  uniform vec3 tint, line;
  in vec3 ray;
  out vec4 result;

  void main() {
    float depth = min((-0.1 - cameraPosition.y) / ray.y, 1e7); // just below the parts that stand on it
    vec2 square = (cameraPosition.xz + ray.xz * depth) / ${PITCH.toFixed(4)};
    vec2 pixel = fwidth(square);
    if (depth <= 0.0) discard; // the sky

    vec2 lines = max(1.0 - abs(fract(square - 0.5) - 0.5) / pixel, 0.0);
    // Far away the lines are closer than pixels, so show their average instead of a flickering pattern.
    lines = mix(lines, min(pixel, 1.0), smoothstep(0.25, 0.5, pixel));
    result = vec4(tint * line, 1.0 - (1.0 - lines.x) * (1.0 - lines.y));
    gl_FragDepth = 0.5 + 0.5 * (projectionMatrix[3][2] / depth - projectionMatrix[2][2]);
    result = linearToOutputTexel(result);
  }`

/** A grid without end. It covers the whole view, and each pixel works out which spot on the floor it shows. */
export function createFloor() {
  const material = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: vertex,
    fragmentShader: fragment,
    uniforms: {
      tint: { value: new THREE.Color('#ffffff') },
      line: { value: new THREE.Color('#dde1e7') },
    },
    transparent: true,
    depthWrite: false,
  })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material)
  floor.frustumCulled = false
  return floor
}
