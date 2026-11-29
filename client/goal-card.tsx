import type { PluginTheme } from '@getpaseo/plugin';
import { useState } from 'react';
import { Text, TextInput, View } from 'react-native';
import type { GoalMutation } from '../shared/contracts';
import { Action, IconAction } from './controls';
import { isDirty, goalStatusLabel, type Draft, type GoalState } from './model';

/** Host-independent native card, also rendered unchanged by the web preview. */
export function GoalCard({ state, theme, onEdit, onAction, onRefresh, onRebase }: {
  state: GoalState; theme: PluginTheme;
  onEdit: (patch: Partial<Pick<Draft, 'objective'>>) => void;
  onAction: (action: GoalMutation['action']) => void;
  onRefresh: () => void; onRebase: (keepDraft: boolean) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [focused, setFocused] = useState(false);
  const [contentHeight, setContentHeight] = useState(96);
  const c = theme.colors;
  const { view, draft } = state;
  const goal = view?.goal;
  const locked = state.stale || state.busy || !view;
  const dirty = isDirty(state);
  const conflict = !!draft && !!view && draft.revision !== view.revision;
  const exhausted = !!goal && goal.tokenBudget !== null && goal.tokensUsed >= goal.tokenBudget;
  const showSave = !!goal && !!draft && dirty;
  const feedback = conflict ? null : state.stale && (view || state.error) ?
    `数据已过期，请刷新。${state.error ?? state.warning ?? ''}` : state.warning;
  const text = { color: c.foreground, fontSize: 15, lineHeight: 23 };
  const muted = { color: c.foregroundMuted, fontSize: 13, lineHeight: 20 };
  const input = { color: c.foreground, backgroundColor: c.surface0, borderColor: focused ? c.accent : c.surface0,
    borderWidth: 1, borderRadius: 8, padding: 8, minHeight: 96, maxHeight: 220, height: contentHeight, fontSize: 15, lineHeight: 23 };
  const statusColor = !goal ? c.foregroundMuted : goal.status === 'active' ? c.statusSuccess :
    goal.status === 'complete' ? c.foregroundMuted : c.statusWarning;
  return <View style={{ gap: 12, minWidth: 0 }}>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <Text accessibilityRole="header" style={{ color: c.foreground, fontSize: 16, fontWeight: '600' }}>目标</Text>
        <View style={{ backgroundColor: c.surface2, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 12 }}>
          <Text testID="goal-status" style={{ color: statusColor, fontSize: 12 }}>{goal ? goalStatusLabel(goal, state.stale ? undefined : view?.agent.status) : view ? '尚未设置目标' : '正在读取目标…'}</Text>
        </View>
      </View>
      {state.stale && (view || state.error) && <Action theme={theme} label="重试" quiet disabled={state.busy || state.loading} onPress={onRefresh} />}
    </View>
    {feedback && <Text accessibilityRole="alert" style={{ ...muted, color: c.statusWarning }}>{feedback}</Text>}
    {view && !goal && <Text testID="goal-command-hint" selectable style={muted}>{'在会话中输入 /goal <目标> 设置目标'}</Text>}
    {goal && draft && <View style={{ gap: 10 }}>
      <TextInput testID="goal-objective" accessibilityLabel="目标内容" multiline value={draft.objective} editable={!state.busy}
        onChangeText={objective => onEdit({ objective })} placeholder="这个会话需要完成什么？"
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)} scrollEnabled
        onContentSizeChange={event => setContentHeight(Math.max(96, Math.min(220, event.nativeEvent.contentSize.height)))}
        placeholderTextColor={c.foregroundMuted} style={{ ...input, textAlignVertical: 'top' }} />
      {draft.objective.trim().length > 32000 && <Text style={{ ...muted, color: c.statusDanger }}>目标内容不能超过 32,000 个字符。</Text>}
      {conflict && <View style={{ gap: 10 }}>
        <Text accessibilityRole="alert" style={{ ...muted, color: c.statusWarning }}>目标已在其他设备修改，草稿已保留。</Text>
        <Text testID="goal-conflict-objective" style={muted}>最新目标：{goal?.objective ?? '尚未设置目标'}</Text>
        <Action theme={theme} label="保留草稿并采用最新版本" disabled={locked} onPress={() => onRebase(true)} />
      </View>}
      {showSave && <View style={{ flexDirection: 'row', gap: 10, flexWrap: 'wrap' }}>
        <Action theme={theme} label={goal?.status === 'active' ? '保存修改' : '保存并开始'} primary
          disabled={locked || conflict || !draft.objective.trim() || draft.objective.trim().length > 32000 || (!!goal && !dirty)} onPress={() => onAction('save')} />
        <Action theme={theme} label="取消" quiet disabled={locked} onPress={() => onRebase(false)} />
      </View>}
      {showSave && goal?.status !== 'active' && <Text style={muted}>保存并开始会在原会话中激活目标。</Text>}
    </View>}
    {goal && <View style={{ gap: 10 }}>
      <Text testID="goal-usage" style={{ ...muted, fontSize: 12 }}>已用 {goal.tokensUsed.toLocaleString()} Token · Token 预算 {goal.tokenBudget?.toLocaleString() ?? '不限'} · {Math.floor(goal.timeUsedSeconds / 60)}分{Math.floor(goal.timeUsedSeconds % 60)}秒</Text>
      {exhausted && <Text accessibilityRole="alert" style={{ ...text, color: c.statusWarning }}>Token 预算已耗尽。本页仅展示预算，保存或重新开始仍会受预算限制。</Text>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
        <IconAction theme={theme} icon={goal.status === 'active' ? 'Pause' : 'Play'}
          label={goal.status === 'active' ? '暂停目标' : goal.status === 'complete' ? '重新开始' : '开始/继续'}
          disabled={locked || (goal.status !== 'active' && (dirty || exhausted))}
          onPress={() => onAction(goal.status === 'active' ? 'pause' : 'resume')} />
        <IconAction theme={theme} icon="Trash2" label="删除目标" disabled={locked} onPress={() => setConfirming(true)} />
      </View>
      {confirming && <View accessibilityRole="alert" style={{ padding: 16, gap: 12, borderWidth: 1, borderColor: c.statusDanger, borderRadius: 9 }}>
        <Text style={{ ...text, fontWeight: '600' }}>删除此目标？</Text>
        <Text style={text}>目标将被移除，当前执行会继续完成这一轮。聊天记录会保留。</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
          <Action theme={theme} label="保留目标" onPress={() => setConfirming(false)} />
          <Action theme={theme} danger label="确认删除" disabled={locked} onPress={() => { setConfirming(false); onAction('delete'); }} />
        </View>
      </View>}
    </View>}
    {(state.loading || state.busy) && <Text accessibilityLiveRegion="polite" style={muted}>{state.busy ? '正在应用…' : '正在刷新…'}</Text>}
  </View>;
}
