export type BuiltinReadinessCode =
  | 'BUILTIN_SKILLS_UNAVAILABLE'
  | 'BUILTIN_RULES_UNAVAILABLE'
  | 'BUILTIN_MCP_STARTUP_FAILED'
  | 'ACP_STARTUP_UNAVAILABLE';

/** Failure assembling ChatUI's inputs, not a failure reported by the native turn. */
export class BuiltinReadinessError extends Error {
  constructor(public readonly code: BuiltinReadinessCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'BuiltinReadinessError';
  }
}

export function builtinReadinessPayload(error: unknown): { code: BuiltinReadinessCode; message: string } | null {
  return error instanceof BuiltinReadinessError ? { code: error.code, message: error.message } : null;
}
