import type { AgentPermissionRequest, AgentPermissionResponse } from '@getpaseo/protocol/agent-types';
import type { Goal, GoalView } from '../shared/contracts';

type PendingQuestion = { valid: boolean; claimed: boolean; goal: Promise<Goal | null> };

/** Questions are bound to the Goal observed when asked, never to a replacement Goal. */
export class AnsweredGoals {
  private pending = new Map<string, Map<string, PendingQuestion>>();
  private closed = false;
  constructor(private resume: (agentId: string, goal: Goal, allowed: () => boolean) => Promise<GoalView | null>) {}

  asked(agentId: string, request: AgentPermissionRequest, read: () => Promise<Goal | null>): void {
    if (this.closed || request.kind !== 'question' || !['request_user_input_async', 'request_user_input'].includes(request.name)) return;
    let questions = this.pending.get(agentId);
    if (!questions) { questions = new Map(); this.pending.set(agentId, questions); }
    if (questions.has(request.id)) return;
    const question: PendingQuestion = { valid: true, claimed: false, goal: Promise.resolve(null) };
    questions.set(request.id, question);
    // Defer reading so a directory refresh cannot recursively register this same request.
    question.goal = Promise.resolve().then(read).then(goal => goal?.status === 'active' ? { ...goal } : null).catch(() => null);
  }

  async answered(agentId: string, requestId: string, response: AgentPermissionResponse): Promise<void> {
    const questions = this.pending.get(agentId);
    const question = questions?.get(requestId);
    if (!question || question.claimed || this.closed) return;
    question.claimed = true;
    try {
      if (response.behavior !== 'allow') return;
      const answers: unknown = response.updatedInput?.answers;
      if (!answers || typeof answers !== 'object' || Array.isArray(answers) ||
        !Object.values(answers).length || !Object.values(answers).every(value => typeof value === 'string' && value.trim())) return;
      const goal = await question.goal;
      if (goal && question.valid && !this.closed) await this.resume(agentId, goal, () => question.valid && !this.closed);
    } finally {
      if (questions?.get(requestId) === question) questions.delete(requestId);
      if (questions?.size === 0) this.pending.delete(agentId);
    }
  }

  invalidate(agentId: string): void {
    for (const question of this.pending.get(agentId)?.values() ?? []) question.valid = false;
    // Keep tombstones until resolution: polling must not re-arm a question after manual pause.
  }
  close(): void {
    this.closed = true;
    for (const agentId of this.pending.keys()) this.invalidate(agentId);
    this.pending.clear();
  }
}
