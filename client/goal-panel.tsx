import { useMemo } from 'react';
import { View } from 'react-native';
import type { PluginTheme } from '@getpaseo/plugin';
import { GoalDetail, GoalsScreen } from './goal-screen';
import { createGoalStore, type GoalTransport } from './model';

/** Body only: Paseo owns anchoring, scrolling and the compact native bottom sheet. */
export function GoalPanel({ transport, theme, compact, agentId }: {
  transport: GoalTransport; theme: PluginTheme; compact: boolean; agentId?: string;
}) {
  const store = useMemo(() => createGoalStore(transport), [transport]);
  return <View style={{ width: compact ? '100%' : 420, maxWidth: '100%', minWidth: 0,
    backgroundColor: theme.colors.surface0 }}>
    {agentId ? <GoalDetail store={store} agentId={agentId} theme={theme} /> :
      <GoalsScreen transport={transport} theme={theme} compact={compact} embedded />}
  </View>;
}
