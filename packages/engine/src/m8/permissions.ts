import type { PermissionPreset } from '@usagii/shared';

export type PermissionRequestKind = 'read' | 'edit' | 'shell';

export interface PermissionEvaluationInput {
  readonly preset: PermissionPreset;
  readonly requestKind: PermissionRequestKind;
  readonly inGrantedScope: boolean;
  readonly approvalStale: boolean;
  readonly isOpaqueCli: boolean;
}

export interface PermissionEvaluationResult {
  readonly decision: 'allow' | 'ask' | 'deny';
  readonly reason: string;
}

/** Evaluates read/edit/shell requests consistently across all four permission presets (M8 exit check). */
export function evaluatePermissionPreset(
  input: PermissionEvaluationInput,
): PermissionEvaluationResult {
  if (input.approvalStale) {
    return { decision: 'deny', reason: 'stale_approval' };
  }
  if (!input.inGrantedScope) {
    return { decision: 'deny', reason: 'outside_granted_scope' };
  }
  if (input.isOpaqueCli && input.requestKind !== 'read') {
    return { decision: 'ask', reason: 'opaque_cli_requires_ask' };
  }

  switch (input.preset) {
    case 'read_only':
      return input.requestKind === 'read'
        ? { decision: 'allow', reason: 'read_allowed' }
        : { decision: 'deny', reason: 'read_only_preset' };
    case 'ask':
      return input.requestKind === 'read'
        ? { decision: 'allow', reason: 'read_allowed' }
        : { decision: 'ask', reason: 'ask_preset_confirmation' };
    case 'allow_scoped':
    case 'full_access':
      return { decision: 'allow', reason: `${input.preset}_in_scope` };
  }
}
