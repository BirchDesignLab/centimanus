import type { Point } from './relief.ts'

// A personal atlas has no predefined geography. Add a smooth hill for each note,
// then trace equal heights. Nearby hills merge and separate as their notes move.
// The drawing never creates a link and never adjusts anybody's position.
export function islands(canvas: HTMLCanvasElement, sites: Point[], origin: Point, w: number, h: number, zoom: number, flat: boolean, day: boolean) {
  const ctx = canvas.getContext('2d')
  if (!ctx || !w || !h) return
  const ratio = Math.min(devicePixelRatio, 2, 3840 / w, 2560 / h)
  if (canvas.width !== Math.ceil(w * ratio)) canvas.width = Math.ceil(w * ratio)
  if (canvas.height !== Math.ceil(h * ratio)) canvas.height = Math.ceil(h * ratio)
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, w, h)
  const step = Math.max(4, Math.ceil(Math.max(w,h) / 360))
  const nx = Math.ceil(w / step) + 1, ny = Math.ceil(h / step) + 1
  const field = new Float32Array(nx * ny)
  const size = Math.max(.56, Math.min(2.3, zoom))
  const rx = 279 * size, ry = (flat ? 250 : 204) * size
  // Each contribution has compact support, so a site off the screen costs almost nothing.
  for (const p of sites) {
    const x0 = Math.max(0, Math.floor((p.x - rx) / step)), x1 = Math.min(nx, Math.ceil((p.x + rx) / step))
    const y0 = Math.max(0, Math.floor((p.y - ry) / step)), y1 = Math.min(ny, Math.ceil((p.y + ry) / step))
    for (let y = y0; y < y1; y++) {
      const v = ((y * step - p.y) / ry) ** 2
      for (let x = x0; x < x1; x++) {
        const a = 1 - v - ((x * step - p.x) / rx) ** 2
        if (a > 0) field[y * nx + x]! += a * a * a
      }
    }
  }
  const { sin, cos } = Math
  for (let y = 0; y < ny; y++) {
    const v = (y * step - origin.y) / size
    for (let x = 0; x < nx; x++) {
      const i = y * nx + x, a = field[i]!
      if (!a) continue
      const u = (x * step - origin.x) / size
      const texture = sin(u / 53 + 2 * cos(v / 47)) + .5 * sin(v / 27 + 1.6 * cos(u / 25)) + .24 * cos((u + v) / 15 + sin(v / 10))
      field[i] = 40 * Math.log1p(2 * a) * (1 + .115 * texture)
    }
  }

  // March the grid once. Only visit the levels that actually cross this cell.
  const paths = [new Path2D(), new Path2D(), new Path2D(), new Path2D()]
  for (let y = 0; y + 1 < ny; y++) for (let x = 0; x + 1 < nx; x++) {
    const i = y * nx + x
    const a = field[i]!, b = field[i+1]!, c = field[i+nx+1]!, d = field[i+nx]!
    const hi = Math.max(a,b,c,d)
    for (let level = Math.floor(Math.min(a,b,c,d)) + 1; level <= hi; level++) {
      const path = paths[(level > 30 ? 2 : 0) + (level % 5 === 0 ? 1 : 0)]!
      let pen = false
      const cross = (dx: number, dy: number) => {
        if (pen) path.lineTo((x + dx) * step, (y + dy) * step)
        else path.moveTo((x + dx) * step, (y + dy) * step)
        pen = !pen
      }
      if ((a < level) !== (b < level)) cross((level-a)/(b-a), 0)
      if ((b < level) !== (c < level)) cross(1, (level-b)/(c-b))
      if ((c < level) !== (d < level)) cross((level-d)/(c-d), 1)
      if ((a < level) !== (d < level)) cross(0, (level-a)/(d-a))
    }
  }
  ctx.lineCap = 'round'
  paths.forEach((path,i) => {
    ctx.strokeStyle = day ? i > 1 ? '#954717' : '#136149' : i > 1 ? '#ffb77f' : '#97dbbc'
    ctx.lineWidth = i % 2 ? 1.2 : .72
    ctx.globalAlpha = i % 2 ? .51 : .28
    ctx.stroke(path)
  })
  ctx.globalAlpha = 1
}
