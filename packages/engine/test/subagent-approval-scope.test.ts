/**
 * Read-only subagent approvals: every mutation is hard-refused; a non-mutating call follows the
 * role's explicit tool policy (`allow` / `ask` / `deny`) or, when `inherit` / unlisted, the parent
 * thread's rules, mode and grants exactly as a write subagent's call would.
 */
import { describe, expect, test } from 'bun:test';
import type { SubagentToolPolicy, ToolPermissionRule } from '@usagii/shared';
import {
  type ApprovalMode,
  ApprovalPolicyEngine,
  type ApprovalRequestInput,
} from '../src/acp/approvals';
import { SubagentApprovalScope, subagentPolicyNamesForCall } from '../src/turns/durable-chat';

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

const READ_CALL = { toolName: 'Read', argument: 'src/a.ts', worktreeRoot: '/repo' } as const;

function rule(decision: ToolPermissionRule['decision'], matcher: string): ToolPermissionRule {
  return { id: `r-${decision}-${matcher}`, scope: 'project', decision, matcher };
}

/** Gate mirroring `AgentHookRunner.beforeToolCall` for one fixed profile policy. */
function gateFor(policy: SubagentToolPolicy, calls?: string[]) {
  return async (request: { readonly toolKind: string }) => {
    calls?.push(request.toolKind);
    if (policy === 'deny') return { allowed: false, reason: 'read is denied by profile p', policy };
    if (policy === 'ask') return { allowed: true, requireApproval: true, policy };
    return { allowed: true, policy };
  };
}

function readOnlyScope(parent: ApprovalPolicyEngine, policy: SubagentToolPolicy, calls?: string[]) {
  return new SubagentApprovalScope(parent, SCOPE, gateFor(policy, calls), {
    readOnly: true,
    toolPolicy: () => policy,
  });
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

describe('SubagentApprovalScope (read-only): inherited reads follow the parent', () => {
  test('a parent deny rule refuses an inherited read on both gated paths', async () => {
    for (const policy of ['inherit', undefined] as const) {
      const parent = new ApprovalPolicyEngine({
        defaultMode: 'allow',
        rules: [rule('deny', 'Read')],
      });
      const scope = new SubagentApprovalScope(
        parent,
        SCOPE,
        async () => (policy ? { allowed: true, policy } : { allowed: true }),
        { readOnly: true, ...(policy ? { toolPolicy: () => policy } : {}) },
      );
      const res = await scope.requestApproval(req('read', 'Read'));
      expect(res).toEqual({ decision: 'reject_once', optionId: null, reason: 'rule_deny' });
      // The ACP `fs/read_text_file` gate only consults evaluateRules.
      expect(scope.evaluateRules(READ_CALL).decision).toBe('deny');
      expect(
        scope.evaluateRules({ toolName: 'fs/read_text_file', argument: 'src/a.ts' }).decision,
      ).toBe('deny');
    }
  });

  test('a parent ask rule surfaces an inherited read as a rule-gated ask', () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'allow', rules: [rule('ask', 'Read')] });
    expect(readOnlyScope(parent, 'inherit').evaluateRules(READ_CALL).decision).toBe('ask');
  });

  test('a parent in ask mode raises a card for an inherited read', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const scope = readOnlyScope(parent, 'inherit');
    const pending = scope.requestApproval(req('read', 'Read'));
    await settle();
    const open = scope.listPending(SCOPE.threadId);
    expect(open).toHaveLength(1);
    expect(open[0]?.sessionId).toBe(`subagent:${SCOPE.runId}`);
    expect(open[0]?.turnId).toBe(SCOPE.turnId);
    expect(scope.resolveRequest(open[0]?.requestId ?? '', 'reject_once', SCOPE.threadId).ok).toBe(
      true,
    );
    expect((await pending).decision).toBe('reject_once');
  });

  test('a Full Auto parent, or a parent thread grant, allows an inherited read', async () => {
    const full = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    expect(await readOnlyScope(full, 'inherit').requestApproval(req('read', 'Read'))).toEqual({
      decision: 'allow_once',
      optionId: 'allow_once',
      reason: 'policy_allow',
    });
    const granted = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      initialThreadGrants: new Set(['read']),
    });
    const scope = readOnlyScope(granted, 'inherit');
    expect(scope.hasThreadGrant('read')).toBe(true);
    expect((await scope.requestApproval(req('read', 'Read'))).reason).toBe('thread_grant');
  });

  test('a gate without a policy field is treated as inherit', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    const scope = new SubagentApprovalScope(parent, SCOPE, async () => ({ allowed: true }), {
      readOnly: true,
    });
    expect((await scope.requestApproval(req('search', 'Grep'))).decision).toBe('allow_once');
  });
});

describe('SubagentApprovalScope (read-only): explicit policies win', () => {
  test('an explicit allow allows a read despite a parent deny rule and a read-only parent', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'deny', rules: [rule('deny', 'Read')] });
    const scope = readOnlyScope(parent, 'allow');
    const resolved: string[] = [];
    const res = await scope.requestApproval(req('read', 'Read'), {
      onResolved: (_id, r) => resolved.push(r.reason),
    });
    expect(res).toEqual({
      decision: 'allow_once',
      optionId: 'allow_once',
      reason: 'tool_policy_allow',
    });
    expect(resolved).toEqual(['tool_policy_allow']);
    expect(scope.evaluateRules(READ_CALL).decision).toBe('allow');
    expect(parent.listPending()).toHaveLength(0);
  });

  test('an explicit deny refuses a read under a Full Auto parent with an allow rule', async () => {
    const parent = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      rules: [rule('allow', 'Read')],
    });
    const scope = readOnlyScope(parent, 'deny');
    const res = await scope.requestApproval(req('read', 'Read'));
    expect(res.decision).toBe('reject_once');
    expect(res.reason).toBe('read is denied by profile p');
    expect(scope.evaluateRules(READ_CALL).decision).toBe('deny');
  });

  test('a sync deny lookup refuses even when the gate reports inherit', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    const scope = new SubagentApprovalScope(parent, SCOPE, gateFor('inherit'), {
      readOnly: true,
      toolPolicy: () => 'deny',
    });
    expect(await scope.requestApproval(req('read', 'Read'))).toEqual({
      decision: 'reject_once',
      optionId: null,
      reason: 'tool_policy_deny',
    });
  });

  test('an explicit ask forces a card on the parent, even under Full Auto with an allow rule', async () => {
    const parent = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      rules: [rule('allow', 'Read')],
    });
    const gated: string[] = [];
    const scope = readOnlyScope(parent, 'ask', gated);
    expect(scope.isReadOnly).toBe(true);
    expect(scope.evaluateRules(READ_CALL).decision).toBe('ask');
    const pending = scope.requestApproval(req('read', 'Read'));
    await settle();
    const open = scope.listPending(SCOPE.threadId);
    expect(open).toHaveLength(1);
    expect(scope.resolveRequest(open[0]?.requestId ?? '', 'allow_once', SCOPE.threadId).ok).toBe(
      true,
    );
    expect((await pending).decision).toBe('allow_once');
    expect(gated).toEqual(['read']);
  });

  test('an explicit ask still opens a card in a read-only parent with no matching rule', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'deny' });
    for (const options of [{ readOnly: true }, {}]) {
      const scope = new SubagentApprovalScope(
        parent,
        SCOPE,
        async () => ({ allowed: true, requireApproval: true }),
        options,
      );
      const pending = scope.requestApproval(req('read', 'Read'));
      await settle();
      const open = scope.listPending(SCOPE.threadId);
      expect(open).toHaveLength(1);
      expect(scope.resolveRequest(open[0]?.requestId ?? '', 'allow_once', SCOPE.threadId).ok).toBe(
        true,
      );
      expect((await pending).decision).toBe('allow_once');
    }
  });
});

describe('SubagentApprovalScope (read-only): the mutation ceiling', () => {
  test('every mutation or unclassified request is refused under every policy and parent', async () => {
    const modes: ApprovalMode[] = ['allow', 'ask', 'deny'];
    const policies: SubagentToolPolicy[] = ['inherit', 'allow', 'ask', 'deny'];
    for (const mode of modes) {
      for (const policy of policies) {
        const parent = new ApprovalPolicyEngine({
          defaultMode: mode,
          rules: [rule('allow', 'Edit'), rule('allow', 'Bash')],
          initialThreadGrants: new Set(['edit', 'execute', 'other']),
        });
        const gated: string[] = [];
        const scope = readOnlyScope(parent, policy, gated);
        for (const input of [
          req('edit', 'Edit'),
          req('execute', 'Bash'),
          req('other', null),
          req('other', 'mystery_tool'),
          { ...req('edit', 'Edit'), forceAsk: true },
        ]) {
          expect(await scope.requestApproval(input)).toEqual({
            decision: 'reject_once',
            optionId: null,
            reason: 'policy_deny',
          });
        }
        expect(gated).toEqual([]);
        expect(parent.listPending()).toHaveLength(0);
        for (const toolName of ['Edit', 'Bash', 'fs/write_text_file', 'mystery_tool']) {
          expect(scope.evaluateRules({ toolName, argument: 'src/a.ts' }).decision).toBe('deny');
        }
        expect(scope.hasThreadGrant('edit')).toBe(false);
        expect(scope.hasThreadGrant('execute')).toBe(false);
      }
    }
  });

  test('a forced ask in a read-only parent keeps deny rules and the mutation ceiling', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'deny', rules: [rule('deny', 'Grep')] });
    const scope = new SubagentApprovalScope(parent, SCOPE, async () => ({
      allowed: true,
      requireApproval: true,
    }));
    expect((await scope.requestApproval(req('edit', 'Edit'))).reason).toBe('policy_deny');
    expect((await scope.requestApproval(req('search', 'Grep'))).reason).toBe('rule_deny');
    expect(parent.listPending()).toHaveLength(0);
  });

  test('a write subagent keeps using the parent rules and grants', () => {
    const parent = new ApprovalPolicyEngine({
      rules: [rule('deny', 'Read')],
      initialThreadGrants: new Set(['edit']),
    });
    const write = new SubagentApprovalScope(parent, SCOPE);
    expect(write.evaluateRules(READ_CALL).decision).toBe('deny');
    expect(write.hasThreadGrant('edit')).toBe(true);
  });

  test('declarative-rule calls are looked up under their raw and canonical names', () => {
    expect(subagentPolicyNamesForCall({ toolName: 'fs/read_text_file' })).toEqual([
      'fs/read_text_file',
      'Read',
    ]);
    expect(subagentPolicyNamesForCall({ toolName: 'Read' })).toEqual(['Read']);
  });
});

describe('SubagentApprovalScope: PR #49 round-2 review', () => {
  const writeScope = (parent: ApprovalPolicyEngine, policy: SubagentToolPolicy) =>
    new SubagentApprovalScope(parent, SCOPE, async () => ({ allowed: true, policy }), {
      toolPolicy: () => policy,
    });

  test('a write child: profile Read deny / ask is authoritative on the direct read path', async () => {
    const full = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    const fsRead = { toolName: 'fs/read_text_file', argument: 'src/a.ts' } as const;
    expect(writeScope(full, 'deny').evaluateRules(fsRead).decision).toBe('deny');
    expect(writeScope(full, 'ask').evaluateRules(fsRead).decision).toBe('ask');
    // allow / inherit keep the parent's verdict (no rule => no verdict; a parent deny stays deny).
    expect(writeScope(full, 'allow').evaluateRules(fsRead).decision).toBeNull();
    const denying = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      rules: [rule('deny', 'Read')],
    });
    expect(writeScope(denying, 'ask').evaluateRules(fsRead).decision).toBe('deny');
    expect(writeScope(denying, 'allow').evaluateRules(fsRead).decision).toBe('deny');
  });

  test('a write child: a profile deny refuses and a profile ask forces a card under Full Auto', async () => {
    const full = new ApprovalPolicyEngine({ defaultMode: 'allow' });
    // The gate answers plain `allowed` (its tool label maps to no policy); the sync lookup decides.
    const scopeFor = (policy: SubagentToolPolicy) =>
      new SubagentApprovalScope(full, SCOPE, async () => ({ allowed: true }), {
        toolPolicy: () => policy,
      });
    expect((await scopeFor('deny').requestApproval(req('read', 'Read'))).reason).toBe(
      'tool_policy_deny',
    );
    const asking = scopeFor('ask');
    const pending = asking.requestApproval(req('read', 'Read'));
    await settle();
    expect(asking.listPending(SCOPE.threadId)).toHaveLength(1);
    asking.cancelAllPending('stop');
    expect((await pending).decision).toBe('reject_once');
  });

  test('cancelRequest forwards only the child own ids to the parent engine', async () => {
    const parent = new ApprovalPolicyEngine({ defaultMode: 'ask' });
    const scope = writeScope(parent, 'inherit');
    const sibling = writeScope(parent, 'inherit');
    let childId = '';
    const childPending = scope.requestApproval(req('read', 'Read'), {
      onRequested: (rec) => {
        childId = rec.requestId;
      },
    });
    const siblingPending = sibling.requestApproval(req('read', 'Read'));
    await settle();
    const siblingId = sibling.listPending()[0]?.requestId ?? '';
    expect(childId).not.toBe('');
    expect(scope.cancelRequest(siblingId)).toBe(false);
    expect(scope.cancelRequest(childId, 'stop')).toBe(true);
    expect(await childPending).toEqual({ decision: 'reject_once', optionId: null, reason: 'stop' });
    expect(parent.listPending().map((r) => r.requestId)).toEqual([siblingId]);
    sibling.cancelAllPending();
    await siblingPending;
  });

  test('a child stop while the gate runs never opens a parent card (write and read-only)', async () => {
    for (const readOnly of [false, true]) {
      const parent = new ApprovalPolicyEngine({ defaultMode: 'ask' });
      let release: () => void = () => {};
      const gateDone = new Promise<void>((r) => {
        release = r;
      });
      const scope = new SubagentApprovalScope(
        parent,
        SCOPE,
        async () => {
          await gateDone;
          return { allowed: true };
        },
        { readOnly, toolPolicy: () => 'inherit' },
      );
      const pending = scope.requestApproval(req('read', 'Read'));
      await settle();
      expect(scope.cancelAllPending('stop')).toBe(0);
      release();
      expect(await pending).toEqual({ decision: 'reject_once', optionId: null, reason: 'stop' });
      expect(parent.listPending()).toHaveLength(0);
      // A later request (a fallback adapter sharing the scope) is not affected.
      const next = scope.requestApproval(req('read', 'Read'));
      await settle();
      expect(parent.listPending()).toHaveLength(1);
      scope.cancelAllPending('stop');
      await next;
    }
  });
});
