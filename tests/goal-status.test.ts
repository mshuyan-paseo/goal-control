import { expect, test } from 'vitest';
import { pillLabel } from '../client/model';
import type { Goal } from '../shared/contracts';

const goal: Goal = { threadId: 'original', objective: 'Continue the original task', status: 'active',
  tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0, createdAt: 1, updatedAt: 1 };

test.each(['idle', 'closed', 'future-status', undefined])('an enabled goal is not reported as executing when the session is %s', status => {
  expect(pillLabel(goal, false, status)).toBe('目标 · 已启用');
});
test('only confirmed running sessions display an executing goal', () => {
  expect(pillLabel(goal, false, 'running')).toBe('目标 · 执行中');
  expect(pillLabel(goal, false, 'initializing')).toBe('目标 · 启动中');
});
test.each(['paused','blocked','complete','budgetLimited','usageLimited'] as const)('session activity cannot replace the goal outcome %s', status => {
  expect(pillLabel({ ...goal, status }, false, 'running')).not.toContain('执行中');
});
test('stale data never asserts current execution and deleted goals stay absent', () => {
  expect(pillLabel(goal, true, 'running')).toBe('目标 · 已启用（过期）');
  expect(pillLabel(null, false, 'running')).toBe('');
});
