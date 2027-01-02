// One shared clock. A wrap must not reset the noise, the afterglow or the pulse.
export const pulseSeconds = 8;
export const pulseGlsl = `
float muLavaHash(vec3 p) {
  p = fract(p * vec3(0.1031, 0.1030, 0.0973));
  p += dot(p, p.yzx + 33.33);
  return fract((p.x + p.y) * p.z);
}

float muLavaNoise(vec3 p) {
  vec3 a = floor(p), f = fract(p);
  f = f*f*(3.0 - 2.0*f);
  vec3 x = vec3(1.,0.,0.), y = x.zxy, z = x.yzx;
  return mix(
    mix(mix(muLavaHash(a), muLavaHash(a+x), f.x),
        mix(muLavaHash(a+y), muLavaHash(a+x+y), f.x), f.y),
    mix(mix(muLavaHash(a+z), muLavaHash(a+x+z), f.x),
        mix(muLavaHash(a+y+z), muLavaHash(a+x+y+z), f.x), f.y), f.z);
}

// The input is in the wearer's Spine1 frame (tiles). X up, Y forward.
// At the sternum the wave starts together, then branches drift apart.
// RG = outward UV tangent, B = travel from the chest. Two overlapping
// advection windows hide the wrap without dragging the emissive mask.
float muStream(vec2 uv, vec2 velocity, float t) {
  float f = fract(t);
  float g = fract(t + 0.5);
  float n = muLavaNoise(vec3(uv - velocity*(f-0.5), 3.7));
  float m = muLavaNoise(vec3(uv - velocity*(g-0.5), 8.1));
  return mix(m, n, 1.0-abs(2.0*f-1.0));
}

vec3 muLavaPulse(vec3 local, vec3 ink, float cycle, vec2 uv, vec3 flow) {
  const float tau = 6.28318530718;
  vec3 p = local - vec3(0.095, 0.17, 0.0);
  float d = length(p * vec3(0.93, 1.18, 1.04));
  float a = tau * fract(cycle);
  vec2 orbit = vec2(cos(a), sin(a));
  float vein = muLavaNoise(6.8*p + vec3(18.15, 5.47, -8.39));
  float coal = muLavaNoise(p*19.0 + vec3(orbit * 0.66, 0.43*sin(2.0*a)));
  float split = smoothstep(0.01, 0.22, d);
  float delay = d * 2.72 + split * (0.57*(vein-0.5) + 0.22*(coal-0.5)
                  + 0.11*sin(8.0*p.z + 5.0*p.x) - 0.065*ink.g);
  if (flow.b > 0.03) {
    // Keep a live radial component for mirrored pieces and moving joints.
    float path = (flow.b - 0.06) / 0.57;
    float travel = d + 0.78 * clamp(path-d, -0.14, 0.14);
    float stream = muStream(uv*46.0, (flow.rg*2.0-1.0)*6.8, cycle*6.0);
    coal = mix(coal, stream, 0.72);
    delay = 2.25*travel + split*(0.21*(vein-0.5) + 0.095*(coal-0.5)
          + 0.035*sin(8.0*p.z + 5.0*p.x) - 0.045*ink.g);
  }
  float phase = 3.0*a - tau*delay + 0.26*sin(a);
  float front = 0.5 + 0.5*cos(phase);
  float wake = 0.5 + 0.5*cos(phase - 1.13);
  float fleck = 0.5 + 0.5*sin(5.0*a - 13.0*d + 11.0*vein + 8.0*coal);
  float crest = front*front*front * (0.59 + 0.64*coal);
  float heat = clamp(crest + 0.22*wake*wake + 0.27*fleck*coal + 0.09*ink.g, 0., 1.);
  float light = 0.085 + 1.82*crest + 0.34*wake*wake + 0.47*fleck*coal;
  float gold = smoothstep(0.25, 1.0, heat);
  vec3 tint = vec3(1., 0.009 + 0.78*gold*gold, 0.003 + 0.041*gold*ink.g);
  float mask = max(max(ink.r, ink.g), ink.b);
  return tint * light * mask * (0.64 + 0.36*mask);
}
`;
