import type { PluginTheme } from '@getpaseo/plugin';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { GoalCard } from './goal-card';
import { createGoalStore, agentStatusLabel, goalStatusLabel, type GoalStore, type GoalTransport } from './model';
import { useActiveRefresh, useDirectory, useGoal } from './use-goals';

export function GoalDetail({ store, agentId, theme }: { store: GoalStore; agentId: string; theme: PluginTheme }) {
  const state = useGoal(store, agentId);
  const refresh = useCallback(() => { void store.refresh(agentId); }, [store, agentId]);
  useActiveRefresh(refresh);
  return <GoalCard key={agentId} state={state} theme={theme} onRefresh={refresh}
    onEdit={patch => store.edit(agentId, patch)} onAction={action => { void store.act(agentId, action); }}
    onRebase={keepDraft => store.rebase(agentId, keepDraft)} />;
}

export function GoalsScreen({ transport, theme, compact, initialAgentId, embedded = false }: {
  transport: GoalTransport; theme: PluginTheme; compact: boolean; initialAgentId?: string; embedded?: boolean;
}) {
  const directory = useDirectory(transport);
  const store = useMemo(() => createGoalStore(transport), [transport]);
  const [selected, select] = useState<string | undefined>(initialAgentId);
  useEffect(() => { if (initialAgentId) select(initialAgentId); }, [initialAgentId]);
  const agentId = selected ?? directory.entries[0]?.id;
  const c = theme.colors;
  const active = directory.entries.find(entry => entry.id === agentId);
  const stacked = compact || embedded;
  const content = <>
    <View style={{ gap: 6 }}>
      <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 16, fontWeight: '600' }}>目标</Text>
    </View>
    <View style={{ flexDirection: stacked ? 'column' : 'row', gap: stacked ? 22 : 32, alignItems: 'stretch', minWidth: 0 }}>
      <View style={{ width: stacked ? '100%' : 250, gap: 10, flexShrink: 0 }}>
        <Text style={{ color: c.foregroundMuted, fontSize: 12, fontWeight: '600', letterSpacing: 1 }}>会话列表</Text>
        {directory.error && <Text accessibilityRole="alert" style={{ color: c.statusWarning, fontSize: 13 }}>{directory.error}</Text>}
        {directory.loading && <Text style={{ color: c.foregroundMuted }}>正在读取会话…</Text>}
        {!directory.loading && !directory.entries.length && !directory.error && <Text style={{ color: c.foregroundMuted, lineHeight: 22 }}>暂无可用 Codex 会话。打开一个 Codex 会话后即可添加目标。</Text>}
        <ScrollView horizontal={stacked} style={stacked ? { maxHeight: 116 } : undefined}
          contentContainerStyle={{ flexDirection: stacked ? 'row' : 'column', gap: 8 }}>
          {directory.entries.map(entry => <Pressable key={entry.id} accessibilityRole="button"
            accessibilityLabel={`选择会话 ${entry.title}`} accessibilityState={{ selected: entry.id === agentId }}
            onPress={() => select(entry.id)} style={{ minHeight: 72, width: stacked ? 215 : 250,
              padding: 14, gap: 6, borderWidth: 1, borderColor: entry.id === agentId ? c.accent : c.border,
              borderRadius: 10, backgroundColor: entry.id === agentId ? c.surface2 : c.surface1 }}>
            <Text numberOfLines={1} style={{ color: c.foreground, fontSize: 14, fontWeight: '600' }}>{entry.title}</Text>
            <Text numberOfLines={1} style={{ color: entry.error ? c.statusWarning : c.foregroundMuted, fontSize: 12 }}>
              {entry.error ? '目标暂不可用' : entry.goal ? goalStatusLabel(entry.goal, entry.status) : '暂无目标'} · {agentStatusLabel(entry.status)}
            </Text>
          </Pressable>)}
        </ScrollView>
      </View>
      <View style={{ flex: embedded ? undefined : 1, minWidth: 0, maxWidth: 820, gap: 14 }}>
        {agentId ? <>
          <Text accessibilityRole="header" style={{ color: c.foreground, fontWeight: '600', fontSize: 18 }}>{active?.title ?? '所选会话'}</Text>
          <GoalDetail store={store} agentId={agentId} theme={theme} />
        </> : <Text style={{ color: c.foregroundMuted, lineHeight: 24 }}>选择一个会话，查看目标并进行操作。</Text>}
      </View>
    </View>
  </>;
  // The host owns popover / native sheet scrolling and keyboard accommodation.
  if (embedded) return <View style={{ gap: 24, minWidth: 0, width: '100%' }}>{content}</View>;
  return <ScrollView style={{ flex: 1, backgroundColor: c.surface0 }} keyboardShouldPersistTaps="handled"
    contentContainerStyle={{ padding: compact ? 16 : 28, gap: 24 }}>{content}</ScrollView>;
}
