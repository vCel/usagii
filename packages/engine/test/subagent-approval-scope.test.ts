/**
 * PR #49 review (outside diff): a read-only subagent honours an explicit profile `ask` on a
 * recognised non-mutating call (prompting through the parent), while mutations stay hard-refused.
 */
import { describe, expect, test } from 'bun:test';
import { ApprovalPolicyEngine, type ApprovalRequestInput } from '../src/acp/approvals';
import { SubagentApprovalScope } from '../src/turns/durable-chat';

const SCOPE = { runId: 'run-1', threadId: 'thread-1', turnId: 'turn-1' } as const;

function req(
  toolKind: string,
  toolName: string | null,
  title = `${toolKind} call`,
): ApprovalRequestInput {
  return {
    threadId: SCOPE.threadId,
    turnId: 'child-turn',
    sessionId: 'child-session',
    toolCallId: `call-${toolKind}`,
    toolKey: toolKind,
    title,
    toolKind,
    ...(toolName
      ? { permissionCall: { toolName, argument: 'src/a.ts', worktreeRoot: '/repo' } }
      : {}),
  };
}

describe('SubagentApprovalScope (read-only)', () => {
  test('an explicit ask on a non-mutating read prompts through the parent, even under Full Auto', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    const gated: string[] = [];
    const scope = new SubagentApprovalScope(
      parent,
      SCOPE,
      async (request) => {
        gated.push(request.toolKind);
        return { allowed: true, requireApproval: true };
      },
      { readOnly: true },
    );
    expect(scope.isReadOnly).toBe(true);
    const pending = scope.requestApproval(req('read', 'Read'));
    await Promise.resolve();
    await Promise.resolve();
    const open = scope.listPending(SCOPE.threadId);
    expect(open).toHaveLength(1);
    expect(open[0]?.turnId).toBe(SCOPE.turnId);
    expect(open[0]?.sessionId).toBe(`subagent:${SCOPE.runId}`);
    const requestId = open[0]?.requestId ?? '';
    expect(scope.resolveRequest(requestId, 'allow_once', SCOPE.threadId).ok).toBe(true);
    expect((await pending).decision).toBe('allow_once');
    expect(gated).toEqual(['read']);
  });

  test('mutations and unclassified requests are refused without reaching the gate or the parent', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    let gateCalls = 0;
    const scope = new SubagentApprovalScope(
      parent,
      SCOPE,
      async () => {
        gateCalls += 1;
        return { allowed: true, requireApproval: true };
      },
      { readOnly: true },
    );
    for (const input of [req('edit', 'Edit'), req('execute', 'Bash'), req('other', null)]) {
      const res = await scope.requestApproval(input);
      expect(res.decision).toBe('reject_once');
      expect(res.reason).toBe('policy_deny');
    }
    expect(gateCalls).toBe(0);
    expect(parent.listPending()).toHaveLength(0);
  });

  test('a non-mutating call without an ask policy keeps the read-only refusal', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    const scope = new SubagentApprovalScope(parent, SCOPE, async () => ({ allowed: true }), {
      readOnly: true,
    });
    const res = await scope.requestApproval(req('read', 'Read'));
    expect(res).toEqual({ decision: 'reject_once', optionId: null, reason: 'policy_deny' });
    expect(parent.listPending()).toHaveLength(0);
  });

  test('a gate refusal of a read is reported with its reason', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    const scope = new SubagentApprovalScope(
      parent,
      SCOPE,
      async () => ({ allowed: false, reason: 'read_file is denied by profile p' }),
      { readOnly: true },
    );
    const res = await scope.requestApproval(req('read', 'Read'));
    expect(res.decision).toBe('reject_once');
    expect(res.reason).toBe('read_file is denied by profile p');
  });

  test('a forced ask on a read reaches a read-only parent with no matching rule as a card', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'deny' });
    for (const options of [{ readOnly: true }, {}]) {
      const scope = new SubagentApprovalScope(
        parent,
        SCOPE,
        async () => ({ allowed: true, requireApproval: true }),
        options,
      );
      const pending = scope.requestApproval(req('read', 'Read'));
      await Promise.resolve();
      await Promise.resolve();
      const open = scope.listPending(SCOPE.threadId);
      expect(open).toHaveLength(1);
      expect(scope.resolveRequest(open[0]?.requestId ?? '', 'allow_once', SCOPE.threadId).ok).toBe(
        true,
      );
      expect((await pending).decision).toBe('allow_once');
    }
  });

  test('a forced ask in a read-only parent keeps deny rules and the mutation ceiling', async () => {
    const parent = new ApprovalPolicyEngine({
      defaultMode: 'deny',
      rules: [{ id: 'r', scope: 'project', decision: 'deny', matcher: 'Grep' }],
    });
    const scope = new SubagentApprovalScope(parent, SCOPE, async () => ({
      allowed: true,
      requireApproval: true,
    }));
    expect((await scope.requestApproval(req('edit', 'Edit'))).reason).toBe('policy_deny');
    expect((await scope.requestApproval(req('search', 'Grep'))).reason).toBe('rule_deny');
    expect(parent.listPending()).toHaveLength(0);
  });

  test('read-only scopes keep their own empty rule set (reads stay ungated by parent rules)', () => {
    const parent = new ApprovalPolicyEngine({
      rules: [{ id: 'r', scope: 'project', decision: 'deny', matcher: 'Read' }],
    });
    const call = { toolName: 'Read', argument: 'a.ts', worktreeRoot: '/repo' } as const;
    const readOnly = new SubagentApprovalScope(parent, SCOPE, undefined, { readOnly: true });
    const write = new SubagentApprovalScope(parent, SCOPE);
    expect(readOnly.evaluateRules(call).decision).toBeNull();
    expect(write.evaluateRules(call).decision).toBe('deny');
  });
});
