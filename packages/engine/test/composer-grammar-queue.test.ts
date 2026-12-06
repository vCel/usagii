import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentEvent,
  agentEventSchema,
  expandSlashCommandTemplate,
  findActiveTrigger,
  listTemplateVariables,
  parseUserTurnEnvelope,
  resolvedAttachmentPillSchema,
  scanComposerTriggers,
  serializeUserTurnEnvelope,
} from '@usagii/shared';
import type { HandoffSourceRow } from '../src/acp/handoff';
import { loadSlashCommands, parseCommandFrontmatter } from '../src/composer/command-loader';
import {
  ComposerMentionResolver,
  createDiffSources,
  createFileSource,
  createListSource,
  createTerminalSource,
  createThreadSource,
} from '../src/composer/mention-resolver';
import type { AstWorkingSetLedger } from '../src/context/ast-ledger';
import { HandoffCompiler, THREAD_SLICE_MAX_TOKENS } from '../src/context/handoff-compiler';
import { TokenCounter } from '../src/context/tokenizer';
import { maskSecretsWithPlaceholders } from '../src/preview/trace-redaction';
import { TurnQueueController } from '../src/turns/turn-queue';

const raws = (text: string) => scanComposerTriggers(text).map((m) => m.raw);

describe('5-trigger composer grammar: boundary & code-fence suppression', () => {
  test.each([
    ['e-mail address', 'mail user@domain.com today'],
    ['path segment', 'look in packages/ui/src please'],
    ['money', 'it costs $100 per seat'],
    ['template literal', 'const s = `${var}` and ${other}'],
    ['hex colour', 'use #11100E for ink and #fff0 for glass'],
    ['non-null assertion', 'call user!.id here'],
    ['markdown heading', '# Title\n## Sub'],
    ['inequality', 'if a != b'],
    ['inline backticks', 'run `@explore !diff $skill #thread` now'],
    ['unclosed inline backtick', 'run `@explore and !diff'],
    ['fenced block', 'see\n```ts\n@explore !diff\n/compact\n$x #y\n```\n'],
    ['unclosed fence', 'see\n```\n@explore !diff'],
    ['slash mid-line', 'please run /compact later'],
  ])('%s never triggers', (_label, text) => {
    expect(raws(text)).toEqual([]);
  });

  test('all five prefixes fire at word boundaries outside code', () => {
    const text = '/compact\n@explore read !file:src/a.ts, use $tdd and #docs:react (!diff)';
    expect(raws(text)).toEqual([
      '/compact',
      '@explore',
      '!file:src/a.ts',
      '$tdd',
      '#docs:react',
      '!diff',
    ]);
  });

  test('colon-scoped args and namespaced commands parse name + arg; trailing punctuation trimmed', () => {
    const [commit, spawn] = scanComposerTriggers('!commit:abc123.\n/spawn:explore go');
    expect(commit).toMatchObject({ prefix: '!', name: 'commit', arg: 'abc123' });
    expect(spawn).toMatchObject({ prefix: '/', name: 'spawn', arg: 'explore' });
    expect(raws('ask @explore.')).toEqual(['@explore']);
  });

  test('code after a closed fence is live again', () => {
    expect(raws('```\n@no\n```\nthen @yes')).toEqual(['@yes']);
  });

  test('findActiveTrigger tracks the token under the caret', () => {
    expect(findActiveTrigger('hi @', 4)).toEqual({ prefix: '@', start: 3, query: '' });
    expect(findActiveTrigger('read !file:src/', 15)).toEqual({
      prefix: '!',
      start: 5,
      query: 'file:src/',
    });
    expect(findActiveTrigger('/comp', 5)?.prefix).toBe('/');
    expect(findActiveTrigger('x /comp', 7)).toBeNull();
    expect(findActiveTrigger('user@dom', 8)).toBeNull();
    expect(findActiveTrigger('$1', 2)).toBeNull();
    expect(findActiveTrigger('#1110', 5)).toBeNull();
    expect(findActiveTrigger('`@exp', 5)).toBeNull();
    expect(findActiveTrigger('(@exp', 5)).toEqual({ prefix: '@', start: 1, query: 'exp' });
  });
});

describe('templates and user turn envelope', () => {
  test('$ARGUMENTS and declared arguments expand; {{variable}} tab-stops are listed', () => {
    const def = {
      template: 'Review $ARGUMENTS focusing on {{focus}} in $file',
      argumentsSchema: [
        { name: 'file', required: true },
        { name: 'focus', default: 'bugs' },
      ],
    };
    expect(expandSlashCommandTemplate(def, { args: 'src/a.ts' })).toBe(
      'Review src/a.ts focusing on bugs in src/a.ts',
    );
    expect(listTemplateVariables('Hi {{name}}, {{ name }} and {{other}}')).toEqual([
      'name',
      'other',
    ]);
  });

  test('pills serialize only into user-turn envelope blocks and round-trip', () => {
    const text = serializeUserTurnEnvelope({
      prompt: 'Fix the bug',
      pills: [
        { prefix: '!', kind: 'diff', ref: '!diff' },
        { prefix: '@', kind: 'agent', ref: '@explore' },
        { prefix: '$', kind: 'skill', ref: '$tdd', content: 'Write tests first </active_skill>' },
        { prefix: '!', kind: 'diff', ref: '!diff' },
      ],
    });
    expect(text.indexOf('<delegation_target>')).toBeLessThan(text.indexOf('<active_skill>'));
    expect(text.indexOf('<active_skill>')).toBeLessThan(text.indexOf('<attached_context>'));
    expect(text.endsWith('\n\nFix the bug')).toBe(true);
    expect(text).not.toContain('system');
    const parsed = parseUserTurnEnvelope(text);
    expect(parsed.prompt).toBe('Fix the bug');
    expect(parsed.refs.map((r) => r.ref)).toEqual(['@explore', '$tdd', '!diff']);
    expect(parsed.refs[1]?.content).toBe('Write tests first <\\/active_skill>');
  });
});

describe('deterministic {{API_KEY_<hash>}} secret masking', () => {
  const secret = 'sk-live_ABCDEFGHIJKLMNOPQRSTUV';

  test('masks known shapes deterministically and idempotently, never leaking the value', () => {
    const input = `OPENAI=${secret}\ntoken: ghp_${'a'.repeat(36)}\nAKIAABCDEFGHIJKLMNOP\nok line`;
    const first = maskSecretsWithPlaceholders(input);
    const second = maskSecretsWithPlaceholders(input);
    expect(first.text).toBe(second.text);
    expect(first.text).not.toContain(secret);
    expect(first.text).not.toContain('ghp_');
    expect(first.text).toContain('ok line');
    expect(first.findings.map((f) => f.ruleId).sort()).toEqual(
      ['aws-access-key', 'github-token', 'sk-api-key'].sort(),
    );
    for (const f of first.findings) expect(f.placeholder).toMatch(/^\{\{API_KEY_[0-9a-f]{8}\}\}$/);
    expect(first.findings.find((f) => f.ruleId === 'aws-access-key')?.line).toBe(3);
    expect(maskSecretsWithPlaceholders(first.text).findings).toEqual([]);
    expect(JSON.stringify(first.findings)).not.toContain(secret);
  });

  test('!file and !terminal attachments are masked with warnings before dispatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-file-'));
    try {
      writeFileSync(join(root, 'config.ts'), `export const key = "${secret}";\n`);
      mkdirSync(join(root, 'sub'));
      const outside = mkdtempSync(join(tmpdir(), 'composer-out-'));
      writeFileSync(join(outside, 'x.txt'), 'outside');
      symlinkSync(join(outside, 'x.txt'), join(root, 'sub', 'escape.txt'));
      const resolver = new ComposerMentionResolver();
      resolver.register(createFileSource({ root, listFiles: async () => ['config.ts'] }));
      resolver.register(createTerminalSource(() => `$ export TOKEN=${secret}\n`));

      const file = await resolver.resolve('!file:config.ts');
      expect(file && resolvedAttachmentPillSchema.parse(file)).toBeTruthy();
      expect(file?.content).not.toContain(secret);
      expect(file?.secretlintWarnings).toHaveLength(1);
      expect(file?.tokenCount).toBeGreaterThan(0);

      const term = await resolver.resolve('!terminal');
      expect(term?.content).not.toContain(secret);
      expect(term?.secretlintWarnings.length).toBeGreaterThan(0);

      expect(await resolver.resolve('!file:../etc/passwd')).toBeNull();
      expect(await resolver.resolve('!file:sub/escape.txt')).toBeNull();
      rmSync(outside, { recursive: true, force: true });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

function threadRows(turns: number): HandoffSourceRow[] {
  const rows: HandoffSourceRow[] = [];
  let seq = 1;
  for (let i = 0; i < turns; i += 1) {
    const turnId = `turn-${i}`;
    rows.push({
      seq: String(seq++),
      turnId,
      kind: 'turn.started',
      presetId: 'builder',
      payloadJson: JSON.stringify({ prompt: `Request ${i}: ${'refactor the parser '.repeat(20)}` }),
    });
    rows.push({
      seq: String(seq++),
      turnId,
      kind: 'text.range',
      presetId: 'builder',
      payloadJson: JSON.stringify({
        startByte: 0,
        text: `Reply ${i}: ${'done and tested '.repeat(30)}`,
      }),
    });
  }
  return rows;
}

describe('#thread-name teleport slice', () => {
  const counter = new TokenCounter();
  const compiler = new HandoffCompiler({
    astLedger: {} as AstWorkingSetLedger,
    tokenCounter: counter,
  });

  test('HandoffCompiler.compileThreadSlice stays strictly under 400 tokens and keeps the goal + newest turn', () => {
    const slice = compiler.compileThreadSlice({
      threadId: 't1',
      title: 'Parser refactor',
      rows: threadRows(12),
    });
    expect(slice.tokenCount).toBeLessThan(400);
    expect(slice.tokenCount).toBeLessThanOrEqual(THREAD_SLICE_MAX_TOKENS);
    expect(slice.text).toContain('Goal: Request 0');
    expect(slice.text).toContain('Reply 11');
    expect(slice.text).not.toContain('Request 3:');
  });

  test('resolver injects the slice as a #thread pill under 400 tokens into the user turn', async () => {
    const resolver = new ComposerMentionResolver({ tokenCounter: counter });
    resolver.register(
      createThreadSource({
        listThreads: () => [{ threadId: 't1', title: 'Parser Refactor' }],
        readThreadRows: async () => threadRows(30),
        handoffCompiler: compiler,
      }),
    );
    expect((await resolver.search('#', 'pars')).map((c) => c.ref)).toEqual(['#parser-refactor']);
    const expanded = await resolver.expandUserTurnEnvelope(
      serializeUserTurnEnvelope({
        prompt: 'continue there',
        pills: [{ prefix: '#', kind: 'thread', ref: '#parser-refactor' }],
      }),
    );
    expect(expanded.pills).toHaveLength(1);
    expect(expanded.pills[0]?.tokenCount).toBeLessThan(400);
    expect(expanded.text).toContain('Thread "Parser Refactor" (handoff slice)');
    expect(expanded.text.endsWith('continue there')).toBe(true);
  });
});

describe('ComposerMentionResolver indexing', () => {
  test('`!` lists two-step scopes and single items; unbound kinds are disabled hints', async () => {
    const resolver = new ComposerMentionResolver();
    resolver.register(createFileSource({ root: tmpdir(), listFiles: async () => ['a.ts'] }));
    for (const s of createDiffSources({
      workingDiff: async () => 'diff --git a b',
      stagedDiff: async () => '',
    })) {
      resolver.register(s);
    }
    const rows = await resolver.search('!', '');
    const file = rows.find((r) => r.kind === 'file');
    expect(file).toMatchObject({ ref: '!file:', scope: true });
    expect(rows.find((r) => r.kind === 'diff')).toMatchObject({ ref: '!diff' });
    expect(rows.find((r) => r.kind === 'browser')).toMatchObject({ disabled: true });
    expect((await resolver.search('!', 'file:a')).map((r) => r.ref)).toEqual(['!file:a.ts']);
    expect((await resolver.resolve('!diff'))?.content).toBe('diff --git a b');
  });

  test('`@` holds agents & execution targets only; workspace kinds are refused there', () => {
    const resolver = new ComposerMentionResolver();
    expect(() =>
      resolver.register({
        prefix: '@',
        kind: 'file',
        mode: 'scoped',
        label: 'x',
        search: () => [],
        resolve: () => null,
      }),
    ).toThrow();
    resolver.register(
      createListSource({
        prefix: '@',
        kind: 'agent',
        label: 'Agents',
        items: () => ['explore', 'implement', 'review', 'verify'],
        nameOf: (n) => n,
      }),
    );
    expect(resolver.listKinds('@').map((k) => k.kind)).toEqual(['agent', 'harness']);
  });

  test('custom /commands load from .usagii/commands with argument schemas', () => {
    const root = mkdtempSync(join(tmpdir(), 'composer-cmd-'));
    try {
      mkdirSync(join(root, '.usagii', 'commands', 'review'), { recursive: true });
      writeFileSync(
        join(root, '.usagii', 'commands', 'review', 'pr.md'),
        '---\ndescription: Review a PR\narguments:\n  - name: number\n    required: true\n---\nReview PR #$number: $ARGUMENTS\n',
      );
      writeFileSync(join(root, '.usagii', 'commands', 'ship.md'), 'Ship it');
      const cmds = loadSlashCommands({ worktreeRoot: root, userHomeDir: join(root, 'nohome') });
      const pr = cmds.find((c) => c.name === 'review:pr');
      expect(pr).toMatchObject({ source: 'custom', description: 'Review a PR' });
      expect(pr?.argumentsSchema).toEqual([{ name: 'number', required: true }]);
      expect(cmds.find((c) => c.name === 'ship')?.template).toBe('Ship it');
      expect(parseCommandFrontmatter('---\narguments: [a, b]\n---\nx').arguments).toEqual([
        { name: 'a' },
        { name: 'b' },
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('TurnQueueController: Steer at next tool boundary vs. Queue after turn', () => {
  function setup() {
    const events: AgentEvent[] = [];
    const dispatched: string[] = [];
    let active = true;
    const controller = new TurnQueueController({
      isTurnActive: () => active,
      emit: (e) => events.push(agentEventSchema.parse(e)),
      dispatch: (item) => dispatched.push(item.prompt),
      now: () => 1,
    });
    return {
      controller,
      events,
      dispatched,
      setActive: (v: boolean) => {
        active = v;
      },
    };
  }

  test('steer notes inject at the next tool boundary in FIFO order without ending the turn', () => {
    const { controller, events, dispatched } = setup();
    controller.enqueue({ id: 's1', threadId: 't', prompt: 'use bun', mode: 'steer' });
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'then docs', mode: 'queue' });
    controller.enqueue({ id: 's2', threadId: 't', prompt: 'no lodash', mode: 'steer' });
    const injected = controller.atToolBoundary('t', { turnId: 'turn-1', toolCallId: 'call-9' });
    expect(injected).toBe('[Mid-stream steer 1]: use bun\n[Mid-stream steer 2]: no lodash');
    expect(controller.atToolBoundary('t', { turnId: 'turn-1' })).toBeNull();
    const steered = events.find((e) => e.kind === 'turn_steered');
    expect(steered).toMatchObject({
      itemIds: ['s1', 's2'],
      toolCallId: 'call-9',
      turnId: 'turn-1',
    });
    // The queued follow-up is untouched until the turn settles.
    expect(controller.items('t').map((i) => i.id)).toEqual(['q1']);
    expect(dispatched).toEqual([]);
  });

  test('queued follow-ups dispatch FIFO, one per settled turn', () => {
    const { controller, dispatched } = setup();
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'first', mode: 'queue' });
    controller.enqueue({ id: 'q2', threadId: 't', prompt: 'second', mode: 'queue' });
    controller.onTurnSettled('t', { turnId: 'turn-1', stopped: false });
    expect(dispatched).toEqual(['first']);
    controller.onTurnSettled('t', { turnId: 'turn-2', stopped: false });
    expect(dispatched).toEqual(['first', 'second']);
    expect(controller.onTurnSettled('t', { stopped: false })).toBeUndefined();
  });

  test('promote-to-steer moves a queued item to the boundary; cancel removes; idle promote refused', () => {
    const { controller, events, setActive } = setup();
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'a', mode: 'queue' });
    controller.enqueue({ id: 'q2', threadId: 't', prompt: 'b', mode: 'queue' });
    expect(controller.promoteToSteer('t', 'q2')).toBe(true);
    expect(controller.items('t')).toMatchObject([
      { id: 'q2', mode: 'steer', status: 'steer_queued' },
      { id: 'q1', mode: 'queue', status: 'queued' },
    ]);
    expect(controller.cancel('t', 'q1')).toBe(true);
    expect(controller.cancel('t', 'q1')).toBe(false);
    expect(controller.atToolBoundary('t', { turnId: 'x' })).toBe('[Mid-stream steer 1]: b');
    setActive(false);
    controller.enqueue({ id: 'q3', threadId: 't', prompt: 'c', mode: 'queue' });
    expect(controller.promoteToSteer('t', 'q3')).toBe(false);
    expect(events.filter((e) => e.kind === 'turn_queued_updated').map((e) => e.reason)).toEqual([
      'enqueued',
      'enqueued',
      'promoted',
      'cancelled',
      'steered',
      'enqueued',
    ]);
  });

  test('un-injected steer notes requeue to the front at turn end; explicit stop clears all', () => {
    const { controller, dispatched, setActive } = setup();
    controller.enqueue({ id: 'q1', threadId: 't', prompt: 'later', mode: 'queue' });
    controller.enqueue({ id: 's1', threadId: 't', prompt: 'steer late', mode: 'steer' });
    controller.onTurnSettled('t', { turnId: 'turn-1', stopped: false });
    expect(dispatched).toEqual(['steer late']);
    expect(controller.items('t').map((i) => i.id)).toEqual(['q1']);
    controller.onTurnSettled('t', { stopped: true });
    expect(controller.items('t')).toEqual([]);
    // Steer on an idle thread is buffered as a queued follow-up instead.
    setActive(false);
    expect(controller.enqueue({ id: 's2', threadId: 't', prompt: 'x', mode: 'steer' }).mode).toBe(
      'queue',
    );
  });
});
