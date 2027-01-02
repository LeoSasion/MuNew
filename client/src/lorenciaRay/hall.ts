import type { Finish, Joinery, Point } from './joinery';

// Local axes for each wall bay: right as seen from the floor, height above
// world zero, and projection into the room from the inside of the masonry.
function bay(b: Joinery, x: number, z: number, nx: number, nz: number) {
  const p = (u: number, y: number, d: number): Point => [
    x + nz * u + nx * d,
    y,
    z - nx * u + nz * d,
  ];
  function plank(m: Finish, u: number, y: number, d: number, w: number, h: number, t: number) {
    b.box(m, p(u, y, d), nx ? [t, h, w] : [w, h, t]);
  }
  function stud(u: number, y: number, d: number, r = 0.015) {
    b.tube('brass', p(u, y, d - 0.003), p(u, y, d + 0.012), r, r * 0.65, 6);
  }

  function windowFrame() {
    // The eleven clear openings are 886 x 804 mm. Seat the cames just
    // inside each reveal and clip at the rebate so they never float.
    const mid = 3.368;
    plank('walnut', 0, 2.932, 0.032, 1.2, 0.088, 0.24);
    plank('oak', 0, 2.973, 0.061, 1.24, 0.026, 0.252);
    plank('walnut', 0, 3.816, 0.022, 1.13, 0.116, 0.18);
    plank('oak', 0, 3.876, 0.037, 1.18, 0.036, 0.198);
    for (const s of [-1, 1]) {
      plank('walnut', s * 0.477, mid, 0.023, 0.094, 0.794, 0.148);
      plank('oak', s * 0.43, mid, 0.038, 0.026, 0.798, 0.143);
      plank('iron', s * 0.45, mid, -0.051, 0.062, 0.795, 0.037);
      b.beam('walnut', p(s * 0.432, 3.59, 0.023), p(s * 0.252, 3.77, 0.023), 0.067, 0.083);
      stud(s * 0.477, 3.027, 0.097);
      stud(s * 0.477, 3.703, 0.097);
    }
    plank('iron', 0, mid, -0.043, 0.033, 0.795, 0.041);
    plank('brass', 0, mid, -0.021, 0.009, 0.794, 0.006);
    const h = 0.394,
      w = 0.429;
    for (const s of [-1, 1]) {
      for (let k = -3; k <= 3; k++) {
        const offset = k * 0.31;
        const lo = Math.max(-w, (-h - offset) / 1.4),
          hi = Math.min(w, (h - offset) / 1.4);
        const came = (u: number, v: number) =>
          p(s * u, mid + 1.4 * u + offset + v, -0.059 + s * 0.004);
        b.quad('iron', came(lo, -0.009), came(hi, -0.009), came(hi, 0.009), came(lo, 0.009));
      }
    }
    for (const y of [-0.31, 0, 0.31]) stud(0, mid + y, -0.018, 0.018);
  }

  function post(atDoor: boolean, corner = 0) {
    plank('walnut', 0, 2.955, 0.089, 0.173, 2.6, 0.212);
    plank('oak', 0, 2.988, 0.194, 0.108, 2.416, 0.019);
    plank('walnut', 0, 1.804, 0.114, 0.211, 0.292, 0.239);
    plank('oak', 0, 3.976, 0.099, 0.27, 0.185, 0.263);
    plank('walnut', 0, 4.107, 0.096, 0.314, 0.099, 0.298);
    for (const y of [1.95, 2.404, 3.825]) {
      plank('iron', 0, y, 0.116, 0.226, 0.081, 0.252);
      stud(0, y, 0.243, 0.023);
    }
    if (atDoor) {
      // The door itself remains open to the street. The knee brace
      // continues inward to the eaves instead of crossing the threshold.
      b.beam('oak', p(0, 3.557, 0.152), p(0, 4.169, 0.709), 0.136, 0.143);
      plank('walnut', 0, 4.182, 0.445, 0.192, 0.164, 0.846);
    } else {
      for (const s of [-1, 1]) {
        if (corner && s * nz === corner) continue;
        b.beam('walnut', p(s * 0.045, 3.632, 0.086), p(s * 0.482, 4.086, 0.086), 0.104, 0.113);
        stud(s * 0.179, 3.771, 0.136);
      }
    }
  }

  function banner(span: number) {
    const rod = 3.907,
      r = span * 0.5;
    b.tube('iron', p(-r - 0.097, rod, 0.1), p(r + 0.097, rod, 0.1), 0.018);
    for (const s of [-1, 1]) {
      const end = s * (r + 0.066);
      b.tube('iron', p(end, rod, -0.065), p(end, rod, 0.109), 0.02);
      b.tube('brass', p(end, rod, 0.1), p(end + s * 0.05, rod, 0.1), 0.049, 0.01, 8);
    }
    for (const k of [-0.85, -0.42, 0, 0.42, 0.85]) {
      plank('wine', k * r, rod - 0.038, 0.121, 0.076, 0.129, 0.021);
      stud(k * r, rod - 0.028, 0.132, 0.011);
    }

    // A stitched winged blade. Warp every inlay with the same folded
    // surface as the cloth underneath it, including the chevron hem.
    const cloth = (u: number, y: number, lift = 0) =>
      p(
        r * u,
        y,
        0.114 +
          0.025 * Math.cos(u * 4 * Math.PI) +
          0.014 * Math.sin(u * 7) +
          0.017 * (3.82 - y) +
          lift
      );
    for (let i = 0; i < 32; i++) {
      const a = i / 16 - 1,
        c = (i + 1) / 16 - 1;
      const hem = (u: number) => 2.437 + 0.296 * Math.abs(u);
      function strip(
        m: Finish,
        bottom: (u: number) => number,
        top: (u: number) => number,
        lift: number
      ) {
        b.quad(
          m,
          cloth(a, bottom(a), lift),
          cloth(c, bottom(c), lift),
          cloth(c, top(c), lift),
          cloth(a, top(a), lift)
        );
      }
      strip('wine', hem, () => 3.838, 0);
      strip(
        'brass',
        (u) => hem(u) + 0.039,
        (u) => hem(u) + 0.061,
        0.003
      );
      strip(
        'gold',
        (u) => hem(u) + 0.081,
        (u) => hem(u) + 0.09,
        0.003
      );
      strip(
        'brass',
        () => 3.754,
        () => 3.771,
        0.003
      );
      if (i === 1 || i === 30)
        strip(
          'brass',
          (u) => hem(u) + 0.062,
          () => 3.754,
          0.003
        );
      const n = Math.min(Math.abs(i - 16), Math.abs(i - 15));
      if (n >= 2 && n < 12) {
        for (let j = 0; j < 3; j++) {
          const reach = 12 - 2 * j;
          if (n >= reach) continue;
          const wing = (u: number) => 3.33 - j * 0.107 + 0.37 * Math.pow(Math.abs(u), 1.68);
          strip('gold', wing, (u) => wing(u) + 0.072 * (1 - 0.64 * Math.abs(u)), 0.004);
        }
      }
    }
    const stitch = (u: number, y: number) => cloth(u, y, 0.007);
    for (const s of [-1, 1]) {
      b.tri(
        s === 1 ? 'gold' : 'brass',
        stitch(0, 2.78),
        stitch(0.068 * s, 3.345),
        stitch(0, 3.345)
      );
      b.tri('gold', stitch(0, 3.48), stitch(0.071 * s, 3.568), stitch(0, 3.65));
    }
    b.quad(
      'gold',
      stitch(-0.027, 3.34),
      stitch(0.027, 3.34),
      stitch(0.027, 3.51),
      stitch(-0.027, 3.51)
    );
    for (let i = -2; i < 2; i++) {
      b.quad(
        'gold',
        stitch(i / 16, 3.33),
        stitch((i + 1) / 16, 3.33),
        stitch((i + 1) / 16, 3.368),
        stitch(i / 16, 3.368)
      );
    }
  }

  function rail(length: number) {
    plank('walnut', 0, 2.386, 0.084, length, 0.087, 0.117);
    plank('oak', 0, 2.436, 0.082, length, 0.027, 0.151);
    plank('ebony', 0, 2.323, 0.103, length, 0.037, 0.052);
    plank('walnut', 0, 4.128, 0.036, length, 0.184, 0.201);
  }
  return { windowFrame, post, banner, rail };
}

export function hall(b: Joinery) {
  const west = (z: number) => bay(b, 120.894, z, 1, 0);
  const east = (z: number) => bay(b, 129.106, z, -1, 0);
  const north = (x: number) => bay(b, x, -120.894, 0, -1);
  const south = (x: number) => bay(b, x, -137.106, 0, 1);
  for (const z of [-132, -130, -128, -126, -124]) west(z + 0.009).windowFrame();
  for (const z of [-130, -126]) east(z - 0.009).windowFrame();
  for (const end of [north, south]) {
    end(125).rail(8.25);
    for (const x of [124, 126]) end(x + (end === north ? 0.009 : -0.009)).windowFrame();
    end(121.092).post(false, -1);
    end(128.908).post(false, 1);
    for (const x of [123, 127]) end(x).post(false);
  }
  west(-129).rail(16.25);
  east(-135.025).rail(4.05);
  east(-128).rail(6);
  east(-121.96).rail(2.08);
  for (const z of [-135, -133, -129, -125, -123]) west(z).post(false);
  for (const door of [-132, -124]) {
    for (const side of [-1, 1]) east(door + side * 1.088).post(true);
  }
  for (const z of [-129, -127]) east(z).post(false);
  west(-134).banner(0.855);
  east(-134).banner(0.855);
  east(-128).banner(0.76);
  north(125).banner(0.62);
}
