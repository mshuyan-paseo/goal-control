import type { GoalView } from '../shared/contracts';

// Scoped to the host's borrowed Paseo API; never mix goals from different connections.
const listeners = new WeakMap<object, Set<(view: GoalView) => void>>();
export function subscribeGoalChanges(host: object, listener: (view: GoalView) => void) {
  let group = listeners.get(host);
  if (!group) { group = new Set(); listeners.set(host, group); }
  group.add(listener);
  return () => { group.delete(listener); };
}
export function notifyGoalChange(host: object, view: GoalView) {
  listeners.get(host)?.forEach(listener => listener(view));
}
