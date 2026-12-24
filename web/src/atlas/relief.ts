// A survey of the example project. The peaks locate subjects. Height is illustrative,
// never a measure of progress. The drawing and every pin share one projection.
export type Point = { x: number; y: number }
export const peaks = {
  atlas: { x: -350, y: -64, height: 94, spread: 98 },
  conductor: { x: -161, y: -207, height: 97, spread: 112 },
  records: { x: 26, y: -24, height: 178, spread: 123 },
  engine: { x: 304, y: -109, height: 122, spread: 111 },
  wire: { x: -193, y: 165, height: 76, spread: 118 },
  compare: { x: 201, y: 185, height: 88, spread: 95 },
}
export type Area = keyof typeof peaks
export const areas = Object.keys(peaks) as Area[]
const clamp = (v: number) => Math.max(0, Math.min(1, v))
const mountains = Object.values(peaks)

function random(x: number, y: number) {
  let z = Math.imul(x, 374761393) + Math.imul(y, 668265263)
  z = Math.imul(z ^ (z >>> 13), 1274126177)
  return ((z ^ (z >>> 16)) >>> 0) / 2147483648 - 1
}

function noise(x: number, y: number) {
  const i = Math.floor(x), j = Math.floor(y)
  const u = x - i, v = y - j
  const s = u * u * (3 - 2 * u), t = v * v * (3 - 2 * v)
  return (random(i, j) * (1 - s) + random(i + 1, j) * s) * (1 - t)
    + (random(i, j + 1) * (1 - s) + random(i + 1, j + 1) * s) * t
}

function altitude(x: number, y: number) {
  const u = x + 29 * noise(x / 81 + 3, y / 70) + 8 * noise(x / 28, y / 25)
  const v = y + 23 * noise(y / 69, x / 86) + 6 * noise(y / 22, x / 26)
  let h = -17 - 34 * ((x / 553) ** 6 + (y / 405) ** 6)
  for (const m of mountains) {
    const a = (u - m.x) / m.spread, b = (v - m.y) / (m.spread * .88)
    const r = a * a + b * b
    if (r < 10) h += (m.height + 11) * Math.exp(-r * .83)
  }
  const detail = 15 * noise(u / 45, v / 43) + 6.5 * noise(u / 22, v / 21) + 3.2 * noise(x / 9, y / 11) + 1.15 * noise(x / 4, y / 5)
  return h + detail * (.6 + clamp(h / 130))
}

export type Projection = { tall: boolean; flat: boolean }
const pitch = (p: Projection) => p.flat ? 1 : p.tall ? .85 : .685
const rise = (p: Projection) => p.flat ? 0 : p.tall ? .45 : .81

export function project({ x, y }: Point, p: Projection, h = 0): Point {
  return { x: p.tall ? -y : x, y: (p.tall ? x : y) * pitch(p) - h * rise(p) }
}

export function ground({ x, y }: Point, p: Projection): Point {
  return p.tall ? { x: y / pitch(p), y: -x } : { x, y: y / pitch(p) }
}

export function summit(area: Area, p: Projection) {
  const peak = peaks[area]
  return project(peak, p, Math.max(0, altitude(peak.x, peak.y)))
}

const width = 1201, height = 901
let grid: Float32Array | undefined
function survey() {
  if (grid) return grid
  grid = new Float32Array(width * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) grid[y * width + x] = altitude(x - 600, y - 450)
  }
  return grid
}

// Paint sections from far to near. A nearer ridge hides the section behind it.
// Interpolate the relief in screen space so the contours remain fine even on cliffs.
export function relief(p: Projection, day: boolean) {
  const a = survey(), res = 2
  const dx = p.tall ? -width : 1, dz = p.tall ? 1 : width
  const start = p.tall ? (height - 1) * width : 0
  const w = (p.tall ? height : width) - 1, d = (p.tall ? width : height) - 1
  const cols = w * res, rows = d * res, tilt = rise(p), scale = pitch(p)
  const rgba = new Uint8ClampedArray(cols * rows * 4)
  const base = day ? [233, 232, 209] as const : [6, 23, 21] as const
  for (let i = res; i < cols - res; i++) {
    const col = start + Math.floor(i / res) * dx, f = i % res / res
    let lastH = -80, lastY = 0, lastL = 0
    for (let j = 1; j < d - 1; j++) {
      const k = col + j * dz
      const h = a[k]! * (1 - f) + a[k + dx]! * f
      const sy = (d / 2 + (j - d / 2) * scale - Math.max(0, h) * tilt) * res
      if (h < -29) { lastY = sy; lastH = h; continue }
      const sx = (a[k + dx]! - a[k - dx]!) * .5, sz = (a[k + dz]! - a[k - dz]!) * .5
      const light = clamp((.54 + sx * .68 + sz * .41) / Math.sqrt(1 + sx * sx + sz * sz))
      const span = sy - lastY
      const step = Math.min(1.85, .18 + Math.abs(lastH - h) / Math.max(1, span) * 1.1 + Math.abs(sx) * .38)
      for (let t = Math.ceil(lastY); t < sy; t++) {
        const at = (t * cols + i) * 4
        const k0 = (t - lastY) / span
        const z = lastH + (h - lastH) * k0
        const l = lastL + (light - lastL) * k0
        const n = random(i, t)
        const level = Math.round(z / 4.3)
        const dist = Math.abs(z - level * 4.3)
        const line = clamp(1.06 - dist / (step * (level % 5 ? .79 : 1.43)))
        const relief = clamp(z / 148)
        const warm = clamp((z - 73) / 64) * clamp(1.65 - Math.abs(i / cols - .5) * 4)
        const shore = clamp(1 - Math.abs(z) / 2.2)
        const major = level % 5 ? .58 : .93
        const hatch = ((i + t * 2) % 6 === 0 ? 1 : 0) * (1 - l) * .09
        const ink = z < 0 ? (.025 + line * .24) * clamp((z + 28) / 28)
          : .05 + l * .24 + relief * .11 + line * (.42 + .58 * l) * major + n * .044 + hatch
        const amount = clamp(ink + shore * .37)
        const red = day ? 24 + 139 * warm : 94 + 164 * warm + l * 27
        const green = day ? 98 - 33 * warm : 188 - 7 * warm + l * 32
        const blue = day ? 86 - 51 * warm : 162 - 57 * warm + l * 28
        rgba[at] = base[0] + (red - base[0]) * amount
        rgba[at + 1] = base[1] + (green - base[1]) * amount
        rgba[at + 2] = base[2] + (blue - base[2]) * amount
        rgba[at + 3] = z >= 0 ? 255 : Math.round(255 * clamp((z + 28) / 9))
      }
      lastH = h; lastY = sy; lastL = light
    }
  }
  return { rgba, cols, rows }
}
