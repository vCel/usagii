export interface DiagnosticsEnv {
  readonly DEV?: boolean;
  /** @deprecated Legacy installer flag; intentionally ignored. Diagnostics is dev-only. */
  readonly VITE_USAGII_DIAGNOSTICS?: string;
}

/** Diagnostics is development-only; public builds never expose it. */
export function shouldShowDiagnostics(env: DiagnosticsEnv): boolean {
  return env.DEV === true;
}
