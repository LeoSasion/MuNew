import { TILE_CM } from './terrain/consts';
import { Color4, Sprite, type Scene, type Observer } from '../libs/babylon/exports';
import { EffectSheets } from './effectSheets';
import { lookDirector, type LookDirector } from '../lighting/director';

/**
 * Flare cards: the additive `flare01` sprite the original draws over a
 * flame (`BITMAP_LIGHT` / `BITMAP_FLARE`). Purely visual - a flare lights
 * nothing. The light a flame throws is the lighting layer's
 * (`src/lighting/mapObjectLights.ts`), whose `LightEmitter.sprite` block is
 * the `FlareSpec` a host hands to `createEffectLight`.
 *
 * A flare is the glow of a light, so it sits at the map's level: its colour
 * is `spec x luminosity x flareLevel` (ARCHITECTURE F12, §13 F14), repainted
 * when the director's state changes. The decode to linear is the sprite
 * shader's (libs/babylon/spriteLinear.ts), as it is for any material.
 *
 * One `SpriteManager` per scene, shared by every flare on the map.
 */

const FLARE = { file: 'Effect/flare01.OZJ', size: 64 };
const NAME = 'effectLights';
const sheets = new EffectSheets(512, disposeEffectLights);

export type FlareSpec = {
  readonly scale: number;
  readonly color: readonly [number, number, number];
  readonly pulse?: { speed: number; amount: number; base: number };
};

const repaints = new Set<(level: number) => void>();
let watched: LookDirector | null = null;
function repaintAll(): void {
  const level = flareLevel();
  for (const repaint of repaints) repaint(level);
}

/**
 * The level a flare is painted at. Outdoors and on Classic that is the map's
 * own; inside a room it is the room's share of it, the same share the rig and
 * the ground bake take (lighting_polish §13 F14). Without the share the flare
 * runs at roughly four times the light of everything around it and saturates
 * to a white ball with the candle bodies invisible inside it.
 */
function flareLevel(): number {
  const look = lookDirector()?.state();

  return look ? look.keyGain * look.key.roomShare : 1;
}

function watchLook(director: LookDirector | null): void {
  if (director === watched) return;
  watched?.onChange.removeCallback(repaintAll);
  watched = director;
  director?.onChange.add(repaintAll);
}

type Pulse = (dt: number, level: number) => void;
const pulses = new Set<Pulse>();
let tick: Observer<Scene> | null = null;

function stopTick(): void {
  tick?.remove();
  tick = null;
}

export function disposeEffectLights(): void {
  stopTick();
  watchLook(null);
  pulses.clear();
  repaints.clear();
  sheets.clear();
}

export type EffectLight = {
  dispose(): void;
};

export type MovableFlare = {
  moveTo(x: number, y: number, z: number): void;
  setLuminosity(lumi: number): void;
  dispose(): void;
};

async function createFlare(
  scene: Scene, name: string, scale: number, color: FlareSpec['color'], pulse?: FlareSpec['pulse']
): Promise<MovableFlare | null> {
  const pool = await sheets.load(scene, NAME, FLARE, 'add');
  if (!pool || sheets.peek(scene, NAME) !== pool) return null;

  const sprite = new Sprite(name, pool.manager);
  sprite.isPickable = false;
  sprite.width = sprite.height = (FLARE.size * scale) / TILE_CM;
  const [r, g, b] = color;
  sprite.color = new Color4(r, g, b, 1);
  let lumi = 1;
  const repaint = (level: number) => {
    sprite.color.set(r * lumi * level, g * lumi * level, b * lumi * level, 1);
  };
  repaint(flareLevel());
  repaints.add(repaint);
  watchLook(lookDirector());

  let animate: Pulse | undefined;
  if (pulse) {
    let elapsed = 0;
    animate = (dt, level) => {
      elapsed += dt;
      lumi = (Math.sin(elapsed * pulse.speed) + 1) * pulse.amount + pulse.base;
      repaint(level);
    };
    pulses.add(animate);
    tick ??= scene.onBeforeRenderObservable.add(() => {
      const dt = scene.getEngine().getDeltaTime();
      const level = flareLevel();
      for (const update of pulses) update(dt, level);
    });
  }

  return {
    moveTo: (x, y, z) => sprite.position.set(x, y, z),
    setLuminosity(value) {
      lumi = value;
      repaint(flareLevel());
    },
    dispose() {
      if (!repaints.delete(repaint)) return;
      if (!repaints.size) watchLook(null);
      if (animate && pulses.delete(animate) && !pulses.size) stopTick();
      sprite.dispose();
    },
  };
}

export function createMovableFlare(
  scene: Scene, scale: number, color: FlareSpec['color']
): Promise<MovableFlare | null> {
  return createFlare(scene, 'candleFlare', scale, color);
}

export async function createEffectLight(
  scene: Scene, spec: FlareSpec, position: { x: number; y: number; z: number }, objectScale: number
): Promise<EffectLight | null> {
  const flare = await createFlare(scene, 'effectLight', spec.scale * objectScale, spec.color, spec.pulse);
  flare?.moveTo(position.x, position.y, position.z);
  return flare;
}
