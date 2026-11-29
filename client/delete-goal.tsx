import { useCallback, useMemo } from 'react';
import { Text, View } from 'react-native';
import type { PluginTheme } from '@getpaseo/plugin';
import { Action } from './controls';
import { createGoalStore, type GoalTransport } from './model';
import { useActiveRefresh, useGoal } from './use-goals';

export function DeleteGoal({ transport, theme, agentId, close }: { transport: GoalTransport; theme: PluginTheme; agentId: string; close(): void }) {
  const store = useMemo(() => createGoalStore(transport), [transport]);
  const state = useGoal(store, agentId);
  const refresh = useCallback(() => { void store.refresh(agentId); }, [store, agentId]);
  useActiveRefresh(refresh);
  async function confirm() {
    await store.act(agentId, 'delete');
    const current = store.snapshot(agentId);
    if (!current.stale && current.view && !current.view.goal && !current.warning) close();
  }
  return <View style={{ width: 320, maxWidth: '100%', gap: 12 }}>
    <Text style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: '600' }}>删除此目标？</Text>
    <Text style={{ color: theme.colors.foregroundMuted, lineHeight: 21 }}>目标将被移除，当前执行会继续完成这一轮。聊天记录会保留。</Text>
    {(state.error || state.warning || state.message?.startsWith('修改尚未确认')) && <Text accessibilityRole="alert" style={{ color: theme.colors.statusWarning }}>{state.error ?? state.warning ?? state.message}</Text>}
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      <Action theme={theme} label="保留目标" quiet onPress={close} />
      <Action theme={theme} label="确认删除" danger disabled={!state.view?.goal || state.stale || state.busy} onPress={() => { void confirm(); }} />
      {state.stale && state.error && <Action theme={theme} label="重试" onPress={refresh} />}
    </View>
  </View>;
}
