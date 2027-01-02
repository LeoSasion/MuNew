import { isGround } from '../worldRay/maps';
import { Matrix, Mesh, VertexBuffer, VertexData } from '../libs/babylon/exports';
import type { AbstractMesh, Material, Scene, SubMesh } from '../libs/babylon/exports';
import { boxInView } from '../common/shadowBounds';
import { terrainClock } from '../libs/mu/terrainLighting';

/** A snapshot owns its buffers. Mesh and material are read-only handles for texture extraction. */
export interface GeometryPart {
  mesh: AbstractMesh;
  material: Material;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  colors?: Float32Array;
  layers?: Int16Array;
}

function placements(mesh: AbstractMesh, live: boolean): Matrix[] {
  const world = mesh.getWorldMatrix();
  if (!(mesh instanceof Mesh) || !mesh.hasThinInstances) return [world];
  const matrices = mesh.thinInstanceGetWorldMatrices();
  const planes = live ? null : mesh.getScene().frustumPlanes;
  const boxes: Float32Array | undefined = mesh.metadata?.placementBounds;
  const result: Matrix[] = [];
  for (let i = 0; i < Math.min(mesh.thinInstanceCount, matrices.length); i++) {
    // A prop batch spans a 32-tile area. Its bounds table is already in world space.
    if (boxes && planes && boxes.length === matrices.length * 6) {
      const b = i * 6;
      if (
        !boxInView(
          planes,
          boxes[b],
          boxes[b + 1],
          boxes[b + 2],
          boxes[b + 3],
          boxes[b + 4],
          boxes[b + 5],
          0.25
        )
      )
        continue;
    }
    // The converter leaves a reflection on the parent, separate from each placement.
    result.push(matrices[i].multiply(world));
  }
  return result;
}

/** Compact disjoint ranges, including the terrain's visible 16x16 blocks, into one material. */
function topology(mesh: AbstractMesh, subs: SubMesh[], live: boolean, ground?: ArrayLike<number>) {
  const src = mesh.getIndices();
  const indexed = src?.length && !(mesh instanceof Mesh && mesh.isUnIndexed);
  const planes = live ? null : mesh.getScene().frustumPlanes;
  const lookup = new Int32Array(mesh.getTotalVertices()).fill(-1);
  const vertices: number[] = [];
  const indices: number[] = [];
  for (const sub of subs) {
    const start = indexed ? sub.indexStart : sub.verticesStart;
    const count = indexed ? sub.indexCount : sub.verticesCount;
    for (let j = start; j < start + count - (count % 3); j++) {
      // In Lorencia whole 16x16 blocks can pass Babylon's coarse test because
      // a detached tile is pushed to Y = -10000. Keep UV bounds tight for the
      // ground atlas by testing the unit quads of groundArrays.ts as well.
      if (ground && indexed && (j - start) % 6 === 0) {
        const p = src[j] * 3;
        const low = Math.min(ground[p + 1], ground[p + 4], ground[p + 7], ground[p + 10]);
        const high = Math.max(ground[p + 1], ground[p + 4], ground[p + 7], ground[p + 10]);
        if (
          high <= -10000 ||
          (planes &&
            !boxInView(
              planes,
              ground[p],
              low,
              ground[p + 2],
              ground[p] + 1,
              high,
              ground[p + 2] + 1,
              0.25
            ))
        ) {
          j += 5;
          continue;
        }
      }
      const v = indexed ? src[j] : j;
      if (lookup[v] === -1) {
        lookup[v] = vertices.length;
        vertices.push(v);
      }
      indices.push(lookup[v]);
    }
  }
  return { vertices, indices };
}

// Preserve Babylon's left-handed triangle order even for mirrored GLB roots.
// The final Z reflection in the renderer then produces right-handed faces.
function orient(part: GeometryPart): void {
  const { positions: p, indices: ix, normals: n } = part;
  for (let i = 0; i < ix.length; i += 3) {
    const a = ix[i] * 3,
      b = ix[i + 1] * 3,
      c = ix[i + 2] * 3;
    const x = p[b] - p[a],
      y = p[b + 1] - p[a + 1],
      z = p[b + 2] - p[a + 2];
    const u = p[c] - p[a],
      v = p[c + 1] - p[a + 1],
      w = p[c + 2] - p[a + 2];
    const d =
      (y * w - z * v) * (n[a] + n[b] + n[c]) +
      (z * u - x * w) * (n[a + 1] + n[b + 1] + n[c + 1]) +
      (x * v - y * u) * (n[a + 2] + n[b + 2] + n[c + 2]);
    if (d > 0) {
      const swap = ix[i + 1];
      ix[i + 1] = ix[i + 2];
      ix[i + 2] = swap;
    }
  }
}

function collect(mesh: AbstractMesh, output: GeometryPart[], live: boolean): void {
  const byMaterial = new Map<Material, SubMesh[]>();
  const planes = live ? null : mesh.getScene().frustumPlanes;
  for (const sub of mesh.subMeshes) {
    const mat = sub.getMaterial();
    // Projected shadow clones use the same triangles as their owner. The new renderer
    // draws real shadows, so the clones would duplicate every occluder.
    if (!mat || mat.fillMode !== 0 || mat.alpha <= 0 || mat.name.startsWith('objectShadow'))
      continue;
    if (mesh.metadata?.terrain && planes && !sub.isInFrustum(planes)) continue;
    const group = byMaterial.get(mat);
    if (!group) byMaterial.set(mat, [sub]);
    else group.push(sub);
  }
  if (!byMaterial.size) return;
  const worlds = placements(mesh, live);
  if (!worlds.length) return;
  // Babylon applies the current morph weights and skeleton palette to a copy. CPU
  // skinned buffers already hold the pose and must not receive the bones twice.
  const skin = mesh.useBones && mesh.computeBonesUsingShaders;
  const positions = mesh.getPositionData(skin, true);
  if (!positions) return;
  const normals = mesh.getNormalsData(skin, true);
  const uv = mesh.getVerticesData(VertexBuffer.UVKind);
  const color = mesh.getVerticesData(VertexBuffer.ColorKind);
  const source = mesh.subMeshes[0].getRenderingMesh();
  const colorSize = source.getVertexBuffer(VertexBuffer.ColorKind)?.getSize();
  const ids = mesh.metadata?.terrain
    ? source.getVertexBuffer(VertexBuffer.UV2Kind)?.getData()
    : null;
  const scroll = mesh.metadata?.uvScroll;
  const du = scroll?.u ?? 0,
    dv = scroll?.v ?? 0;
  const inverseTranspose = Matrix.Identity();
  for (const [material, subs] of byMaterial) {
    const { vertices, indices } = topology(
      mesh,
      subs,
      live,
      isGround(mesh) ? positions : undefined
    );
    if (!indices.length) continue;
    const size = worlds.length * vertices.length;
    const part: GeometryPart = {
      mesh,
      material,
      positions: new Float32Array(size * 3),
      normals: new Float32Array(size * 3),
      uvs: new Float32Array(size * 2),
      indices: new Uint32Array(worlds.length * indices.length),
    };
    if (color && colorSize) part.colors = new Float32Array(size * 4);
    if (ids instanceof Int16Array) part.layers = new Int16Array(size * 2);
    let k = 0,
      t = 0;
    for (const world of worlds) {
      const m = world.m;
      world.toNormalMatrix(inverseTranspose);
      const r = inverseTranspose.m;
      for (const index of indices) part.indices[t++] = k + index;
      for (const i of vertices) {
        const s = i * 3,
          p = k * 3;
        const x = positions[s],
          y = positions[s + 1],
          z = positions[s + 2];
        part.positions[p] = x * m[0] + y * m[4] + z * m[8] + m[12];
        part.positions[p + 1] = x * m[1] + y * m[5] + z * m[9] + m[13];
        part.positions[p + 2] = x * m[2] + y * m[6] + z * m[10] + m[14];
        if (normals) {
          const a = normals[s],
            b = normals[s + 1],
            c = normals[s + 2];
          const nx = a * r[0] + b * r[4] + c * r[8];
          const ny = a * r[1] + b * r[5] + c * r[9];
          const nz = a * r[2] + b * r[6] + c * r[10];
          const scale = 1 / (Math.hypot(nx, ny, nz) || 1);
          part.normals[p] = nx * scale;
          part.normals[p + 1] = ny * scale;
          part.normals[p + 2] = nz * scale;
        }
        if (uv) {
          part.uvs[k * 2] = uv[i * 2] + du;
          part.uvs[k * 2 + 1] = uv[i * 2 + 1] + dv;
        }
        if (color && colorSize && part.colors) {
          const c = i * colorSize;
          part.colors[k * 4] = color[c];
          part.colors[k * 4 + 1] = color[c + 1];
          part.colors[k * 4 + 2] = color[c + 2];
          part.colors[k * 4 + 3] = colorSize === 4 ? color[c + 3] : 1;
        }
        if (part.layers && ids instanceof Int16Array) {
          part.layers[k * 2] = ids[i * 2];
          part.layers[k * 2 + 1] = ids[i * 2 + 1];
        }
        k++;
      }
    }
    if (!normals) VertexData.ComputeNormals(part.positions, part.indices, part.normals);
    else orient(part);
    output.push(part);
  }
}

// Lorencia's ordinary grass draw uses per-instance attributes with a template
// blade at the origin. Recreate the unburnt blade in world space with the
// current field's own roots, colour ramp and wind clock (terrainGrass.ts).
// The optional GPU compaction path does not expose those attributes to JS.
function collectGrass(mesh: Mesh, parts: GeometryPart[], live: boolean): void {
  const material = mesh.material;
  const scene = mesh.getScene();
  const eye = scene.activeCamera?.globalPosition;
  const root = mesh.getVertexBuffer('iRoot')?.getData();
  const tint = mesh.getVertexBuffer('iTint')?.getData();
  const src = mesh.getVerticesData(VertexBuffer.PositionKind);
  const triangles = mesh.getIndices();
  if (
    !eye ||
    !material ||
    !(root instanceof Float32Array) ||
    !(tint instanceof Float32Array) ||
    !src ||
    !triangles
  )
    return;
  const ramp = scene.getTextureByName('terrainGrassRamp')?.getInternalTexture();
  const texels = ramp?._bufferView;
  const time = terrainClock();
  const blades: number[] = [];
  const limit = Math.min(mesh.forcedInstanceCount * 4, root.length, tint.length);
  for (let i = 0; i < limit; i += 4) {
    const x = root[i],
      y = root[i + 1],
      z = root[i + 2];
    if (tint[i + 3] <= 0 || Math.hypot(x - eye.x, z - eye.z) >= 34) continue;
    if (
      !live &&
      scene.frustumPlanes &&
      !boxInView(scene.frustumPlanes, x, y, z, x, y + tint[i + 3], z, 0.5)
    )
      continue;
    blades.push(i);
  }
  if (!blades.length) return;
  const stride = src.length / 3,
    count = stride * blades.length;
  const positions = new Float32Array(count * 3),
    normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2),
    colors = new Float32Array(count * 4);
  const indices = new Uint32Array(triangles.length * blades.length);
  let vertex = 0,
    index = 0;
  for (const i of blades) {
    const x = root[i],
      y = root[i + 1],
      z = root[i + 2];
    const slot = Math.floor(root[i + 3]),
      seed = root[i + 3] - slot;
    const yaw = seed * Math.PI * 2,
      dx = Math.cos(yaw),
      dz = Math.sin(yaw);
    const d = Math.max(0, (Math.hypot(x - eye.x, z - eye.z) - 26) / 8);
    const height = tint[i + 3] * (1 - d * d * (3 - 2 * d));
    const width = 0.018 * (0.75 + 0.55 * ((seed * 91.71) % 1));
    const gust =
      0.1 + 0.26 * Math.sin(time * 1.15 + x * 0.42) + 0.05 * Math.sin(time * 3.1 + x * 1.9 + yaw);
    const arc = stride > 7 ? 0.15 + 0.7 * ((seed * 37.13) % 1) : 0;
    for (const t of triangles) indices[index++] = vertex + t;
    for (let j = 0; j < stride; j++, vertex++) {
      const p = vertex * 3,
        c = vertex * 4;
      const h = src[j * 3 + 1],
        u = src[j * 3],
        curve = arc * Math.pow(h, 1.6);
      positions[p] = x + dx * u * width - height * (dz * curve + gust * h * h);
      positions[p + 1] = y + height * (h - 0.45 * curve * curve);
      positions[p + 2] = z + dz * u * width + height * dx * curve;
      const tilt = 0.6 + curve,
        norm = 1 / Math.hypot(1, tilt, u);
      normals[p] = (dz + dx * u) * norm;
      normals[p + 1] = tilt * norm;
      normals[p + 2] = (-dx + dz * u) * norm;
      uvs[vertex * 2] = u + 0.5;
      uvs[vertex * 2 + 1] = h;
      const shade = (0.74 + 0.61 * h) * (1 + (seed - 0.5) * 0.18);
      const row = ramp ? Math.round((ramp.height - 1) * h) : 0;
      const offset = 4 * (row * (ramp?.width ?? 0) + slot);
      for (let k = 0; k < 3; k++) {
        const value =
          texels instanceof Uint8Array && texels[offset + 3]
            ? texels[offset + k] / 255
            : [0.35, 0.46, 0.18][k];
        colors[c + k] = Math.pow(Math.min(1, value * shade), 2.2);
      }
      colors[c + 3] = 1;
    }
  }
  parts.push({ mesh, material, positions, normals, uvs, colors, indices });
}

/** Call just after scene.render(), before advancing the camera or the animation clock. */
export function extractGeometry(
  scene: Scene,
  liveMeshes?: readonly AbstractMesh[]
): GeometryPart[] {
  const parts: GeometryPart[] = [];
  // A live view must keep geometry behind the camera. Use the loaded world
  // cells and all placements within them, leaving visibility testing to RaySynapse.
  const active = liveMeshes
    ? { data: liveMeshes, length: liveMeshes.length }
    : scene.getActiveMeshes();
  for (let i = 0; i < active.length; i++) {
    const mesh = active.data[i];
    if (
      !mesh.isVisible ||
      mesh.visibility <= 0 ||
      !mesh.isEnabled() ||
      !mesh.subMeshes?.length ||
      !mesh.getTotalVertices()
    )
      continue;
    // The map apron is another material draw with non-tile UVs. The town is
    // entirely on the real terrain. The sky is owned by the target renderer.
    if (mesh.name.startsWith('_worldEdge_') || mesh.name === 'skyDome' || mesh.name === 'skyline')
      continue;
    if (mesh.name === '_grass_field' && mesh instanceof Mesh)
      collectGrass(mesh, parts, !!liveMeshes);
    else collect(mesh, parts, !!liveMeshes);
  }
  return parts;
}
