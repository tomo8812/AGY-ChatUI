import { strToU8, zip } from 'fflate';

type Turn = { label: string; body: string };

// Escape XML text including control characters which XML 1.0 cannot carry.
function xmlText(value: string): string {
  return value.replace(/[&<>\u0000-\u0008\u000B\u000C\u000E-\u001F\uD800-\uDFFF\uFFFE\uFFFF]/gu,
    char => char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : '\ufffd');
}

function paragraph(line: string, bold = false): string {
  const runs = line.split('\t').map(chunk => `<w:t xml:space="preserve">${xmlText(chunk)}</w:t>`).join('<w:tab/>');
  return `<w:p><w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}${runs}</w:r></w:p>`;
}

/** A local Word file of text paragraphs only. No external relationships,
 * macros, hyperlinks, media or inferred document/author metadata. */
export function makeConversationDocx(turns: readonly Turn[], omitted: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const body: string[] = [];
  let units = 0;
  const add = (line: string, bold = false) => {
    if (body.length >= 10_000) throw Error('Word export exceeds the paragraph limit');
    // Charge escape expansion before splitting tabs or constructing the XML.
    // A megabyte of tab markers must not allocate tens of MB merely to reject.
    let expanded = line.length + 112;
    for (const hit of line.matchAll(/[\t&<>]/g)) {
      expanded += hit[0] === '\t' ? 45 : hit[0] === '&' ? 4 : 3;
      if (units + expanded > 10 * 1024 * 1024) throw Error('Word export exceeds the XML limit');
    }
    if (units + expanded > 10 * 1024 * 1024) throw Error('Word export exceeds the XML limit');
    const fragment = paragraph(line, bold);
    units += fragment.length;
    body.push(fragment);
  };
  add('会話の本文', true);
  for (const turn of turns) {
    add(turn.label, true);
    let from = 0;
    for (const hit of turn.body.matchAll(/\n/g)) {
      add(turn.body.slice(from, hit.index));
      from = hit.index + 1;
    }
    add(turn.body.slice(from));
  }
  if (omitted) add('生成途中または送信待ちの発言は含めていません。');
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return new Promise((resolve, reject) => zip({
    '[Content_Types].xml': strToU8(declaration +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>'),
    '_rels/.rels': strToU8(declaration +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>'),
    'word/document.xml': strToU8(declaration +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body.join('') + '</w:body></w:document>'),
  }, { level: 1 }, (error, bytes) => {
    if (error) reject(error);
    else resolve(new Uint8Array(bytes));
  }));
}
