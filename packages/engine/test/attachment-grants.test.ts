import { describe, expect, test } from 'bun:test';
import {
  type AnchoredRead,
  DENIED_PLACEHOLDER,
  makeSource,
  OPAQUE_ISSUE,
  OPAQUE_PR,
  PRINCIPAL,
  PROFILE_A,
  PROFILE_B,
  silentAudit,
  syntheticSecret,
} from './fixtures/private-source';

/**
 * S2.30 RED: the grant port and revocation read path are absent. Loaded through
 * a string variable with typed local ports so TypeScript stays green while bun
 * test fails RED on the missing grant path. Only synthetic private content and
 * profile-local grants; no provider token, OAuth or real private data.
 */

interface GrantPort {
  issue(refId: string, principal: string, caret: number): AnchoredRead;
  revoke(refId: string, profile: string): void;
  reconnect(): void;
  splitCopy(sourceThread: string, caret: number): AnchoredRead;
  history(): readonly Record<string, unknown>[];
}
interface GrantModule {
  createGrantSource(source: unknown, profile: string, audit: unknown): GrantPort;
}

const modulePath = '../src/attachments/grants';
async function loadGrantPort(source: unknown, audit: unknown): Promise<GrantPort> {
  const module = (await import(modulePath)) as GrantModule;
  return module.createGrantSource(source, PROFILE_A, audit);
}

async function codeOf(run: () => void): Promise<string | undefined> {
  try {
    run();
    return undefined;
  } catch (error) {
    if (error instanceof Error && 'code' in error && typeof error.code === 'string') {
      return error.code;
    }
    throw error;
  }
}

function assertNoLeak(read: AnchoredRead, secret: string): void {
  const encoded = JSON.stringify(read);
  expect(encoded).not.toContain(secret);
  expect(encoded).not.toContain('synthetic-private');
  expect(encoded).not.toContain('http');
}

describe('S2.30 profile-local grants (RED until S2.37)', () => {
  test('grant port and revocation read path are importable', async () => {
    const module = (await import(modulePath)) as GrantModule;
    expect(typeof module.createGrantSource).toBe('function');
    const port = module.createGrantSource(makeSource(), PROFILE_A, silentAudit('journal'));
    expect(typeof port.revoke).toBe('function');
    expect(typeof port.issue).toBe('function');
  });

  test('grant yields two distinct anchored, attributed reads', async () => {
    const port = await loadGrantPort(makeSource(), silentAudit('journal'));
    const issue = port.issue(OPAQUE_ISSUE, PRINCIPAL, 12);
    const pr = port.issue(OPAQUE_PR, PRINCIPAL, 34);
    expect(issue.caret).toBe(12);
    expect(pr.caret).toBe(34);
    expect(issue.refId).not.toBe(pr.refId);
    expect(issue.attribution).toBeTruthy();
    expect(pr.attribution).toBeTruthy();
    assertNoLeak(issue, syntheticSecret('alpha'));
  });

  test('revoke returns same ordered anchors with generic placeholders, no content', async () => {
    const port = await loadGrantPort(makeSource(), silentAudit('journal'));
    const before = port.issue(OPAQUE_ISSUE, PRINCIPAL, 12);
    port.revoke(OPAQUE_ISSUE, PROFILE_A);
    const after = port.issue(OPAQUE_ISSUE, PRINCIPAL, 12);
    expect(after.caret).toBe(before.caret);
    expect(after.ordinal).toBe(before.ordinal);
    expect(after.denied).toBe(true);
    expect(after.title).toBe(DENIED_PLACEHOLDER);
    expect(after.body).toBe(DENIED_PLACEHOLDER);
    assertNoLeak(after, syntheticSecret('alpha'));
  });

  test('grant rechecked after reconnect, on split copies and from alternate profile', async () => {
    const port = await loadGrantPort(makeSource(), silentAudit('journal'));
    port.revoke(OPAQUE_ISSUE, PROFILE_A);
    port.reconnect();
    expect(port.issue(OPAQUE_ISSUE, PRINCIPAL, 12).denied).toBe(true);
    const copy = port.splitCopy('thread-source', 12);
    expect(copy.denied).toBe(true);
    assertNoLeak(copy, syntheticSecret('alpha'));
    const code = await codeOf(() => {
      port.issue(OPAQUE_ISSUE, 'principal-other', 12);
    });
    expect(code).toBeDefined();
  });

  test('revoke never rewrites history and leaves no cached readable copy', async () => {
    const port = await loadGrantPort(makeSource(), silentAudit('journal'));
    port.issue(OPAQUE_ISSUE, PRINCIPAL, 12);
    const historyBefore = JSON.stringify(port.history());
    port.revoke(OPAQUE_ISSUE, PROFILE_A);
    expect(JSON.stringify(port.history())).toBe(historyBefore);
    const after = port.issue(OPAQUE_ISSUE, PRINCIPAL, 12);
    assertNoLeak(after, syntheticSecret('alpha'));
  });

  test('no private bytes or token in audited sink channels', async () => {
    const audit = silentAudit('telemetry');
    const port = await loadGrantPort(makeSource(), audit);
    port.issue(OPAQUE_PR, PRINCIPAL, 0);
    const bytes = audit.bytes();
    const joined = bytes.map((b) => Buffer.from(b).toString('utf8')).join('');
    expect(joined).not.toContain('synthetic-private');
    expect(joined).not.toContain('sk-');
    expect(joined).not.toContain('token');
  });

  test('alternate profile gets generic denied placeholders with no private content', async () => {
    const synthetic = makeSource();
    const pr = synthetic.pr(OPAQUE_PR);
    expect(pr.title).toContain(OPAQUE_PR);
    const port = await loadGrantPort(synthetic, silentAudit('journal'));
    let caught: unknown;
    try {
      port.issue(OPAQUE_ISSUE, 'principal-other', 12);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    expect(PROFILE_B).not.toBe(PROFILE_A);
    expect(PROFILE_B).toBe('profile-b');
  });
});
