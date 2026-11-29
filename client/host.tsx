import { useMemo } from 'react';
import { usePaseo, useRpc, type PluginScreenProps, type PluginButtonContentProps, type PluginPopoverProps } from '@getpaseo/plugin/client';
import { useToast } from '@getpaseo/plugin/client/react-native';
import { Text } from 'react-native';
import { getGoal, listGoals, mutateGoal } from '../shared/contracts';
import { GoalsScreen } from './goal-screen';
import type { GoalTransport } from './model';
import { GoalPanel } from './goal-panel';
import { DeleteGoal } from './delete-goal';
import { notifyGoalChange } from './goal-changes';

export function useGoalTransport(): GoalTransport {
  const get = useRpc(getGoal);
  const list = useRpc(listGoals);
  const mutate = useRpc(mutateGoal);
  const paseo = usePaseo();
  const toast = useToast();
  return useMemo(() => ({ get: (agentId: string) => get({ agentId }), list: () => list({}),
    mutate: async function update(input) {
      const result = await mutate(input);
      if (result.verified !== false) notifyGoalChange(paseo, result.view);
      if (result.warning) toast.show(result.warning, { variant: 'warning' });
      return result;
    } }), [get, list, mutate, paseo, toast]);
}
export function HostGoalsScreen({ theme, layout, params }: PluginScreenProps) {
  return <GoalsScreen transport={useGoalTransport()} theme={theme} compact={layout.compact} initialAgentId={params.agentId} />;
}
export function HostAgentGoalPopover(props: PluginButtonContentProps) {
  const transport = useGoalTransport();
  if (props.context !== 'agent') return <Text style={{ color: props.theme.colors.statusDanger }}>请选择一个会话后查看目标。</Text>;
  return <GoalPanel transport={transport} theme={props.theme} compact={props.layout.compact} agentId={props.agentId} />;
}
export function HostDirectoryGoalPopover({ theme, layout }: PluginPopoverProps) {
  return <GoalPanel transport={useGoalTransport()} theme={theme} compact={layout.compact} />;
}
export function HostDeleteGoalPopover(props: PluginButtonContentProps) {
  const transport = useGoalTransport();
  if (props.context !== 'agent') return null;
  return <DeleteGoal transport={transport} theme={props.theme} agentId={props.agentId} close={props.close} />;
}
