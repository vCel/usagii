import type { BlockEnvelope, PluginBlockKind, PluginManifestRecord } from '@usagii/shared';

const KNOWN_BLOCK_KINDS = new Set<PluginBlockKind>([
  'form',
  'table',
  'task_list',
  'diff',
  'approval',
  'vault_request',
  'constrained_preview',
]);

const UNSAFE_MARKUP_RE = /<\s*script|javascript:|on[a-z]+\s*=|<\s*iframe/i;

export class PluginBlockError extends Error {
  readonly code: string;

  constructor(code: string, message = code) {
    super(message);
    this.name = 'PluginBlockError';
    this.code = code;
  }
}

/**
 * Validates declarative block envelopes, blocks plugins from rendering trusted approval/vault
 * chrome or active script markup, and downgrades unknown block kinds/versions to read-only text.
 */
export function validateAndNormalizeBlock(block: BlockEnvelope): BlockEnvelope {
  if (
    block.trustedOrigin === 'plugin' &&
    (block.kind === 'approval' || block.kind === 'vault_request')
  ) {
    throw new PluginBlockError('trusted_chrome_reserved');
  }

  for (const value of Object.values(block.displayData)) {
    if (typeof value === 'string' && UNSAFE_MARKUP_RE.test(value)) {
      throw new PluginBlockError('unsafe_block_markup');
    }
  }

  const isKnownKind = KNOWN_BLOCK_KINDS.has(block.kind as PluginBlockKind);
  if (block.version !== 1 || !isKnownKind) {
    const fallbackEntries = Object.entries(block.displayData)
      .map(([k, v]) => `${k}=${String(v)}`)
      .join(', ');
    return {
      ...block,
      allowedActions: [],
      fallbackReadOnly: true,
      fallbackText:
        block.fallbackText ??
        `[read-only fallback: ${block.kind}@v${String(block.version)}] ${fallbackEntries}`.slice(
          0,
          512,
        ),
    };
  }

  return block;
}

export function evaluateBlockAction(input: {
  readonly plugin: PluginManifestRecord | null;
  readonly block: BlockEnvelope | null;
  readonly actionId: string;
  readonly expectedRevision: number;
}): {
  readonly allowed: boolean;
  readonly blocker: string | null;
  readonly nextBlock: BlockEnvelope | null;
} {
  const { plugin, block, actionId, expectedRevision } = input;
  if (!plugin || !plugin.active) {
    return { allowed: false, blocker: 'plugin_revoked', nextBlock: block };
  }
  if (!block) {
    return { allowed: false, blocker: 'block_not_found', nextBlock: null };
  }
  if (block.fallbackReadOnly) {
    return { allowed: false, blocker: 'block_readonly_fallback', nextBlock: block };
  }
  if (block.expectedRevision !== expectedRevision) {
    return { allowed: false, blocker: 'stale_revision', nextBlock: block };
  }
  if (!block.allowedActions.includes(actionId)) {
    return { allowed: false, blocker: 'action_not_allowed', nextBlock: block };
  }
  if (!plugin.declarativeOnly && !plugin.sandboxedHostAvailable) {
    return { allowed: false, blocker: 'sandbox_unavailable', nextBlock: block };
  }
  return {
    allowed: true,
    blocker: null,
    nextBlock: {
      ...block,
      expectedRevision: block.expectedRevision + 1,
    },
  };
}
