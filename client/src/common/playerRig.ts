import { rigClips } from './rigClips';
import {
  Animation, AnimationGroup, Quaternion, SceneLoader, Vector3,
  type AssetContainer, type Node, type Scene,
} from '../libs/babylon/exports';

type Clip = [name: string, time: number, count: number, values: number[]];
type Header = { scene: unknown; size: number; targets: [string, boolean][]; clips: Clip[] };
type Rig = { data: Float32Array; header: Header; tracks: Animation[][] };
const rigs = new WeakMap<AssetContainer, Rig>();

// Optional sidecar built by rig.py for the pinned player only. All other
// models and installations without this cache use Babylon's GLB loader.
export async function loadRig(path: string, scene: Scene) {
  if (typeof DecompressionStream === 'undefined') return;
  try {
    const res = await fetch(path.replace(/player\.glb$/, 'player-v1.rig'));
    if (!res.ok || !res.body || res.headers.get('content-type')?.includes('html')) return;
    const bytes = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    const size = new DataView(bytes).getUint32(0, true);
    const header: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(bytes, 4, size)));
    const data = new Float32Array(bytes, 4 + size);
    const { targets, clips } = header;
    if (data.byteLength !== header.size || targets.length !== 100 || clips.length !== 284 ||
        clips.some(([, t, n, v]) => n < 1 || t < 0 || t+n > data.length ||
          v.length !== targets.length || v.some((p,i) => p < 0 || p+n*(targets[i][1]?4:3) > data.length))) return;
    const file = new File([JSON.stringify(header.scene)], 'player.gltf', { type: 'model/gltf+json' });
    const template = await SceneLoader.LoadAssetContainerAsync('', file, scene, null, '.gltf');
    const names = new Set(template.transformNodes.map(n => n.name));
    if (targets.some(([name]) => !names.has(name))) {
      template.dispose();
      return;
    }
    rigs.set(template, { data, header, tracks: clips.map(() => []) });
    return template;
  } catch {
    return;
  }
}

function track(rig: Rig, action: number, i: number) {
  const cached = rig.tracks[action];
  if (cached[i]) return cached[i];
  const [name, time, count, offsets] = rig.header.clips[action];
  const rotate = rig.header.targets[i][1];
  const animation = new Animation(name + '_channel' + i + '_0',
    rotate ? 'rotationQuaternion' : 'position', 60,
    rotate ? Animation.ANIMATIONTYPE_QUATERNION : Animation.ANIMATIONTYPE_VECTOR3);
  const keys = [];
  for (let j = 0; j < count; j++) {
    const value = rotate ? Quaternion.FromArray(rig.data, offsets[i] + 4*j)
      : Vector3.FromArray(rig.data, offsets[i] + 3*j);
    keys.push({frame: rig.data[time+j] * 60, value});
  }
  animation.setKeys(keys);
  return cached[i] = animation;
}

// ModelObject reads the first track for timing even before playing an
// action. Other channels share immutable key data, never playback state.
class RigAction extends AnimationGroup {
  private expanded = false;

  constructor(scene: Scene, private rig: Rig, private action: number, private nodes: Node[]) {
    super(rig.header.clips[action][0], scene);
    this.addTargetedAnimation(track(rig, action, 0), nodes[0]);
  }

  override start(...args: Parameters<AnimationGroup['start']>) {
    if (!this.expanded) {
      for (let i = 1; i < this.nodes.length; i++) {
        this.addTargetedAnimation(track(this.rig, this.action, i), this.nodes[i]);
      }
      this.expanded = true;
    }
    return super.start(...args);
  }
}

export function attachRig(template: AssetContainer, root: Node, scene: Scene) {
  const rig = rigs.get(template);
  if (!rig) return;
  const byName = new Map(root.getDescendants().map(n => [n.name, n]));
  const nodes = rig.header.targets.map(([name]) => byName.get(name)!);
  return rigClips(rig.header.clips.length, i => new RigAction(scene, rig, i, nodes));
}
