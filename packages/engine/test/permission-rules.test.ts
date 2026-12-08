import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseToolMatcher,
  rulesFromPermissionsBlock,
  type ToolPermissionRule,
  ToolPermissionRuleSchema,
} from '@usagii/shared';
import { ApprovalPolicyEngine } from '../src/acp/approvals';
import {
  canonicalPermissionToolName,
  evaluatePermissionRules,
  isMutatingPermissionTool,
  loadPermissionRules,
  permissionCallFromAcpToolCall,
  splitShellSegments,
} from '../src/security/permission-rules';

let nextId = 0;
function rule(
  decision: ToolPermissionRule['decision'],
  matcher: string,
  scope: ToolPermissionRule['scope'] = 'project',
): ToolPermissionRule {
  nextId += 1;
  return ToolPermissionRuleSchema.parse({ id: `r${nextId}`, scope, decision, matcher });
}

const ROOT = '/home/dev/repo';

describe('ToolPermissionRule contracts', () => {
  test('parses ToolName and ToolName(argGlob) matchers', () => {
    expect(parseToolMatcher('Bash')).toEqual({ toolName: 'Bash', argGlob: null });
    expect(parseToolMatcher('Bash(bun test*)')).toEqual({ toolName: 'Bash', argGlob: 'bun test*' });
    expect(parseToolMatcher('Read(**/.env*)')).toEqual({ toolName: 'Read', argGlob: '**/.env*' });
    expect(parseToolMatcher('mcp__github__*')).toEqual({
      toolName: 'mcp__github__*',
      argGlob: null,
    });
    expect(parseToolMatcher('fs/read_text_file(**/.env*)')).toEqual({
      toolName: 'fs/read_text_file',
      argGlob: '**/.env*',
    });
    expect(parseToolMatcher('Bash(')).toBeNull();
    expect(parseToolMatcher('(x)')).toBeNull();
  });

  test('rejects malformed matchers in the schema and drops them from file blocks', () => {
    expect(
      ToolPermissionRuleSchema.safeParse({ id: 'a', scope: 'user', decision: 'allow', matcher: '' })
        .success,
    ).toBe(false);
    const { rules, invalid } = rulesFromPermissionsBlock('user', {
      allow: ['Bash(bun test*)', 'Bash('],
      deny: ['Read(**/.env*)'],
    });
    expect(rules.map((r) => [r.id, r.decision, r.matcher])).toEqual([
      ['user:allow:0', 'allow', 'Bash(bun test*)'],
      ['user:deny:0', 'deny', 'Read(**/.env*)'],
    ]);
    expect(invalid).toEqual(['Bash(']);
  });

  test('slash-named ACP aliases are valid matchers and canonicalize like their tool', () => {
    const { rules, invalid } = rulesFromPermissionsBlock('user', {
      deny: ['fs/read_text_file(**/.env*)', 'terminal/create(git push*)'],
    });
    expect(invalid).toEqual([]);
    expect(
      evaluatePermissionRules(rules, { toolName: 'Read', argument: 'config/.env.local' }).decision,
    ).toBe('deny');
    expect(
      evaluatePermissionRules(rules, { toolName: 'Bash', argument: 'git push origin' }).decision,
    ).toBe('deny');
  });

  test('one invalid matcher never discards its valid siblings', () => {
    const { rules, invalid } = rulesFromPermissionsBlock('project', {
      allow: [`Bash(${'x'.repeat(1300)})`, 42],
      ask: 'Bash(git push*)',
      deny: ['Read(**/.env*)'],
    });
    expect(rules.map((r) => [r.id, r.matcher])).toEqual([['project:deny:0', 'Read(**/.env*)']]);
    expect(invalid).toHaveLength(3);
    expect(
      evaluatePermissionRules(rules, { toolName: 'Read', argument: 'config/.env.local' }).decision,
    ).toBe('deny');
  });
});

describe('evaluatePermissionRules', () => {
  test('no rules → no decision', () => {
    expect(evaluatePermissionRules([], { toolName: 'Bash', argument: 'ls' })).toEqual({
      decision: null,
      rule: null,
    });
  });

  test('deny overrides allow (and ask) regardless of scope or order', () => {
    const allow = rule('allow', 'Bash', 'project');
    const ask = rule('ask', 'Bash(git *)', 'project');
    const deny = rule('deny', 'Bash(git push*)', 'user');
    const verdict = evaluatePermissionRules([allow, ask, deny], {
      toolName: 'Bash',
      argument: 'git push origin main',
    });
    expect(verdict).toEqual({ decision: 'deny', rule: deny });
    expect(
      evaluatePermissionRules([allow, ask, deny], { toolName: 'Bash', argument: 'git status' })
        .decision,
    ).toBe('ask');
    expect(
      evaluatePermissionRules([allow, ask, deny], { toolName: 'Bash', argument: 'ls -la' })
        .decision,
    ).toBe('allow');
  });

  test('Bash(...) wildcards match command prefixes across spaces and slashes', () => {
    const rules = [rule('allow', 'Bash(bun test*)'), rule('ask', 'Bash(git push*)')];
    const decide = (argument: string) =>
      evaluatePermissionRules(rules, { toolName: 'Bash', argument }).decision;
    expect(decide('bun test')).toBe('allow');
    expect(decide('bun test packages/engine/test/x.test.ts')).toBe('allow');
    expect(decide('  bun   test --watch ')).toBe('allow');
    expect(decide('bunx tsc')).toBeNull();
    expect(decide('git push --force')).toBe('ask');
    expect(decide('git pull')).toBeNull();
  });

  test('legacy prefix:* syntax is a prefix match', () => {
    const rules = [rule('allow', 'Bash(npm run test:*)')];
    expect(
      evaluatePermissionRules(rules, { toolName: 'Bash', argument: 'npm run test --silent' })
        .decision,
    ).toBe('allow');
  });

  test('compound shell lines: deny/ask hit any segment, allow must cover every segment', () => {
    const rules = [rule('allow', 'Bash(bun test*)'), rule('ask', 'Bash(git push*)')];
    const decide = (argument: string) =>
      evaluatePermissionRules(rules, { toolName: 'Bash', argument }).decision;
    expect(decide('bun test && rm -rf ~')).toBeNull();
    expect(decide('bun test; bun test --bail')).toBe('allow');
    expect(decide('cd pkg && git push')).toBe('ask');
    expect(decide('bun test $(rm -rf ~)')).toBeNull();
    expect(decide('bun test > /etc/passwd')).toBeNull();
    expect(decide('bun test `whoami`')).toBeNull();
    expect(splitShellSegments('a && b || c; d | e & f')).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  test('an unrestricted Bash allow still covers compound lines', () => {
    expect(
      evaluatePermissionRules([rule('allow', 'Bash')], { toolName: 'Bash', argument: 'a && b' })
        .decision,
    ).toBe('allow');
  });

  test('Read(**/.env*) matches .env files at any depth, relative or absolute', () => {
    const rules = [rule('deny', 'Read(**/.env*)')];
    const decide = (argument: string, toolName = 'Read') =>
      evaluatePermissionRules(rules, { toolName, argument, worktreeRoot: ROOT }).decision;
    expect(decide('.env')).toBe('deny');
    expect(decide('.env.local')).toBe('deny');
    expect(decide('packages/api/.env.production')).toBe('deny');
    expect(decide(`${ROOT}/config/.env`)).toBe('deny');
    expect(decide('src/env.ts')).toBeNull();
    expect(decide('docs/.envrc-notes/readme.md')).toBeNull();
    // Aliases resolve to the same canonical tool.
    expect(decide('.env', 'fs/read_text_file')).toBe('deny');
    expect(decide('.env', 'fs_read')).toBe('deny');
    // Other tools are unaffected by a Read rule.
    expect(decide('.env', 'Bash')).toBeNull();
  });

  test('path globs: * stays within a segment, ** spans segments, bare names match anywhere', () => {
    const rules = [
      rule('ask', 'Edit(src/*.ts)'),
      rule('deny', 'Write(secrets/**)'),
      rule('allow', 'Edit(*.md)'),
    ];
    const decide = (argument: string) =>
      evaluatePermissionRules(rules, { toolName: 'Edit', argument, worktreeRoot: ROOT }).decision;
    expect(decide('src/a.ts')).toBe('ask');
    expect(decide('src/nested/a.ts')).toBeNull();
    expect(decide('secrets/prod/key.pem')).toBe('deny');
    expect(decide('docs/guide/README.md')).toBe('allow');
  });

  test('Windows paths match case-insensitively with backslashes folded', () => {
    const rules = [rule('deny', 'Read(**/.env*)')];
    expect(
      evaluatePermissionRules(rules, {
        toolName: 'Read',
        argument: 'C:\\Repo\\App\\.ENV',
        worktreeRoot: 'C:\\repo',
      }).decision,
    ).toBe('deny');
  });

  test('globs with many wildcards match in bounded time (no regex backtracking)', () => {
    const glob = `${'*a'.repeat(12)}*z`;
    const rules = [rule('deny', `Bash(${glob})`), rule('deny', `Read(${glob})`)];
    const start = performance.now();
    for (const suffix of ['z', '!']) {
      const argument = `${'a'.repeat(40)}${suffix}`;
      const expected = suffix === 'z' ? 'deny' : null;
      expect(evaluatePermissionRules(rules, { toolName: 'Bash', argument }).decision).toBe(
        expected,
      );
      expect(evaluatePermissionRules(rules, { toolName: 'Read', argument }).decision).toBe(
        expected,
      );
    }
    expect(performance.now() - start).toBeLessThan(500);
  });

  test('dot segments are resolved before path rules match', () => {
    const root = '/repo';
    const rules = [rule('deny', 'Edit(secrets/**)')];
    const decide = (argument: string) =>
      evaluatePermissionRules(rules, { toolName: 'Edit', argument, worktreeRoot: root }).decision;
    expect(decide('public/../secrets/key.txt')).toBe('deny');
    expect(decide('./public/./../secrets/key.txt')).toBe('deny');
    expect(decide('/repo/public/../secrets/key.txt')).toBe('deny');
    expect(decide('public/key.txt')).toBeNull();
    expect(decide('../secrets/key.txt')).toBeNull();
    const win = evaluatePermissionRules(rules, {
      toolName: 'Edit',
      argument: 'C:\\Repo\\public\\..\\Secrets\\key.txt',
      worktreeRoot: 'C:\\Repo',
    });
    expect(win.decision).toBe('deny');
  });

  test('shell wrappers are unwrapped: deny/ask see the payload, allow must cover it', () => {
    const deny = rule('deny', 'Bash(git push*)');
    const rules = [deny, rule('allow', 'Bash(git status*)')];
    const decide = (argument: string) =>
      evaluatePermissionRules(rules, { toolName: 'terminal/create', argument }).decision;
    expect(decide('cmd.exe /d /s /c git push')).toBe('deny');
    expect(decide('C:\\Windows\\System32\\cmd.exe /c "git push origin"')).toBe('deny');
    expect(decide('bash -lc "git status && git push"')).toBe('deny');
    expect(decide('pwsh -NoProfile -Command git push')).toBe('deny');
    expect(decide('wsl.exe -d Ubuntu -- git push')).toBe('deny');
    expect(decide('cmd /c bash -c "git push"')).toBe('deny');
    expect(decide('git push')).toBe('deny');
    expect(decide('cmd.exe /d /s /c git status')).toBe('allow');
    expect(decide('cmd.exe /d /s /c git status & git log')).toBeNull();
    expect(decide('ls')).toBeNull();
  });

  test('a wrapper whose payload cannot be read asks while argument rules exist', () => {
    const deny = rule('deny', 'Bash(git push*)');
    const decide = (rules: ToolPermissionRule[], argument: string) =>
      evaluatePermissionRules(rules, { toolName: 'Bash', argument });
    expect(decide([deny], 'powershell -EncodedCommand ZwBpAHQAIABwAHUAcwBoAA==')).toEqual({
      decision: 'ask',
      rule: deny,
    });
    expect(decide([deny], 'bash ./deploy.sh').decision).toBe('ask');
    expect(
      decide([rule('allow', 'Bash(powershell*)')], 'powershell -enc AAAA').decision,
    ).toBeNull();
    expect(decide([rule('allow', 'Bash')], 'powershell -enc AAAA').decision).toBe('allow');
    expect(decide([], 'powershell -enc AAAA').decision).toBeNull();
  });

  test('MCP tool names support wildcards', () => {
    const rules = [rule('deny', 'mcp__github__delete_*'), rule('allow', 'mcp__github__*')];
    expect(
      evaluatePermissionRules(rules, { toolName: 'mcp__github__delete_repo', argument: 'x' })
        .decision,
    ).toBe('deny');
    expect(
      evaluatePermissionRules(rules, { toolName: 'mcp__github__create_issue', argument: 'x' })
        .decision,
    ).toBe('allow');
    expect(evaluatePermissionRules(rules, { toolName: 'mcp__slack__post' }).decision).toBeNull();
  });

  test('canonical names and mutation classes', () => {
    expect(canonicalPermissionToolName('terminal_exec')).toBe('Bash');
    expect(canonicalPermissionToolName('apply_patch')).toBe('Edit');
    expect(canonicalPermissionToolName('Write')).toBe('Edit');
    expect(isMutatingPermissionTool('fs_read')).toBe(false);
    expect(isMutatingPermissionTool('terminal/create')).toBe(true);
    expect(isMutatingPermissionTool('mcp__github__create_issue')).toBe(true);
  });
});

describe('permissionCallFromAcpToolCall', () => {
  test('maps ACP kinds, rawInput and locations to canonical calls', () => {
    expect(
      permissionCallFromAcpToolCall(
        { title: 'Run tests', kind: 'execute', rawInput: { command: 'bun test' } },
        ROOT,
      ),
    ).toEqual({ toolName: 'Bash', argument: 'bun test', worktreeRoot: ROOT });
    expect(
      permissionCallFromAcpToolCall(
        { title: 'Read .env', kind: 'read', locations: [{ path: `${ROOT}/.env` }] },
        ROOT,
      ),
    ).toEqual({ toolName: 'Read', argument: `${ROOT}/.env`, worktreeRoot: ROOT });
    expect(
      permissionCallFromAcpToolCall(
        { title: 'Edit', kind: 'edit', rawInput: { file_path: 'a.ts' } },
        ROOT,
      ).toolName,
    ).toBe('Edit');
    expect(
      permissionCallFromAcpToolCall({ title: 'mcp__github__create_issue', kind: 'other' }, ROOT)
        .toolName,
    ).toBe('mcp__github__create_issue');
    expect(permissionCallFromAcpToolCall({ title: 'git status', kind: 'execute' }, ROOT)).toEqual({
      toolName: 'Bash',
      argument: 'git status',
      worktreeRoot: ROOT,
    });
  });
});

describe('ApprovalPolicyEngine rule gate', () => {
  const base = {
    threadId: 't',
    turnId: 'u',
    sessionId: 's',
    toolKey: 'execute:git push',
    title: 'git push',
    toolKind: 'execute',
  } as const;
  let n = 0;
  const req = (argument: string, toolName = 'Bash') => ({
    ...base,
    toolCallId: `c${++n}`,
    permissionCall: { toolName, argument, worktreeRoot: ROOT },
  });

  test('deny is never overridden by Full Auto or thread grants', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      initialThreadGrants: new Set([base.toolKey]),
      rules: [rule('allow', 'Bash'), rule('deny', 'Bash(git push*)')],
    });
    const res = await engine.requestApproval(req('git push origin'));
    expect(res).toEqual({ decision: 'reject_once', optionId: null, reason: 'rule_deny' });
  });

  test('ask opens a card even in Full Auto and with a thread grant', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      initialThreadGrants: new Set([base.toolKey]),
      rules: [rule('ask', 'Bash(git push*)')],
    });
    const requested: string[] = [];
    const pending = engine.requestApproval(req('git push'), {
      onRequested: (r) => requested.push(r.requestId),
    });
    expect(requested).toHaveLength(1);
    expect(engine.listPending('t')).toHaveLength(1);
    engine.resolveRequest(requested[0] as string, 'allow_once');
    expect((await pending).decision).toBe('allow_once');
  });

  test('allow skips the card in ask mode', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'ask',
      rules: [rule('allow', 'Bash(bun test*)')],
    });
    expect(await engine.requestApproval(req('bun test'))).toEqual({
      decision: 'allow_once',
      optionId: 'allow_once',
      reason: 'rule_allow',
    });
  });

  test('read_only is a hard ceiling: allow and ask never let a mutating tool through', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'deny',
      rules: [rule('allow', 'Bash(bun test*)'), rule('ask', 'Edit')],
    });
    expect((await engine.requestApproval(req('bun test'))).reason).toBe('policy_deny');
    expect((await engine.requestApproval(req('a.ts', 'Edit'))).reason).toBe('policy_deny');
    expect(engine.listPending()).toHaveLength(0);
  });

  test('read_only still lets non-mutating reads ask or allow', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'deny',
      rules: [rule('allow', 'Read(docs/**)'), rule('ask', 'Read(**/.env*)')],
    });
    expect((await engine.requestApproval(req('docs/a.md', 'Read'))).reason).toBe('rule_allow');
    const requested: string[] = [];
    const pending = engine.requestApproval(req('.env', 'Read'), {
      onRequested: (r) => requested.push(r.requestId),
    });
    expect(requested).toHaveLength(1);
    engine.resolveRequest(requested[0] as string, 'reject_once');
    expect((await pending).decision).toBe('reject_once');
  });

  test('no matching rule falls back to the mode policy unchanged', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      rules: [rule('deny', 'Bash(git push*)')],
    });
    expect((await engine.requestApproval(req('ls'))).reason).toBe('policy_allow');
    const noCall = await engine.requestApproval({ ...base, toolCallId: 'plain' });
    expect(noCall.reason).toBe('policy_allow');
  });

  test('forceAsk (subagent ask policy) prompts even in Full Auto with thread grants and allow rules, but respects deny/read_only', async () => {
    const engine = new ApprovalPolicyEngine({
      defaultMode: 'allow',
      initialThreadGrants: new Set(['terminal.exec']),
      rules: [rule('allow', 'Bash(bun test*)'), rule('deny', 'Bash(rm -rf*)')],
    });
    expect((await engine.requestApproval({ ...req('rm -rf /'), forceAsk: true })).reason).toBe(
      'rule_deny',
    );
    const requested: string[] = [];
    const pending = engine.requestApproval(
      { ...req('bun test'), forceAsk: true },
      { onRequested: (r) => requested.push(r.requestId) },
    );
    expect(requested).toHaveLength(1);
    engine.resolveRequest(requested[0] as string, 'allow_once');
    expect((await pending).decision).toBe('allow_once');
  });
});

describe('loadPermissionRules', () => {
  test('reads user and project settings.json permission blocks', () => {
    const dir = mkdtempSync(join(tmpdir(), 'perm-rules-'));
    try {
      const home = join(dir, 'home');
      const repo = join(dir, 'repo');
      mkdirSync(join(home, '.usagii'), { recursive: true });
      mkdirSync(join(repo, '.usagii'), { recursive: true });
      writeFileSync(
        join(home, '.usagii', 'settings.json'),
        JSON.stringify({ permissions: { deny: ['Read(**/.env*)'] } }),
      );
      writeFileSync(
        join(repo, '.usagii', 'settings.json'),
        JSON.stringify({ permissions: { allow: ['Bash(bun test*)'], ask: ['Bash(git push*)'] } }),
      );
      const rules = loadPermissionRules({ worktreeRoot: repo, home });
      // Project files can only restrict: their allow entries are ignored.
      expect(rules.map((r) => `${r.scope}:${r.decision}:${r.matcher}`)).toEqual([
        'project:ask:Bash(git push*)',
        'user:deny:Read(**/.env*)',
      ]);
      expect(
        loadPermissionRules({ worktreeRoot: join(dir, 'missing'), home: join(dir, 'none') }),
      ).toEqual([]);
      writeFileSync(join(repo, '.usagii', 'settings.json'), '{not json');
      expect(loadPermissionRules({ worktreeRoot: repo, home }).map((r) => r.scope)).toEqual([
        'user',
      ]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
