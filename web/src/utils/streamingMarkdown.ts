// Only the unfinished trailing table candidate is deferred, and only during
// streaming. Completed Markdown and ordinary prose are never rewritten.
export function deferStreamingTableTail(markdown: string): string {
  const lines = markdown.split(/\r?\n/);
  const insideFence = (before: number) => {
    let fence: { character: string; length: number } | undefined;
    for (let index = 0; index < before; index++) {
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[index]);
      if (!marker) continue;
      const run = marker[1];
      if (fence) {
        if (run[0] === fence.character && run.length >= fence.length && !marker[2].trim()) fence = undefined;
      } else if (run[0] === '~' || !marker[2].includes('`')) {
        fence = { character: run[0], length: run.length };
      }
    }
    return Boolean(fence);
  };
  const sliceBeforeLine = (line: number) => {
    let start = 0;
    for (let index = 0; index < line; index++) start = markdown.indexOf('\n', start) + 1;
    return markdown.slice(0, start);
  };
  const potentialHeaderIndex = lines.length - (lines.at(-1) === '' ? 2 : 1);
  if (potentialHeaderIndex >= 0 &&
      (potentialHeaderIndex === 0 || !lines[potentialHeaderIndex - 1].trim()) &&
      /^ {0,3}\|/.test(lines[potentialHeaderIndex]) && !insideFence(potentialHeaderIndex)) {
    return sliceBeforeLine(potentialHeaderIndex);
  }

  const delimiterIndex = lines.length - 1;
  if (delimiterIndex < 1) return markdown;
  const header = lines[delimiterIndex - 1];
  const delimiter = lines[delimiterIndex];
  if (!/^ {0,3}\|/.test(header) || !/^ {0,3}\|[\t :|\-]+$/.test(delimiter) ||
    !/[:-]/.test(delimiter) || insideFence(delimiterIndex - 1)) return markdown;

  const cells = (line: string) => {
    const content = line.trim().slice(1);
    const result: string[] = [];
    let cell = '';
    let escaped = false;
    for (const char of content) {
      if (char === '|' && !escaped) {
        result.push(cell.trim());
        cell = '';
      } else {
        cell += char;
      }
      escaped = char === '\\' && !escaped;
    }
    result.push(cell.trim());
    return result;
  };
  const headerCells = cells(header);
  if (headerCells.at(-1) === '') headerCells.pop();
  if (headerCells.length < 2 || headerCells.some((cell) => !cell)) return markdown;

  const delimiterCells = cells(delimiter);
  const unfinished = delimiterCells.pop()!;
  const fullCell = /^:?-+:?$/;
  if (delimiterCells.some((cell) => !fullCell.test(cell))) return markdown;
  if (delimiterCells.length === headerCells.length && !unfinished) return markdown;
  if (delimiterCells.length >= headerCells.length || !/^:?(?:-+:?)?$/.test(unfinished)) return markdown;
  if (delimiterCells.length + 1 === headerCells.length && fullCell.test(unfinished)) return markdown;

  const headerStart = markdown.lastIndexOf('\n', markdown.lastIndexOf('\n') - 1) + 1;
  return markdown.slice(0, headerStart);
}
