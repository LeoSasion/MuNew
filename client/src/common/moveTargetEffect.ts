import { TILE_CM } from './terrain/consts';
import {
  AnimationGroup,
  Constants,
  Material,
  Mesh,
  Quaternion,
  StandardMaterial,
  TransformNode,
  Vector3,
  VertexData,
  type AbstractMesh,
  type Scene,
} from '../libs/babylon/exports';
import { loadEffectTexture } from './effectTexture';
export { loadEffectTexture } from './effectTexture';
import { getMaterial, loadGLTF } from './modelLoader';
import { BlendState } from './objects/enum';
import { spawnParticle } from './effectParticles';
import { clampAlpha } from '../effects/clampAlpha';
import type { World } from '../ecs/world';

const TICKS_PER_SECOND = 25;

const GROUND_CLEARANCE = 5 / TILE_CM;

const MODEL_SCALE = 0.6;

const MODEL_ANIMATION_SPEED = (0.3 * TICKS_PER_SECOND) / 24;

const ORANGE: readonly [number, number, number] = [1, 0.7, 0.3];

const YELLOW: readonly [number, number, number] = [1, 1, 0];

function excludeFromGlow(world: World, mesh: Mesh | AbstractMesh): void {
  world.scene.look?.glow.addExcludedMesh(mesh as Mesh);
}

function createAdditiveMaterial(scene: Scene, name: string): StandardMaterial {
  const material = new StandardMaterial(name, scene);

  material.diffuseColor.set(0, 0, 0);
  material.specularColor.set(0, 0, 0);
  material.ambientColor.set(0, 0, 0);
  material.disableLighting = true;

  material.alphaMode = Constants.ALPHA_ONEONE;
  material.transparencyMode = Material.MATERIAL_ALPHABLEND;
  material.backFaceCulling = false;
  material.disableDepthWrite = true;

  return material;
}

/**
 * RenderTerrainAlphaBitmap (ZzzLodTerrain.cpp:1930): a texture draped over
 * the terrain grid around (x, y), `scale` tiles wide, rotated in place.
 */
export class TerrainDecal {
  readonly #cols: number;
  readonly #mesh: Mesh;
  readonly #material: StandardMaterial;
  readonly #positions: Float32Array;
  readonly #uvs: Float32Array;
  readonly #lineX: Float64Array;
  readonly #lineY: Float64Array;
  #textured = false;
  #dark = false;

  constructor(
    world: World,
    name: string,
    textureFile: string,
    maxScale: number,
    blend: 'additive' | 'alpha' | 'subtract' = 'additive'
  ) {
    this.#cols = Math.ceil(maxScale) + 2;

    const verts = this.#cols * this.#cols;

    this.#positions = new Float32Array(verts * 3);
    this.#uvs = new Float32Array(verts * 2);
    this.#lineX = new Float64Array(this.#cols);
    this.#lineY = new Float64Array(this.#cols);

    const indices: number[] = [];

    for (let j = 0; j < this.#cols - 1; j++) {
      for (let i = 0; i < this.#cols - 1; i++) {
        const a = i + j * this.#cols;

        indices.push(a, a + 1, a + this.#cols + 1);
        indices.push(a, a + this.#cols + 1, a + this.#cols);
      }
    }

    const mesh = new Mesh(name, world.scene);

    const data = new VertexData();
    data.positions = this.#positions;
    data.uvs = this.#uvs;
    data.indices = indices;
    data.applyToMesh(mesh, true);

    mesh.setParent(world.mapParent);
    mesh.isPickable = false;

    mesh.alwaysSelectAsActiveMesh = true;

    mesh.material = this.#material = createAdditiveMaterial(
      world.scene,
      `${name}Material`
    );
    if (blend === 'alpha') {
      // EnableAlphaBlend(): straight alpha from the texture (blood, footprints).
      this.#material.alphaMode = Constants.ALPHA_COMBINE;
      this.#material.useAlphaFromDiffuseTexture = true;
    } else if (blend === 'subtract') {
      // EnableAlphaBlendMinus (the Blind circle): black, the sheet's luminance as coverage, `setAlpha` its strength.
      this.#material.alphaMode = Constants.ALPHA_COMBINE;
      clampAlpha(this.#material);
      this.#dark = true;
    }

    this.#material.zOffset = -2;

    excludeFromGlow(world, mesh);

    mesh.setEnabled(false);

    this.#mesh = mesh;

    void loadEffectTexture(world.scene, textureFile).then(texture => {
      if (mesh.isDisposed()) return;
      if (this.#dark) {
        // A clone, so the shared sheet's other users keep their own alpha.
        const own = texture.clone();
        own.getAlphaFromRGB = true;
        this.#material.opacityTexture = own;
        this.#textured = true;
        return;
      }
      // Straight-alpha decals (blood, footprints) need the texture flagged,
      // otherwise useAlphaFromDiffuseTexture is ignored and the black
      // background of the TGA is drawn.
      texture.hasAlpha = this.#material.alphaMode === Constants.ALPHA_COMBINE;
      this.#material.diffuseTexture = texture;
      this.#textured = true;
    }).catch(error => {
      if (!mesh.isDisposed()) console.warn('[effects] decal texture unavailable', textureFile, error);
    });
  }

  hide(): void {
    this.#mesh.setEnabled(false);
  }

  /** The mesh and its material go; the texture is the shared cache's. */
  dispose(): void {
    this.#mesh.dispose(false, false);
    if (this.#dark) this.#material.opacityTexture?.dispose();
    this.#material.dispose();
  }

  get enabled(): boolean {
    return this.#mesh.isEnabled(false);
  }

  /** o->Alpha of the pointer effect (fade-out during its last 50 ticks). */
  setAlpha(alpha: number): void {
    this.#material.alpha = alpha;
  }

  #gridLines(a: number, b: number, out: Float64Array): void {
    let n = 0;

    out[n++] = a;

    for (let t = Math.floor(a) + 1; t < b && n < out.length - 1; t++) {
      out[n++] = t;
    }

    while (n < out.length) out[n++] = b;
  }

  draw(
    world: World,
    x: number,
    y: number,
    scale: number,
    rotationDeg: number,
    light: readonly [number, number, number],
    /**
     * Tiles the decal may cover. A vertex on a closed tile takes the
     * texture's edge, which is black on an additive sheet, so the decal
     * stops at a wall instead of draping the floor behind it.
     */
    open?: (x: number, y: number) => boolean
  ): void {
    if (!this.#textured || scale <= 0) return;

    const half = scale * 0.5;

    const x0 = x - half;
    const y0 = y - half;

    this.#gridLines(x0, x + half, this.#lineX);
    this.#gridLines(y0, y + half, this.#lineY);

    const angle = (rotationDeg * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);

    const positions = this.#positions;
    const uvs = this.#uvs;

    for (let j = 0; j < this.#cols; j++) {
      const wy = this.#lineY[j];

      const row = j * this.#cols;
      // The fixed grid pads the last edge with repeated coordinates. Copy
      // complete rows and columns without sampling that edge a second time.
      // Keep callbacks in their original order for decals with a tile mask.
      if (!open && wy === this.#lineY[j - 1]) {
        positions.copyWithin(row * 3, (row - this.#cols) * 3, row * 3);
        uvs.copyWithin(row * 2, (row - this.#cols) * 2, row * 2);
        continue;
      }
      const dv = (wy - y0) / scale - 0.5;
      for (let i = 0; i < this.#cols; i++) {
        const wx = this.#lineX[i];
        const v = i + row;
        if (!open && wx === this.#lineX[i - 1]) {
          positions.copyWithin(v * 3, (v - 1) * 3, v * 3);
          uvs.copyWithin(v * 2, (v - 1) * 2, v * 2);
          continue;
        }

        positions[v * 3 + 0] = wx;
        positions[v * 3 + 1] =
          world.getTerrainHeight(wx, wy) + GROUND_CLEARANCE;
        positions[v * 3 + 2] = wy;

        const du = (wx - x0) / scale - 0.5;

        if (open && !open(wx, wy)) {
          uvs[v * 2 + 0] = -1;
          uvs[v * 2 + 1] = -1;
          continue;
        }

        uvs[v * 2 + 0] = du * cos - dv * sin + 0.5;
        uvs[v * 2 + 1] = du * sin + dv * cos + 0.5;
      }
    }

    this.#mesh.updateVerticesData('position', positions);
    this.#mesh.updateVerticesData('uv', uvs);

    if (!this.#dark) this.#material.emissiveColor.set(light[0], light[1], light[2]);
    this.#mesh.setEnabled(true);
  }
}

const CURSORPIN1 = 'Effect/cursorpin01.OZJ';

const CURSORPIN2 = 'Effect/cursorpin02.OZJ';

const EMPACT01 = 'Effect/empact01.OZJ';

const FLARE01 = 'Effect/flare01.OZJ';

const RIBBON_TAILS = 30;

const RIBBON_SCALE = 5;

const RIBBON_LIFETIME = 100;

class Ribbon {
  readonly #mesh: Mesh;
  readonly #positions = new Float32Array(RIBBON_TAILS * 4 * 3);
  readonly #uvs = new Float32Array(RIBBON_TAILS * 4 * 2);
  #uploaded = 0;
  #textured = false;

  constructor(world: World, private readonly index: number) {
    // Adjacent quads share a cross-section with the same U and V. Keep
    // the two strips' winding, triangle order and opposite V directions.
    const indices: number[] = [];
    for (let b = 0; b < (RIBBON_TAILS - 1) * 4; b += 4) {
      indices.push(b + 2, b + 3, b + 7, b + 2, b + 7, b + 6);
      indices.push(b, b + 1, b + 5, b, b + 5, b + 4);
    }

    const mesh = new Mesh(`moveTargetRibbon${index}`, world.scene);

    const data = new VertexData();
    data.positions = this.#positions;
    data.uvs = this.#uvs;
    data.indices = indices;
    data.applyToMesh(mesh, true);

    mesh.setParent(world.mapParent);
    mesh.isPickable = false;
    mesh.alwaysSelectAsActiveMesh = true;
    mesh.setEnabled(false);

    const material = createAdditiveMaterial(world.scene, `moveTargetRibbon${index}Material`);
    material.emissiveColor.set(...YELLOW);
    mesh.material = material;
    excludeFromGlow(world, mesh);
    this.#mesh = mesh;

    void loadEffectTexture(world.scene, FLARE01).then(texture => {
      if (mesh.isDisposed()) return;
      texture.hasAlpha = material.alphaMode === Constants.ALPHA_COMBINE;
      material.diffuseTexture = texture;
      this.#textured = true;
    }).catch(error => {
      if (!mesh.isDisposed()) console.warn('[effects] ribbon texture unavailable', FLARE01, error);
    });
  }

  reset(): void {
    this.#uploaded = 0;
    this.#mesh.setEnabled(false);
  }

  update(segments: number, sample: boolean, time: number, centre: Vector3, ax: number, az: number): void {
    if (sample) this.#pushTail(time, centre, ax, az, segments === 1);
    // A late texture must publish the retained trail even between samples.
    if (!this.#textured || !segments || (!sample && this.#uploaded)) return;
    this.#mesh.updateVerticesData('position', this.#positions);
    if (this.#uploaded === segments) return;

    for (let j = 0; j <= segments; j++) {
      const u = (segments - j) / (RIBBON_TAILS - 1);
      const i = j * 8;
      this.#uvs[i] = this.#uvs[i + 2] = this.#uvs[i + 4] = this.#uvs[i + 6] = u;
      this.#uvs[i + 3] = this.#uvs[i + 5] = 1;
    }
    this.#mesh.updateVerticesData('uv', this.#uvs);
    if (!this.#uploaded) this.#mesh.setEnabled(true);
    this.#uploaded = segments;
  }

  #pushTail(time: number, centre: Vector3, ax: number, az: number, seed: boolean): void {
    const frame = (this.index % 2 ? time : -time) + this.index * 53731;

    const speed0 = 0.048;
    const speed1 = 0.0613;
    const speed2 = 0.1113;

    const s = Math.sin((frame + 55555) * speed0);
    const dirTemp0 = s * Math.cos(frame * speed1);
    const dirTemp1 = s * Math.sin(frame * speed1);
    const dirTemp2 = Math.cos((frame + 55555) * speed0);

    const sinAdd = Math.sin((frame + 11111) * speed2);
    const cosAdd = Math.cos((frame + 11111) * speed2);

    const dirX = cosAdd * dirTemp1 - sinAdd * dirTemp2;
    const dirY = sinAdd * dirTemp1 + cosAdd * dirTemp2;
    const dirZ = dirTemp0;

    const px = centre.x + (dirX * 20) / TILE_CM;
    const pz = centre.z + (dirY * 20) / TILE_CM;
    const py = centre.y + (10 + 100 + dirZ * 40) / TILE_CM;

    const tails = this.#positions;
    if (!seed) tails.copyWithin(12, 0);
    const ay = RIBBON_SCALE * 0.5 / TILE_CM;

    tails[0] = px - ax;
    tails[1] = py;
    tails[2] = pz - az;

    tails[3] = px + ax;
    tails[4] = py;
    tails[5] = pz + az;

    tails[6] = px;
    tails[7] = py - ay;
    tails[8] = pz;

    tails[9] = px;
    tails[10] = py + ay;
    tails[11] = pz;

    // Duplicating the last section leaves every unused triangle degenerate.
    if (seed) for (let i = 12; i < tails.length; i += 12) tails.copyWithin(i, 0, 12);
  }
}

class Flash {
  lifeTime = 0;
  scale = 0;
  alpha = 1;
  readonly light: [number, number, number] = [...ORANGE];

  reset(ticks: number, scale: number): void {
    this.lifeTime = ticks;
    this.scale = scale;
    this.alpha = 1;
    for (let i = 0; i < 3; i++) this.light[i] = ORANGE[i];
  }

  step(f: number): boolean {
    if (this.lifeTime <= 10) {
      this.alpha = Math.max(0, this.alpha - 0.05 * f);
      const gain = Math.pow(this.alpha, f);
      for (let i = 0; i < 3; i++) this.light[i] *= gain;
    }
    this.lifeTime -= f;
    return this.lifeTime > 0;
  }
}

export class MoveTargetEffect {
  readonly #world: World;

  #worldTimeMs = 0;

  #live = false;
  readonly #position = new Vector3();
  #yaw = 0;
  #lifeTime = 0;
  #blendMeshLight = 1;
  #sparkDue = 0;
  #lastBurst = -1;

  #modelNode: TransformNode | null = null;
  #modelAnimation: AnimationGroup | null = null;
  #modelLight: Vector3 | null = null;
  #modelLoading = false;

  readonly #pin2 = new Flash();
  #pin2Growing = false;
  readonly #pin2Decal: TerrainDecal;
  readonly #ring = new Flash();
  #ringAngle = 0;
  readonly #ringLight: [number, number, number] = [...ORANGE];
  readonly #ringDecals: readonly [TerrainDecal, TerrainDecal];
  readonly #pin1: readonly { flash: Flash; decal: TerrainDecal }[];

  readonly #ribbons: readonly Ribbon[];
  #ribbonLife = 0;
  #ribbonDue = 0;
  #segments = 0;
  #ax = 0;
  #az = 0;

  constructor(world: World) {
    this.#world = world;

    this.#pin2Decal = new TerrainDecal(world, 'moveTargetPin2', CURSORPIN2, 1.8);

    this.#ringDecals = [
      new TerrainDecal(world, 'moveTargetRing0', EMPACT01, 0.8),
      new TerrainDecal(world, 'moveTargetRing1', EMPACT01, 0.96),
    ];

    this.#pin1 = [0, 1, 2].map(i => ({
      flash: new Flash(),
      decal: new TerrainDecal(world, `moveTargetPin1_${i}`, CURSORPIN1, 1.2),
    }));

    this.#ribbons = [0, 1, 2, 3].map(i => new Ribbon(world, i));
  }

  spawn(x: number, y: number, z: number, yaw: number): void {
    this.#position.set(x, y, z);
    this.#yaw = yaw;

    this.#live = true;
    this.#lifeTime = 30;
    this.#blendMeshLight = 1;
    this.#sparkDue = 0;
    this.#lastBurst = -1;

    if (this.#modelAnimation) {
      this.#modelAnimation.stop();
      this.#modelAnimation.play(true);
    }

    this.#loadModel();

    this.#pin2.reset(30, 1.8);
    this.#pin2Growing = false;
    this.#ring.reset(24, 0.8);
    this.#ringAngle = 0;
    for (const { flash, decal } of this.#pin1) {
      flash.lifeTime = 0;
      decal.hide();
    }

    const half = RIBBON_SCALE * 0.5;
    this.#ax = (half * Math.cos(yaw)) / TILE_CM;
    this.#az = (half * Math.sin(yaw)) / TILE_CM;
    this.#ribbonLife = RIBBON_LIFETIME;
    this.#ribbonDue = this.#segments = 0;
    for (const ribbon of this.#ribbons) ribbon.reset();
  }

  update(deltaSeconds: number): void {
    this.#worldTimeMs += deltaSeconds * 1000;

    const f = Math.min(1, deltaSeconds * TICKS_PER_SECOND);

    this.#updateModel(f);
    this.#updatePin2(f);
    this.#updateRing(f);
    this.#updatePin1(f);
    this.#updateRibbons(f);
  }

  #updateModel(f: number): void {
    if (!this.#live) return;

    this.#sparkDue += f;
    if (this.#sparkDue > 4) this.#sparkDue = 4;

    while (this.#sparkDue >= 1) {
      this.#sparkDue -= 1;

      void spawnParticle(
        this.#world.scene,
        'spark03_24',
        {
          x: this.#position.x,
          y: this.#position.y + 110 / TILE_CM,
          z: this.#position.z,
        },
        this.#yaw,
        1,
        ORANGE
      );
    }

    const marker = Math.trunc(this.#lifeTime);

    if (marker % 15 === 0 && marker !== this.#lastBurst) {
      this.#lastBurst = marker;
      this.#spawnPin1();
    }

    if (this.#lifeTime <= 10) {
      this.#blendMeshLight -= 0.05 * f;
      if (this.#blendMeshLight < 0) this.#blendMeshLight = 0;
    }

    this.#lifeTime -= f;

    if (this.#lifeTime <= 0) {
      this.#live = false;
      this.#modelNode?.setEnabled(false);
      return;
    }

    const node = this.#modelNode;
    if (!node) return;

    node.position.copyFrom(this.#position);
    node.rotation.y = this.#yaw;
    node.setEnabled(true);

    this.#modelLight?.set(
      ORANGE[0] * this.#blendMeshLight,
      ORANGE[1] * this.#blendMeshLight,
      ORANGE[2] * this.#blendMeshLight
    );
  }

  #updatePin2(f: number): void {
    const pin = this.#pin2;
    if (pin.lifeTime <= 0) return;
    if (pin.scale >= 1.8) this.#pin2Growing = false;
    else if (pin.scale <= 0.8) this.#pin2Growing = true;
    pin.scale += (this.#pin2Growing ? 0.15 : -0.15) * f;

    if (!pin.step(f)) return this.#pin2Decal.hide();
    this.#pin2Decal.draw(this.#world, this.#position.x, this.#position.z, pin.scale, 0, pin.light);
  }

  #updateRing(f: number): void {
    const ring = this.#ring;
    if (ring.lifeTime <= 0) return;
    this.#ringAngle += 2 * f;
    const [inner, outer] = this.#ringDecals;
    if (!ring.step(f)) {
      inner.hide();
      outer.hide();
      return;
    }
    const { x, z } = this.#position;
    const light = this.#ringLight;
    for (let i = 0; i < 3; i++) light[i] = ring.light[i] * ring.alpha;
    inner.draw(this.#world, x, z, ring.scale, -this.#ringAngle, light);
    outer.draw(this.#world, x, z, ring.scale * 1.2, this.#ringAngle, light);
  }

  #spawnPin1(): void {
    this.#pin1.find(pin => pin.flash.lifeTime <= 0)?.flash.reset(20, 1.2);
  }

  #updatePin1(f: number): void {
    for (const { flash, decal } of this.#pin1) {
      if (flash.lifeTime <= 0) continue;
      flash.scale -= 0.04 * f;
      if (!flash.step(f) || flash.scale <= 0.2) {
        flash.lifeTime = 0;
        decal.hide();
      } else {
        decal.draw(this.#world, this.#position.x, this.#position.z, flash.scale, 0, flash.light);
      }
    }
  }

  #updateRibbons(f: number): void {
    if (this.#ribbonLife <= 0) return;
    this.#ribbonLife -= f;
    if (this.#ribbonLife <= 0) {
      for (const ribbon of this.#ribbons) ribbon.reset();
      return;
    }
    // All four trails are born together. The frame step is capped at one tick.
    this.#ribbonDue += f;
    const sample = this.#ribbonDue >= 1;
    if (sample) {
      this.#ribbonDue--;
      this.#segments = Math.min(this.#segments + 1, RIBBON_TAILS - 1);
    }
    const time = Math.trunc(this.#worldTimeMs / 40);
    for (const ribbon of this.#ribbons)
      ribbon.update(this.#segments, sample, time, this.#position, this.#ax, this.#az);
  }

  #loadModel(): void {
    if (this.#modelNode || this.#modelLoading) return;

    this.#modelLoading = true;

    void loadGLTF('Effect/MoveTargetPosEffect.glb', this.#world).then(gltf => {
      const node = new TransformNode('moveTargetPin', this.#world.scene);
      node.setParent(this.#world.mapParent);
      node.rotationQuaternion = null;
      node.scaling.setAll(MODEL_SCALE);

      gltf.mesh.setParent(node);
      gltf.mesh.position.setAll(0);
      gltf.mesh.scaling.set(1, -1, 1);
      gltf.mesh.rotationQuaternion = Quaternion.FromEulerAngles(
        -Math.PI / 2,
        0,
        0
      );

      const bodyLight = new Vector3(ORANGE[0], ORANGE[1], ORANGE[2]);

      const bright = getMaterial(
        this.#world.scene,
        false,
        Material.MATERIAL_ALPHABLEND,
        BlendState.ALPHA_ONEOE,
        true
      );

      gltf.mesh.getChildMeshes(false).forEach((mesh: AbstractMesh) => {
        mesh.metadata ??= {};
        mesh.metadata.bodyLight = bodyLight;
        mesh.metadata.brightMesh = true;
        mesh.isPickable = false;
        mesh.alwaysSelectAsActiveMesh = true;
        mesh.material = bright;

        excludeFromGlow(this.#world, mesh);
      });

      this.#modelLight = bodyLight;
      this.#modelNode = node;
      this.#modelAnimation = gltf.animationGroups[0] ?? null;

      if (this.#modelAnimation) {
        this.#modelAnimation.speedRatio = MODEL_ANIMATION_SPEED;
        this.#modelAnimation.play(true);
      }

      node.setEnabled(this.#live);
    });
  }
}
