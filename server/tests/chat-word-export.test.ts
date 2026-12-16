import { createRequire } from 'node:module';
import { strFromU8, unzipSync, zip } from 'fflate';
import { expect, it, vi } from 'vitest';
import { makeConversationDocx } from '../../web/src/utils/chatWordExport.js';

vi.mock('fflate', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fflate')>();
  return { ...actual, zip: vi.fn(actual.zip) };
});

const requireWeb = createRequire(new URL('../../web/package.json', import.meta.url));
const { extractRawText } = requireWeb('mammoth') as {
  extractRawText(input: { buffer: Buffer }): Promise<{ value: string; messages: unknown[] }>;
};

it('writes three DOCX parts and round-trips visible text without active content', async () => {
  const literal = '<w:fldSimple w:instr="INCLUDEPICTURE https://outside.invalid/file.png"/> & >';
  const text = '  日本語と絵文字 🧾\tタブと空白  ';
  const invalid = '\u0000\u000B\u001F\uD800\uFFFE\uFFFF';
  const bytes = await makeConversationDocx([
    { label: 'ユーザー', body: text + '\n\n' + literal },
    { label: '回答（中断時点）', body: '回答 ' + invalid },
  ], true);
  const parts = unzipSync(bytes);
  expect(Object.keys(parts).sort()).toEqual(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']);
  const types = strFromU8(parts['[Content_Types].xml']!);
  expect(types).toContain('PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"');
  const rels = strFromU8(parts['_rels/.rels']!);
  expect(rels.match(/<Relationship\b/g)).toHaveLength(1);
  expect(rels).toContain('Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"');
  expect(rels).not.toMatch(/TargetMode\s*=|outside\.invalid/);
  const xml = strFromU8(parts['word/document.xml']!);
  expect(xml).toContain('<w:t xml:space="preserve">  日本語と絵文字 🧾</w:t><w:tab/>');
  expect(xml).toContain('&lt;w:fldSimple w:instr="INCLUDEPICTURE https://outside.invalid/file.png"/&gt; &amp; &gt;');
  expect(xml).not.toMatch(/<w:(?:hyperlink|fldSimple|instrText|object|drawing)\b|<!DOCTYPE/);
  expect(xml).not.toContain(invalid);
  const decoded = await extractRawText({ buffer: Buffer.from(bytes) });
  expect(decoded.messages).toEqual([]);
  expect(decoded.value).toBe([
    '会話の本文', 'ユーザー', text, '', literal, '回答（中断時点）', '回答 ' + '\ufffd'.repeat(6),
    '生成途中または送信待ちの発言は含めていません。', '',
  ].join('\n\n'));
});

it('rejects paragraph and escaped-XML limits before invoking ZIP compression', () => {
  vi.mocked(zip).mockClear();
  expect(() => makeConversationDocx([{ label: 'ユーザー', body: '短い行\n'.repeat(10_000) }], false))
    .toThrow(/paragraph limit/);
  expect(() => makeConversationDocx([{ label: 'ユーザー', body: '&'.repeat(2 * 1024 * 1024) }], false))
    .toThrow(/XML limit/);
  expect(zip).not.toHaveBeenCalled();
});
