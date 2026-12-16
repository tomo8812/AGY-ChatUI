import { fromMarkdown } from 'mdast-util-from-markdown';
import { describe, expect, it } from 'vitest';
import type { MessageRecord } from '../../web/src/types.js';
import { formatAnswerCopy, makeChatExport } from '../../web/src/utils/chatExport.js';

const accountId = 'local-user';
const chatId = 'local-chat';
const maxBytes = 2 * 1024 * 1024;
const maxMessages = 5000;

function message(contentText: string, overrides: Partial<MessageRecord> = {}): MessageRecord {
  return {
    id: 'saved-message', userId: accountId, chatId, clientMessageId: null, role: 'user',
    contentText, thoughtsText: '', toolCalls: [], attachments: [], artifactIds: [],
    status: 'completed', runId: null, errorMessage: null, createdAt: 1, updatedAt: 1,
    ...overrides,
  };
}

describe('conversation export', () => {
  it.each([17, 65])('renders HTML and remote Markdown images only as literal text with a %i-character tilde run', runLength => {
    const delimiter = '~'.repeat(runLength);
    const payload = [
      '<img src="https://example.test/html.png">',
      '![remote](https://example.test/image.png)',
      '![remote reference][sample]',
      '[sample]: https://example.test/ref.png',
      delimiter + 'mermaid',
      'flowchart TD',
      delimiter,
      '<https://example.test/link>',
    ].join('\n');

    const result = makeChatExport([message(payload)], accountId, chatId)!;
    const tree = fromMarkdown(result.markdown);
    expect(tree.children.map(node => node.type)).toEqual(['heading', 'heading', 'code']);
    expect(tree.children[2]).toMatchObject({ type: 'code', lang: null, value: payload });
    if (runLength <= 64) expect(result.markdown).toContain('\n' + '~'.repeat(runLength + 1) + '\n');
    else expect(result.markdown).toContain('\n    <img src=');
    expect(result.count).toBe(1);
  });

  it('keeps only durable turns for this account and chat, and marks omitted pending content', () => {
    const eligible = [
      message('USER_BODY'),
      message('ANSWER_BODY', { id: 'assistant-1', role: 'assistant' }),
      message('PARTIAL_BODY', { id: 'assistant-2', role: 'assistant', status: 'cancelled' }),
    ];
    const excluded = [
      message('CROSS_CHAT', { chatId: 'other-chat', status: 'streaming' }),
      message('CROSS_ACCOUNT', { userId: 'other-user', status: 'queued' }),
      message('OPTIMISTIC_BODY', { id: 'optimistic-placeholder', status: 'queued' }),
      message('SYSTEM_BODY', { role: 'system', status: 'queued' }),
    ];
    const withForeign = makeChatExport([...eligible, ...excluded], accountId, chatId)!;
    expect(withForeign.count).toBe(3);
    expect(withForeign.omitted).toBe(false);
    expect(withForeign.markdown).toContain('## 回答（中断時点）');

    const withPending = makeChatExport([
      ...eligible, ...excluded,
      message('STREAMING_BODY', { id: 'streaming-1', role: 'assistant', status: 'streaming' }),
      message('QUEUED_BODY', { id: 'queued-1', status: 'queued' }),
    ], accountId, chatId)!;
    expect(withPending.count).toBe(3);
    expect(withPending.omitted).toBe(true);
    for (const rendered of [withPending.markdown, withPending.text]) {
      expect(rendered).toContain('USER_BODY');
      expect(rendered).toContain('ANSWER_BODY');
      expect(rendered).toContain('PARTIAL_BODY');
      expect(rendered).toContain('生成途中または送信待ちの発言は含めていません。');
      expect(rendered).not.toMatch(/CROSS_CHAT|CROSS_ACCOUNT|OPTIMISTIC_BODY|SYSTEM_BODY|STREAMING_BODY|QUEUED_BODY/);
    }
  });

  it('uses the final-answer boundary, collapses Rich UI and includes attachment counts without metadata', () => {
    const commentary = 'PRIVATE_PROGRESS\n';
    const answer = 'ANSWER_START\n\n<ui:stat label="PRIVATE_WIDGET" value={3} />\n\nANSWER_END';
    const activeTool = {
      toolCallId: 'tool-1', title: 'PRIVATE_TOOL', status: 'completed',
      contentText: 'PRIVATE_TOOL_BODY', rawInput: 'PRIVATE_TOOL_INPUT', rawOutput: 'PRIVATE_TOOL_OUTPUT',
      approvalContent: [{ type: 'text', text: 'PRIVATE_APPROVAL' }] as const,
    };
    const attachment = {
      artifactId: 'PRIVATE_ARTIFACT', filename: 'PRIVATE_FILENAME.png', mimeType: 'image/png',
      sizeBytes: 99, relPath: 'PRIVATE_PATH/secret.png', previewKind: 'image',
    } as const;
    const result = makeChatExport([
      message(commentary + answer, {
        role: 'assistant', thoughtsText: 'PRIVATE_THOUGHT', activity: [
          { kind: 'thoughts', offset: 0 }, { kind: 'content', offset: 0 },
          { kind: 'tool', toolCallId: activeTool.toolCallId },
          { kind: 'content', offset: commentary.length }, { kind: 'answer_end' },
        ],
        toolCalls: [{ ...activeTool, approvalContent: [...activeTool.approvalContent] }],
        sessionMessages: [{ messageId: 'PRIVATE_SESSION_ID', contentText: 'PRIVATE_SESSION', done: true, updatedAt: 1 }],
        artifactIds: [attachment.artifactId], errorMessage: 'PRIVATE_ERROR',
      }),
      message('', { id: 'attachment-1', attachments: [attachment, { ...attachment, artifactId: 'PRIVATE_SECOND_ARTIFACT' }] }),
    ], accountId, chatId)!;

    expect(result.count).toBe(2);
    for (const rendered of [result.markdown, result.text]) {
      expect(rendered).toMatch(/ANSWER_START\s+［インタラクティブUI］\s+ANSWER_END/);
      expect(rendered).toContain('［添付：2件（ファイルは含まない）］');
      expect(rendered).not.toMatch(/PRIVATE_|<ui:|image\/png/);
    }
  });

  it('enforces exact message and UTF-8 output size limits', () => {
    const messages = Array.from({ length: maxMessages }, (_, i) => message('x', { id: 'saved-' + i }));
    expect(makeChatExport(messages, accountId, chatId)?.count).toBe(maxMessages);
    expect(makeChatExport([...messages, message('over count')], accountId, chatId)).toBeNull();

    const seed = makeChatExport([message('x')], accountId, chatId)!;
    const overhead = Buffer.byteLength(seed.markdown, 'utf8') - 1;
    const largestAscii = 'x'.repeat(maxBytes - overhead);
    const atLimit = makeChatExport([message(largestAscii)], accountId, chatId);
    expect(atLimit).not.toBeNull();
    expect(Buffer.byteLength(atLimit!.markdown, 'utf8')).toBe(maxBytes);
    expect(makeChatExport([message(largestAscii + 'x')], accountId, chatId)).toBeNull();
    expect(makeChatExport([message('の'.repeat(Math.floor((maxBytes - overhead) / 3) + 1))], accountId, chatId)).toBeNull();
  });
});

describe('answer copy formatting', () => {
  it('preserves quoted examples while omitting incomplete UI and collapsing valid charts', () => {
    const sample = '冒頭\n\n~~~text\n<ui:stat label="literal" />\n~~~';
    const chart = '<ui:chart chartType="bar" streamKey="copy-example" series={[{key:"s",label:"値",data:[20]}]} />';
    const draft = '<ui:chart chartType="bar" streamKey="incomplete-example"\n  series={[{key:"s",data:[20';
    const formatted = formatAnswerCopy(sample + '\n\n' + chart + '\n\n末尾\n\n' + draft);
    expect(formatted).toContain(sample);
    expect(formatted).toContain('［グラフ］');
    expect(formatted).toContain('末尾');
    expect(formatted).not.toMatch(/streamKey|series=/);
    expect(formatAnswerCopy('途中の文章\n\n<u', true)).toBe('途中の文章');
  });

  it('copies prose and a single chart marker for each completed line sequence, not its source or partial revision', () => {
    const first = '<ui:chart chartType="line" streamKey="trend" series={[{key:"rate",label:"応答率",data:[71,82]}]} />';
    const next = first.replace('[71,82]', '[71,82,95]');
    for (const streaming of [true, false]) {
      const copy = formatAnswerCopy(['まとめ', first, '追記本文', next, next.slice(0, -5)].join('\n\n'), streaming);
      expect(copy).toMatch(/^まとめ\s+［グラフ］\s+追記本文$/u);
    }
  });
});
