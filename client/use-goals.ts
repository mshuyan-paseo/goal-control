import { useEffect, useState, useSyncExternalStore } from 'react';
import { AppState } from 'react-native';
import type { GoalStore, GoalDirectory, GoalTransport } from './model';

/** Poll only mounted surfaces in an active app; all listeners/timers have local owners. */
export function useActiveRefresh(refresh: () => void) {
  useEffect(() => {
    let active = AppState.currentState === 'active' || AppState.currentState == null;
    const run = () => { if (active) refresh(); };
    run();
    const timer = setInterval(run, 8000);
    const subscription = AppState.addEventListener('change', value => {
      active = value === 'active';
      if (active) refresh();
    });
    return () => { clearInterval(timer); subscription.remove(); };
  }, [refresh]);
}
export function useGoal(store: GoalStore, id: string) {
  return useSyncExternalStore(store.subscribe, () => store.snapshot(id), () => store.snapshot(id));
}
export function useDirectory(transport: GoalTransport) {
  const [state, setState] = useState<{ entries: GoalDirectory['entries']; loading: boolean; error: string | null }>({ entries: [], loading: true, error: null });
  useEffect(() => {
    let live = true;
    let pending = false;
    async function refresh() {
      if (pending || (AppState.currentState != null && AppState.currentState !== 'active')) return;
      pending = true;
      try {
        const result = await transport.list();
        if (live) setState({ entries: result.entries, loading: false, error: null });
      } catch {
        if (live) setState(old => ({ ...old, loading: false, error: '会话列表已过期，正在重新连接…' }));
      } finally { pending = false; }
    }
    void refresh();
    const timer = setInterval(() => void refresh(), 8000);
    const subscription = AppState.addEventListener('change', value => { if (value === 'active') void refresh(); });
    return () => { live = false; clearInterval(timer); subscription.remove(); };
  }, [transport]);
  return state;
}
