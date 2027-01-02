// Only the PBR pass uses this two-panel atlas. Left = the original flow,
// right = signed opening distance, floor depth in cm / 5 and mirror axis.
export const lavaRelief = `
  vec2 grid = vec2(textureSize(muEmissiveSampler, 0))*vec2(0.5,1.0);
  vec2 dx = dFdx(lavaUV), dy = dFdy(lavaUV);
  vec2 sx = dx*grid, sy = dy*grid;
  vec2 halfUV = vec2(0.5,1.0), offsetUV = vec2(0.5,0.0);
  vec2 ax = dx*halfUV, ay = dy*halfUV;
  vec2 start = fract(lavaUV);
  vec4 field = textureGrad(muEmissiveSampler,start*halfUV,ax,ay);
  flow = field.rgb;
  // Mips can blur light across an opaque plate. The aperture test uses
  // the unblurred distance even when the relief itself fades out.
  vec4 profile = textureLod(muEmissiveSampler,start*halfUV+offsetUV,0.0);
  float mouth = 20.0*profile.r - 3.0;
  float margin = smoothstep(0.3,0.95,profile.g);
  float openMask = smoothstep(0.16+0.77*margin,1.0+2.25*margin,mouth);
  bool hasAtlas = grid.x > 1.0;
  if (hasAtlas) {
    // The draw surface can see the bed only through the mouth. In
    // particular, the LOD fallback must never restore the unmasked glow.
    lightFilter = vec3(openMask);
    cover *= openMask;
  }
  vec3 px = dFdx(vPositionW), py = dFdy(vPositionW);
  float footprint = max(length(sx), length(sy));
  float nearWeight = 1.0 - smoothstep(0.68, 1.85, footprint);
  if (nearWeight > 0.0 && mouth > -1.65 && profile.g > 0.10) {
    // Dual basis: texels per world unit on this triangle, including UV
    // stretches and flips. The eye ray goes down 0.01 world units per cm.
    vec3 plane = cross(px,py);
    float area = max(length(plane),1e-12);
    vec3 N = plane/area;
    vec3 V = normalize(viewDirectionW);
    vec3 du = cross(py,N)/area, dv = cross(N,px)/area;
    vec3 U = sx.x*du + sy.x*dv, W = sx.y*du + sy.y*dv;
    float facing = max(0.035,abs(dot(V,N)));
    vec2 drift = -0.01*vec2(dot(V,U),dot(V,W))/facing;
    // On a mirrored boss, share one physical plane across all its facets.
    // V is surface-to-eye. Spine1 has x up, y forward and z across.
    vec3 eye = mat3(muLavaFrame)*V;
    float seam = -2.0;
    if (profile.b > 0.38) {
      seam = floor(profile.b*grid.x + 0.5)/grid.x;
      facing = max(0.035, abs(eye.y));
      float side = localPoint.z < 0.0 ? -1.0 : 1.0;
      drift = vec2(-side*eye.z,eye.x) * (8.0*vec2(field.a,profile.a))/facing;
      U = side*vec3(muLavaFrame[0].z,muLavaFrame[1].z,muLavaFrame[2].z)*field.a;
      W = -vec3(muLavaFrame[0].x,muLavaFrame[1].x,muLavaFrame[2].x)*profile.a;
    }
    vec2 ray = drift/grid;
    float speed = length(drift);
    nearWeight *= smoothstep(-1.65,-1.05,mouth);

    // Trace both the bevel and the nonplanar bed. Take shorter steps by
    // the walls. Stop on the first crossing, including an intervening rib.
    float depth = 0.0;
    float bed = clamp(profile.g*5.0,1.0,5.0);
    // A thick cast lip tapers into its socket. Keep hairline openings
    // steep; on the breastplate allow a wider chamfer and a dark reveal.
    float heavy = smoothstep(1.55,4.30,bed);
    float taper = mix(0.32,1.24,heavy);
    float socket = smoothstep(0.05,0.55,mouth);
    float gap = mouth;
    bool reachedBed = false;
    if (gap > 0.0) {
      for (int i=0; i<24; ++i) {
        float stepCm = min(0.35, max(0.60,0.75*gap)/(speed+taper));
        float nextZ = min(5.0,depth+stepCm);
        vec2 r = start + ray*nextZ;
        r.x = seam + abs(r.x-seam);
        vec2 probe = textureGrad(muEmissiveSampler,r*halfUV+offsetUV,ax,ay).rg;
        float nextBed = clamp(probe.g*5.0,1.0,5.0);
        // A stepped return behind the top edge, then a sloping inner wall.
        float bevelWidth = mix(0.26,1.40,heavy)*smoothstep(0.0,0.45,nextZ);
        float nextGap = 20.0*probe.r - 3.0 - bevelWidth - taper*nextZ;
        if (nextGap <= 0.0 || nextZ >= nextBed) {
          float wallT = gap/max(0.00001,gap-nextGap);
          float bedT = (bed-depth)/max(0.00001,bed-depth+nextZ-nextBed);
          float t = clamp(min(wallT,bedT),0.0,1.0);
          reachedBed = nextZ >= nextBed && bedT <= wallT;
          depth = mix(depth,nextZ,t);
          bed = mix(bed,nextBed,t);
          break;
        }
        gap = nextGap;
        bed = nextBed;
        depth = nextZ;
      }
    }
    float hit = clamp(depth/bed,0.0,1.0);
    vec2 q = start+ray*depth;
    float reflectedX = q.x < seam ? -1.0 : 1.0;
    q.x = seam + abs(q.x-seam);
    vec2 chart = q*halfUV+offsetUV;
    vec2 ex = vec2(0.36/grid.x,0.0), ey = vec2(0.0,0.72/grid.y);
    vec2 slope = vec2(
      textureGrad(muEmissiveSampler,chart+ex,ax,ay).r - textureGrad(muEmissiveSampler,chart-ex,ax,ay).r,
      textureGrad(muEmissiveSampler,chart+ey,ax,ay).r - textureGrad(muEmissiveSampler,chart-ey,ax,ay).r);
    vec3 inward = U*slope.x*reflectedX + W*slope.y;
    inward /= max(length(inward),0.0001);
    float lip = smoothstep(-0.47,0.12,mouth);
    float floorMix = reachedBed ? 1.0 : 0.0;
    vec3 samplePoint = localPoint - eye*(0.01*depth/facing);
    float scatter = muLavaNoise(samplePoint*137.0);
    float roughWall = (0.32+1.06*scatter)*(0.46+0.54*abs(dot(inward,V)));
    // A charred bevel has no specular lobe. Its shape comes from the
    // recessed layers and the dim diffuse light from the pool.
    // Two exposed layers on the thick plates. Use cm so they end at a hinge.
    float layer = depth + 0.31*(scatter-0.5);
    float ledge = 1.0 - smoothstep(0.025,0.18,abs(layer-0.38));
    float inset = 1.0 - smoothstep(0.02,0.11,abs(layer-1.20));
    vec3 rockColor = vec3(0.009,0.008,0.007)
       + vec3(0.006,0.005,0.004)*ledge + vec3(0.004,0.003,0.002)*inset;
    float wall = lip*(1.0-floorMix);
    vec3 reflected = rockColor*wall*(0.65+0.55*scatter)*(1.0-0.60*hit);
    // A recessed seam between the outer facing and the rib underneath.
    float fillet = 1.0-smoothstep(0.025,0.14,abs(layer-0.81));
    reflected *= (1.0 - 0.86*fillet*wall);
    // No direct light from a wall hit. The lower wall gets a dim bounce
    // from the pool; the lip and the exterior receive no additive colour.
    float bounce = wall*smoothstep(0.34,1.0,hit)*roughWall*openMask;
    reflected += vec3(0.150,0.013,0.001)*bounce;
    q.x = max(q.x, seam + 0.5/grid.x);
    vec3 deepInk = textureGrad(shiny2Sampler,q,dx,dy).rgb;
    float clearance = 20.0*textureLod(muEmissiveSampler,chart,0.0).r - 3.0;
    float freeWidth = clearance - taper*depth - mix(0.26,1.40,heavy);
    float core = smoothstep(0.04,0.50+1.15*heavy,freeWidth)*floorMix;
    // A cool contact band keeps even the brightest crest off the lip.
    float shadow = smoothstep(0.20,1.2+1.16*bed,freeWidth)
                 * smoothstep(0.50,1.0+1.35*bed,mouth);
    float occlusion = mix(0.19,1.07,shadow)*core;
    vec3 through = vec3(1.,0.025+0.975*shadow*shadow,0.24+0.76*shadow);
    flow = mix(flow, textureGrad(muEmissiveSampler,q*halfUV,ax,ay).rgb,nearWeight);
    float pool = smoothstep(0.8,3.4,mouth)*floorMix;
    if (pool > 0.0) {
      float swirl = muStream(q*grid*0.25,(flow.rg*2.0-1.0)*2.35,muLavaCycle.x*3.0);
      float orbit = 6.2831853*muLavaCycle.x;
      float ash = muLavaNoise(samplePoint*79.0 + vec3(cos(orbit),sin(orbit),0.7));
      float crust = smoothstep(0.41,0.75,0.43*swirl+0.17*scatter+0.40*ash);
      vec3 cooled = mix(vec3(1.14,1.04,0.98),vec3(0.105,0.024,0.006),crust);
      through *= mix(vec3(1.),cooled,pool);
    }
    lavaUV = mix(lavaUV,q,nearWeight);
    ember = mix(ember,deepInk,nearWeight);
    // Cover the painted orange in the base colour all the way to the
    // black return. A ray stopped by the wall cannot sample the top ink.
    float recess = max(lip,0.64*smoothstep(-1.55,0.06,mouth));
    cover = mix(cover,0.998*recess,nearWeight);
    lightFilter = mix(vec3(1.0),through*occlusion,nearWeight)*openMask;
    rock = reflected*nearWeight*socket;
  }
  // Block the underlying PBR highlight at the mouth even when the
  // relief fades to the distant LOD. Leave the surrounding trim intact.
  if (hasAtlas && profile.g > 0.10) {
    float bevelMask = smoothstep(-0.60,0.0,mouth)*(1.0-smoothstep(1.50,2.25,mouth));
    cover = max(cover,0.998*bevelMask);
  }
`;
