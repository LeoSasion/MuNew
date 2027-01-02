// Exercise the real terrain grid, marker state and vertex uploads without a GPU.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

function fixture() {
  const meshes = [], sparks = [];
  const flare = Promise.withResolvers();
  const world = {
    scene: {}, samples: 0,
    getTerrainHeight(x, z) { this.samples++; return x * .7 + z * .35; },
  };
  class Mesh {
    constructor(name) { this.name = name; meshes.push(this); }
    setParent() {}
    setEnabled(value) { this.visible = value; }
    isDisposed() { return false; }
    writes = { position: 0, uv: 0 };
    updateVerticesData(key, data) { this[key] = data.slice(); this.writes[key]++; }
  }
  class StandardMaterial {
    diffuseColor = { set() {} };
    specularColor = this.diffuseColor;
    ambientColor = this.diffuseColor;
    emissiveColor = { set: (...values) => { this.light = values; } };
  }
  const deps = {
    TILE_CM: 100, Mesh, StandardMaterial, Material: {}, Constants: {},
    VertexData: class { applyToMesh(mesh) { mesh.indices = this.indices; } },
    Vector3: class { set(x, y, z) { Object.assign(this, { x, y, z }); } },
    loadEffectTexture: (_, name) => name.includes('flare') ? flare.promise : Promise.resolve({}),
    spawnParticle: (_, ...args) => sparks.push(args), loadGLTF: () => new Promise(() => {}),
  };
  const file = new URL('../client/src/common/moveTargetEffect.ts', import.meta.url);
  const source = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'transform' })
    .replace(/^import [^;]*;|^export \{[^;]*;/gm, '').replace(/^export /gm, '');
  const types = Function(...Object.keys(deps), source + '\nreturn { TerrainDecal, MoveTargetEffect }')(...Object.values(deps));
  return { ...types, world, meshes, sparks, flare };
}

test('ribbons publish late textures, update on sample ticks and reset the UV span', async () => {
  const { world, meshes, flare, MoveTargetEffect } = fixture();
  const marker = new MoveTargetEffect(world);
  const ribbons = meshes.filter(mesh => mesh.name.startsWith('moveTargetRibbon'));
  marker.spawn(2, 3, 4, .25);
  marker.update(.04);
  marker.update(.04);
  assert.equal(ribbons.length, 4);
  assert.ok(ribbons.every(r => !r.visible));
  flare.resolve({});
  await flare.promise;
  marker.update(.01);
  const first = ribbons[0];
  assert.equal(first.position.length, 30 * 4 * 3);
  assert.deepEqual(first.indices.slice(0, 12), [2, 3, 7, 2, 7, 6, 0, 1, 5, 0, 5, 4]);
  assert.deepEqual(first.indices.slice(0, 12).map(i => first.uv[i * 2 + 1]),
    [1, 0, 0, 1, 0, 1, 0, 1, 1, 0, 1, 0]);
  assert.equal(first.uv[0], Math.fround(2 / 29));
  marker.update(.01);
  for (const mesh of ribbons) assert.deepEqual(mesh.writes, { position: 1, uv: 1 });
  for (let i = 0; i < 40; i++) marker.update(.04);
  assert.equal(first.uv[0], 1);
  assert.deepEqual(first.writes, { position: 41, uv: 28 });
  marker.spawn(9, 4, 1, -.6);
  marker.update(.04);
  assert.equal(first.uv[0], Math.fround(1 / 29));
  for (let i = 12; i < first.position.length; i++) assert.equal(first.position[i], first.position[i % 12]);
  for (let i = 0; i < 100; i++) marker.update(.04);
  assert.ok(meshes.every(mesh => !mesh.visible));
});

test('padded edges reuse heights and UVs while masked decals still evaluate each vertex', async () => {
  const { world, meshes, TerrainDecal } = fixture();
  const decal = new TerrainDecal(world, 'grid', 'spot', 4);
  await Promise.resolve();
  const draw = open => decal.draw(world, 2.5, 3.5, .5, 22, [1, .7, .3], open);
  draw();
  const [mesh] = meshes;
  const { position, uv } = mesh;
  assert.equal(world.samples, 4);
  let calls = 0;
  draw(() => { calls++; return true; });
  assert.equal(calls, 36);
  assert.deepEqual(mesh.position, position);
  assert.deepEqual(mesh.uv, uv);
});
