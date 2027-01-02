import type { AnimationGroup } from '../libs/babylon/exports';

// Only the optional player-v1.rig uses deferred groups. Keep numeric access
// (including slot 0 at load time) and array semantics for clip consumers.
// Housekeeping must visit only groups that belong to the scene already.
type OnClip = (group: AnimationGroup, index: number) => void;
type Bank = { live: AnimationGroup[]; ids: number[]; bind?: OnClip };
const banks = new WeakMap<AnimationGroup[], Bank>();

export function rigClips(length: number, create: (index: number) => AnimationGroup) {
  const bank: Bank = { live: [], ids: [] };
  // Occupied slots let ordinary map, forEach and `index in clips` see
  // the complete action table. They request each clip they actually read.
  const table: AnimationGroup[] = new Array(length).fill(undefined);
  const clips = new Proxy(table, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (value !== undefined || typeof key !== 'string') return value;
      const index = Number(key);
      if (!Number.isInteger(index) || index < 0 || index >= length || String(index) !== key) return;
      const group = target[index] = create(index);
      bank.live.push(group);
      bank.ids.push(index);
      bank.bind?.(group, index);
      return group;
    },
  });
  banks.set(clips, bank);
  return clips;
}

export function bindClips(groups: AnimationGroup[], bind: OnClip) {
  const bank = banks.get(groups);
  if (!bank) return groups.forEach(bind);
  bank.bind = bind;
  // Clip zero has typically been requested before ModelObject.load.
  const n = bank.live.length;
  for (let i = 0; i < n; i++) bind(bank.live[i], bank.ids[i]);
}

export function loadedClips(groups: AnimationGroup[]) {
  return banks.get(groups)?.live ?? groups;
}
