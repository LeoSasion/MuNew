import type { Renderer } from 'raysynapse';
import type { Plant } from './vegetation';

type Copy = { visible: boolean };
type View = Pick<Renderer, 'camera' | 'canvas' | 'lighting'>;
type Cell = {
  x: number;
  z: number;
  radius: number;
  top: number;
  shown: boolean;
  parts: Copy[];
};

const side = 8;
const hysteresis = 4;
const halfDiagonal = side * Math.SQRT1_2;

// Only for grounded, upright woodland. All copies stay resident. In a
// downward view the camera's diagonal cone meets a horizontal plane below
// the roots. Its shallowest ray bounds every possible visible position,
// including after rolls and turns. The horizon has no such finite bound.
export function createStandVisibility(renderer: View, plants: readonly Plant[]) {
  const cells = new Map<string, Cell>();
  let floor = 0;
  const owners = plants.map(({ transform: { position: p, scale = 1, rotation: q } }) => {
    const s =
      typeof scale === 'number'
        ? scale
        : Array.isArray(scale) && scale.length === 3 && scale.every((v) => v > 0)
          ? Math.max(...scale)
          : NaN;
    if (
      !Array.isArray(p) ||
      p.length !== 3 ||
      !p.every(Number.isFinite) ||
      (q !== undefined &&
        (!Array.isArray(q) ||
          q.length !== 4 ||
          !q.every(Number.isFinite) ||
          q[0] !== 0 ||
          q[2] !== 0 ||
          Math.abs(Math.hypot(q[1], q[3]) - 1) > 1e-4)) ||
      !(s > 0 && Number.isFinite(s))
    )
      return;
    const x = (Math.floor(p[0] / side) + 0.5) * side,
      z = (Math.floor(p[2] / side) + 0.5) * side;
    // Upright cultivars are bounded by a 4 m radius and heights of −1 to 8 m
    // in local space. Tests exercise every variant against these bounds.
    floor = Math.min(floor, p[1] - s);
    const key = x + '/' + z;
    let cell = cells.get(key);
    if (!cell) {
      cell = { x, z, radius: 0, top: -Infinity, shown: true, parts: [] };
      cells.set(key, cell);
    }
    cell.radius = Math.max(cell.radius, 4 * s);
    cell.top = Math.max(cell.top, p[1] + 8 * s);
    return cell;
  });

  function add(index: number, object: Copy) {
    const cell = owners[index];
    if (!cell || !object || object.visible === false) return;
    cell.parts.push(object);
    if (!cell.shown) object.visible = false;
  }

  let lastX = NaN,
    lastZ = NaN,
    lastReach = NaN,
    lastSun = NaN;
  function update() {
    const { camera, canvas, lighting } = renderer;
    const p = camera?.position,
      d = camera?.direction,
      light = lighting?.direction;
    let reach = Infinity,
      sun = 0;
    const x = p?.x ?? NaN,
      z = p?.z ?? NaN;
    if (
      p &&
      d &&
      light &&
      canvas?.width > 0 &&
      canvas.height > 0 &&
      Number.isFinite(canvas.width) &&
      Number.isFinite(canvas.height) &&
      camera.orthographicHeight === 0 &&
      camera.fov > 0 &&
      camera.fov < Math.PI &&
      Number.isFinite(x) &&
      Number.isFinite(z) &&
      p.y > floor &&
      d[1] < 0 &&
      Number.isFinite(d[1]) &&
      light[1] > 0 &&
      Number.isFinite(light[1])
    ) {
      const cone = Math.atan(
        Math.tan(camera.fov / 2) * Math.hypot(1, canvas.width / canvas.height)
      );
      const slope = Math.atan2(-d[1], Math.hypot(d[0], d[2])) - cone;
      if (slope > 0) {
        reach = (p.y - floor) / Math.tan(slope);
        sun = Math.hypot(light[0], light[2]) / light[1];
      }
    }
    if (x === lastX && z === lastZ && reach === lastReach && sun === lastSun) return;
    lastX = x;
    lastZ = z;
    lastReach = reach;
    lastSun = sun;
    for (const cell of cells.values()) {
      // Keep offscreen casters. The sun can reach beyond a crown by the
      // horizontal run to the floor. Local lights here reach at most 14 m.
      // Add two metres for edge filtering and retain departing cells longer.
      const shadow = Math.max(14, (cell.top - floor) * sun);
      const limit = reach + halfDiagonal + cell.radius + shadow + 2 + (cell.shown ? hysteresis : 0);
      const dx = x - cell.x,
        dz = z - cell.z;
      const shown = !(dx * dx + dz * dz > limit * limit);
      if (cell.shown === shown) continue;
      for (const part of cell.parts) part.visible = shown;
      cell.shown = shown;
    }
  }
  return { add, update };
}
