// Sensor grids in the browser: quad cells over each target surface, following the Honeybee workflow.
const add = (a, b, k = 1) => a.map((v, i) => v + k * b[i]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const inside = ([x, y], loop) => loop.reduce((odd, [ax, ay], i) => {
  const [bx, by] = loop[(i + 1) % loop.length];
  return (ay > y) !== (by > y) && x < ax + (y - ay) / (by - ay) * (bx - ax) ? !odd : odd;
}, false);
// Plan-view distance from a point to a segment
function distance(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], k = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p[0] - a[0] - k * dx, p[1] - a[1] - k * dy);
}

function mesh(grid, s, size, dir, height, walls, wall) {
  const n = s.normal;
  let u = Math.abs(n[2]) > 0.999 ? [1, 0, 0] : cross([0, 0, 1], n);
  u = u.map(x => x / Math.hypot(...u));
  const v = cross(n, u), origin = s.boundary[0];
  const loops = [s.boundary, ...s.holes, ...(s.kind === 'Face' ? s.cuts : [])].map(l => l.map(p => { const d = add(p, origin, -1); return [dot(d, u), dot(d, v)]; }));
  const [x, y] = [0, 1].map(i => { const c = loops[0].map(p => p[i]), min = Math.min(...c), span = Math.max(...c) - min, count = Math.max(1, Math.floor(span / size + 1e-9)); return { min, count, step: span / count }; });
  if (x.count * y.count > 100000) throw new Error('tooMany');
  const at = (a, b) => add(add(add(origin, u, a), v, b), dir, height);
  for (let i = 0; i < x.count; i++) for (let j = 0; j < y.count; j++) {
    const a = x.min + i * x.step, b = y.min + j * y.step, c = [a + x.step / 2, b + y.step / 2];
    // Like Ladybug: a cell is kept only when all four corners lie on the surface
    const onEdge = (p, l) => l.some((q, k) => distance(p, q, l[(k + 1) % l.length]) < 1e-5);
    const fits = [[a, b], [a + x.step, b], [a + x.step, b + y.step], [a, b + y.step]].every(p =>
      (inside(p, loops[0]) || onEdge(p, loops[0])) && !loops.slice(1).some(h => inside(p, h) && !onEdge(p, h)));
    if (!fits) continue;
    const point = at(...c);
    if (wall > 0 && walls.some(w => w.boundary.some((p, k) => distance(point, p, w.boundary[(k + 1) % w.boundary.length]) < wall - 1e-6))) continue;
    const first = grid.vertices.length;
    grid.vertices.push(at(a, b), at(a + x.step, b), at(a + x.step, b + y.step), at(a, b + y.step));
    grid.faces.push([first, first + 1, first + 2, first + 3]);
    grid.points.push(point);
  }
}

export function generateGrid(surfaces, { spacing, height, wallOffset, mode, flip, surfaces: picks }) {
  const groups = new Map(); // grid key -> targets
  if (mode === 'custom') {
    for (const { id, flip: own } of picks) {
      const s = surfaces.find(s => s.id === id);
      if (s) groups.set(id, { name: s.name, targets: [[s, (s.kind === 'Shade') !== (flip !== own) ? 1 : -1]] });
    }
  } else {
    for (const s of surfaces) {
      if (s.kind !== 'Face' || s.type !== 'Floor') continue;
      const key = s.roomId ?? s.id;
      if (!groups.has(key)) groups.set(key, { name: s.roomId ? s.room : s.name, targets: [], walls: surfaces.filter(w => s.roomId && w.roomId === s.roomId && w.type === 'Wall') });
      groups.get(key).targets.push([s, flip ? 1 : -1]); // floor normals point down: -1 is into the room
    }
  }
  const grids = [];
  let empty = 0;
  for (const { name, targets, walls = [] } of groups.values()) {
    const grid = { name, points: [], vertices: [], faces: [] };
    for (const [s, sign] of targets) mesh(grid, s, spacing, s.normal.map(x => x * sign), height, walls, mode === 'custom' ? 0 : wallOffset);
    if (grid.points.length) grids.push(grid); else empty++;
  }
  return { grids, empty };
}
