import type { InitializeResponse } from '@agentclientprotocol/sdk';

type SessionInstructions =
  | { _meta: { antigravity: { systemPrompt: { append: string } } } }
  | { systemPrompt: { mode: 'append'; content: Array<{ type: 'text'; text: string }> } };

export function buildSessionInstructions(
  capabilities: InitializeResponse['agentCapabilities'],
  instructions: string
): SessionInstructions | null {
  const antigravity = capabilities?._meta?.antigravity as { systemPrompt?: { append?: unknown } } | undefined;

  // agy acp 1.6.2 advertises and accepts append through its ACP extension.
  if (antigravity?.systemPrompt?.append === true) {
    return { _meta: { antigravity: { systemPrompt: { append: instructions } } } };
  }
  if (capabilities?.sessionCapabilities?.systemPrompt) {
    return { systemPrompt: { mode: 'append', content: [{ type: 'text', text: instructions }] } };
  }
  return null;
}
