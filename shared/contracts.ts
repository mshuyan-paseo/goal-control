import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';

export const goalSchema = z.object({
  threadId: z.string(), objective: z.string(),
  status: z.enum(['active', 'paused', 'blocked', 'usageLimited', 'budgetLimited', 'complete']),
  tokenBudget: z.number().nullable(), tokensUsed: z.number(), timeUsedSeconds: z.number(),
  createdAt: z.number(), updatedAt: z.number(),
});
export type Goal = z.infer<typeof goalSchema>;
export const agentSchema = z.object({ id: z.string(), title: z.string(), status: z.string(), workspaceId: z.string().nullable() });
export const goalViewSchema = z.object({ agent: agentSchema, goal: goalSchema.nullable(), revision: z.string(), fetchedAt: z.number() });
export type GoalView = z.infer<typeof goalViewSchema>;
const id = z.string().uuid();
export const getGoal = defineRpc({ name: 'goals.get', input: z.object({ agentId: id }), output: goalViewSchema });
export const listGoals = defineRpc({ name: 'goals.list', input: z.object({}), output: z.object({ entries: z.array(agentSchema.extend({ goal: goalSchema.nullable(), error: z.string().nullable() })) }) });
export const mutateGoalInput = z.object({
  agentId: id, expectedRevision: z.string(),
  action: z.enum(['save', 'pause', 'resume', 'delete']),
  objective: z.string().trim().min(1).max(32000).optional(),
  tokenBudget: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).nullable().optional(),
});
export type GoalMutation = z.infer<typeof mutateGoalInput>;
export const mutateGoal = defineRpc({ name: 'goals.mutate', input: mutateGoalInput,
  output: z.object({ view: goalViewSchema, message: z.string(), warning: z.string().nullable(), verified: z.boolean().default(true) }) });
