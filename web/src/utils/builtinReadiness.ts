const READINESS_ERROR_CODES = new Set([
  'ACP_STARTUP_UNAVAILABLE',
  'BUILTIN_MCP_STARTUP_FAILED',
  'BUILTIN_SKILLS_UNAVAILABLE',
  'BUILTIN_RULES_UNAVAILABLE',
]);

export function isBuiltinReadinessCode(code: unknown): code is string {
  return typeof code === 'string' && READINESS_ERROR_CODES.has(code);
}
