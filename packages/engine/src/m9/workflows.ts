import type { WorkflowRecord, WorkflowStepSpec } from '@usagii/shared';

export function validateWorkflowDag(steps: readonly WorkflowStepSpec[]): {
  ok: boolean;
  order: string[];
  blocker: string | null;
} {
  const byId = new Map<string, WorkflowStepSpec>();
  for (const step of steps) {
    if (byId.has(step.stepId)) {
      return { ok: false, order: [], blocker: 'duplicate_step_id' };
    }
    byId.set(step.stepId, step);
  }
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    inDegree.set(step.stepId, step.dependsOn.length);
    for (const dep of step.dependsOn) {
      if (!byId.has(dep) || dep === step.stepId) {
        return { ok: false, order: [], blocker: 'invalid_step_dependency' };
      }
      const list = dependents.get(dep) ?? [];
      list.push(step.stepId);
      dependents.set(dep, list);
    }
  }
  const queue: string[] = [];
  for (const [stepId, deg] of inDegree) {
    if (deg === 0) queue.push(stepId);
  }
  const order: string[] = [];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur) continue;
    order.push(cur);
    for (const nextId of dependents.get(cur) ?? []) {
      const nextDeg = (inDegree.get(nextId) ?? 0) - 1;
      inDegree.set(nextId, nextDeg);
      if (nextDeg === 0) queue.push(nextId);
    }
  }
  if (order.length !== steps.length) {
    return { ok: false, order: [], blocker: 'workflow_cycle_detected' };
  }
  return { ok: true, order, blocker: null };
}

export function missingWorkflowGrant(
  workflow: WorkflowRecord,
  grantedScopes: readonly string[],
): string | null {
  for (const step of workflow.steps) {
    if (
      step.requiredGrant &&
      !grantedScopes.includes(step.requiredGrant) &&
      !grantedScopes.includes('*')
    ) {
      return step.requiredGrant;
    }
  }
  return null;
}
