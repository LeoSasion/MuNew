import type { Quaternion } from '../../libs/babylon/exports';

const turns = new WeakMap<object, { clip: Quaternion; result: Quaternion }>();

/**
 * A paused clip does not rewrite its bones. If our previous override is
 * still there, use the saved animation rotation, never the override itself.
 * Track the node, not the entity, as changing outfits can replace the rig.
 */
export function applyHeadOffset(node: object, rotation: Quaternion, offset: Quaternion | null): void {
  let turn = turns.get(node);
  if (!offset) {
    if (turn) {
      if (rotation.equals(turn.result)) rotation.copyFrom(turn.clip);
      turns.delete(node);
    }
    return;
  }

  if (!turn) {
    turn = { clip: rotation.clone(), result: rotation.clone() };
    turns.set(node, turn);
  } else if (!rotation.equals(turn.result)) {
    turn.clip.copyFrom(rotation);
  }
  turn.clip.multiplyToRef(offset, rotation);
  turn.result.copyFrom(rotation);
}
