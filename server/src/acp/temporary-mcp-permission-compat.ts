import type { RequestPermissionResponse } from '@agentclientprotocol/sdk';
import type { PermissionOptionItem, ToolCallItem } from '../types.js';
import { getAgyPermissionRules } from './profile-settings.js';

// Temporary workaround for agy ACP ignoring native MCP permission rules.
// Upstream: https://github.com/google-antigravity/antigravity-cli/issues/1966
// Remove this module and its single call site when upstream is fixed.
// The existing settings.json is the only policy source; never persist a decision here.
const exactName = /^[A-Za-z0-9_.-]+$/;

function identifyMcpTool(
  call: ToolCallItem,
  registeredNames: readonly string[]
): { server: string; tool: string } | null {
  const name = call.name;
  if (!name || call.toolCallId.startsWith('interaction_')) return null;
  const names = new Set(registeredNames);
  if (name === 'call_mcp_tool') {
    const raw = call.rawInput;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const input = raw as Record<string, unknown>;
    const unique = (values: unknown[]): string | undefined => {
      const present = values.filter((v) => v !== undefined);
      if (!present.length || present.some((v) => typeof v !== 'string' || v !== present[0])) return undefined;
      return present[0] as string;
    };
    const server = unique([input.ServerName, input.serverName, input.mcpServer]);
    const tool = unique([input.ToolName, input.toolName, input.mcpTool]);
    return server && tool && names.has(server) && exactName.test(server) && exactName.test(tool)
      ? { server, tool } : null;
  }

  // Eager MCP names identify the tool, not its argument payload. Never infer
  // server/tool identity from the title or from arguments of other tools.
  const matches = new Map<string, { server: string; tool: string }>();
  for (const server of names) {
    if (!exactName.test(server)) continue;
    for (const prefix of [`mcp_${server}_`, `mcp__${server}__`]) {
      if (!name.startsWith(prefix)) continue;
      const tool = name.slice(prefix.length);
      if (exactName.test(tool)) matches.set(`${server}/${tool}`, { server, tool });
    }
  }
  return matches.size === 1 ? [...matches.values()][0]! : null;
}

export function temporaryMcpPermissionResponse(
  profileDir: string,
  toolCall: ToolCallItem,
  options: readonly PermissionOptionItem[],
  registeredNames: readonly string[]
): RequestPermissionResponse | null {
  if (process.env.AGY_MCP_PERMISSION_COMPAT === '0') return null;
  const target = identifyMcpTool(toolCall, registeredNames);
  if (!target) return null;
  const allow = options.filter((o) => o.kind === 'allow_once');
  const reject = options.filter((o) => o.kind === 'reject_once');
  if (allow.length !== 1 || reject.length !== 1 ||
      !allow[0]!.optionId || !reject[0]!.optionId ||
      options.filter((o) => o.optionId === allow[0]!.optionId).length !== 1 ||
      options.filter((o) => o.optionId === reject[0]!.optionId).length !== 1) return null;

  try {
    const rules = getAgyPermissionRules(profileDir, { strict: true });
    const matches = (entries: string[]) => entries.some((rule) =>
      rule === 'mcp(*)' ||
      rule === `mcp(${target.server}/*)` ||
      rule === `mcp(${target.server}/${target.tool})`
    );
    // Unknown MCP rule syntax may express a higher-priority restriction.
    // Do not auto-approve when the policy is not understood.
    const supported = /^mcp\((?:\*|[A-Za-z0-9_.-]+\/(?:\*|[A-Za-z0-9_.-]+))\)$/;
    const uncertain = [...rules.deny, ...rules.ask].some(
      (rule) => /^mcp\s*\(/.test(rule) && !supported.test(rule)
    );
    const selected = matches(rules.deny) ? reject[0] :
      uncertain || matches(rules.ask) ? undefined :
      matches(rules.allow) ? allow[0] : undefined;
    return selected ? { outcome: { outcome: 'selected', optionId: selected.optionId } } : null;
  } catch {
    // Missing/unreadable/invalid settings: use the unchanged approval flow.
    return null;
  }
}
