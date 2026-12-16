import { splitMarkdownWithDeclarativeUi } from '../../../shared/rich-declarative-parser';
import type { MessageRecord } from '../types';
import { getMessageActivity } from './messageActivity';

const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_MESSAGES = 5000;

export function formatAnswerCopy(text: string, isStreaming = false): string {
  const parts = splitMarkdownWithDeclarativeUi(text, { isStreaming });
  if (parts.every(part => part.kind === 'markdown')) return text;
  return parts.map(part => {
    if (part.kind === 'markdown') return part.text;
    if (part.kind === 'ui') return part.chartRevisions ? '\n\n［グラフ］\n\n' : '\n\n［インタラクティブUI］\n\n';
    return '';
  }).join('').trim();
}

type ChatExport = { count: number; markdown: string; text: string; omitted: boolean; turns: Array<{label:string;body:string}> };

/** Never make links, image embeds, raw HTML, or UI syntax active by exporting a transcript. */
function asLiteralBlock(body: string): string {
  let longest = 2;
  for (const run of body.matchAll(/~{3,}/g)) longest = Math.max(longest, run[0].length);
  // Prefer indentation if a huge run of tilde characters would bloat the fence.
  if (longest > 64) return body.replace(/^/gm, '    ');
  const fence = '~'.repeat(longest + 1);
  return `${fence}\n${body}\n${fence}`;
}

export function makeChatExport(messages: readonly MessageRecord[], accountId: string, chatId: string): ChatExport | null {
  if (messages.length > MAX_MESSAGES) return null;
  const markdown = ['# 会話の本文'], text = ['会話の本文'];
  const turns: ChatExport['turns'] = [];
  let characters = 0, omitted = false;
  for (const message of messages) {
    if (message.userId !== accountId || message.chatId !== chatId || message.id.startsWith('optimistic-')) continue;
    if (message.role === 'system') continue;
    if (message.status === 'queued' || message.status === 'streaming') {
      omitted = true;
      continue;
    }
    characters += message.contentText.length;
    if (characters > MAX_OUTPUT_BYTES) return null;
    const raw = message.role === 'user' ? message.contentText : formatAnswerCopy(getMessageActivity(message).answer);
    const clean = raw.replace(/\r\n?/g, '\n').trim();
    const attached = message.attachments.length ? `［添付：${message.attachments.length}件（ファイルは含まない）］` : '';
    const body = [clean, attached].filter(Boolean).join('\n\n');
    if (!body) continue;
    const partial = message.status === 'cancelled' ? '（中断時点）' : message.status === 'error' ? '（エラー時点）' : '';
    const label = (message.role === 'user' ? 'ユーザー' : '回答') + partial;
    text.push(label + '\n' + body);
    markdown.push('## ' + label + '\n\n' + asLiteralBlock(body));
    turns.push({ label, body });
  }
  if (omitted) {
    const note = '生成途中または送信待ちの発言は含めていません。';
    markdown.push(note);
    text.push(note);
  }
  const exported = markdown.join('\n\n') + '\n';
  if (new TextEncoder().encode(exported).byteLength > MAX_OUTPUT_BYTES) return null;
  return { markdown: exported, text: text.join('\n\n') + '\n', count: turns.length, omitted, turns };
}
