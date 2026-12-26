import clsx from "clsx";
import { Fragment, type ReactNode } from "react";
import { webUrl } from "../../shared/url";
import { names as linkNames, linkStyles } from "../Link/link.styles";
import { markdownStyles, names } from "./markdown.styles";

import {fromMarkdown} from "mdast-util-from-markdown";
import {gfmStrikethrough} from "micromark-extension-gfm-strikethrough";
import {gfmStrikethroughFromMarkdown} from "mdast-util-gfm-strikethrough";
import {math} from "micromark-extension-math";
import {mathFromMarkdown} from "mdast-util-math";
import {markdownAttentionExtension} from "../../../../../../shared/markdown-attention";
import {MathBlock} from "../Math/Math";

// Parse phrasing content using the same CommonMark syntax as the surrounding
// answer. A component string is not itself a Markdown document: preserve
// leading/trailing spaces, plain list/heading characters and line breaks.
const phrasingOptions={extensions:[gfmStrikethrough({singleTilde:false}),math(),markdownAttentionExtension],mdastExtensions:[gfmStrikethroughFromMarkdown(),mathFromMarkdown()]};
function inlineLine(text:string,key:string):ReactNode {
  if(!text.trim())return text;
  const prefix="\uE000 ",suffix=" \uE001",source=prefix+text+suffix;
  const tree=fromMarkdown(source,phrasingOptions);
  const paragraph=tree.children[0];
  if(tree.children.length!==1||paragraph?.type!=="paragraph")return text;
  const children=paragraph.children;
  const first=children[0],last=children.at(-1);
  if(first?.type!=="text"||last?.type!=="text"||!first.value.startsWith(prefix)||!last.value.endsWith(suffix))return text;
  first.value=first.value.slice(prefix.length);
  last.value=last.value.slice(0,-suffix.length);
  type Phrasing=(typeof children)[number];
  function render(node:Phrasing,k:string):ReactNode {
    const nested=(nodes:Phrasing[])=>nodes.map((child,i)=>render(child,`${k}-${i}`));
    switch(node.type){
      case "text":return node.value;
      case "inlineCode":return <code key={k} className={clsx(markdownStyles.code,names.code)}>{node.value}</code>;
      case "strong":return <strong key={k} className={clsx(markdownStyles.strong,names.strong)}>{nested(node.children)}</strong>;
      case "emphasis":return <em key={k}>{nested(node.children)}</em>;
      case "delete":return <s key={k}>{nested(node.children)}</s>;
      case "inlineMath":return <MathBlock key={k} tex={node.value} inline/>;
      case "link":{
        const href=webUrl(node.url);
        return href?<a key={k} className={clsx(linkStyles.root,linkNames.root)} href={href} target="_blank" rel="noopener noreferrer">{nested(node.children)}</a>:<Fragment key={k}>{nested(node.children)}</Fragment>;
      }
      // Never turn raw HTML, references or images into executable DOM here.
      default:{const a=node.position?.start.offset,b=node.position?.end.offset;return typeof a==="number"&&typeof b==="number"?source.slice(a,b):"";}
    }
  }
  return children.map((child,i)=>render(child,`${key}-${i}`));
}
export function inline(text:string,key="i"):ReactNode {
  const lines=text.split(/(\r\n|\r|\n)/);
  return lines.length===1?inlineLine(text,key):lines.map((line,i)=>i%2?line:<Fragment key={`${key}-${i}`}>{inlineLine(line,`${key}-${i}`)}</Fragment>);
}

type Block =
  | { kind: "p" | "quote"; text: string }
  | { kind: "h"; level: number; text: string }
  | { kind: "list"; ordered: boolean; start: number; items: string[] }
  | { kind: "code" | "math"; text: string }
  | { kind: "hr" }
  | { kind: "table"; head: string[]; rows: string[][] };

const LIST_ITEM = /^\s{0,3}([-*+]|(\d+)[.)])\s+(.*)$/;
const cells = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split("|")
    .map((c) => c.trim());

function blocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*\$\$\s*$/.test(line)) {
      let end=i+1;while(end<lines.length&&!/^\s*\$\$\s*$/.test(lines[end]))end++;
      if(end<lines.length){out.push({kind:"math",text:lines.slice(i+1,end).join("\n")});i=end+1;continue;}
    }
    if (/^\s*```/.test(line)) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]); i++) body.push(lines[i]);
      out.push({ kind: "code", text: body.join("\n") });
      i++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      out.push({ kind: "h", level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push({ kind: "hr" });
      i++;
      continue;
    }
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(lines[i + 1])
    ) {
      const head = cells(line);
      const rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes("|") && lines[i].trim(); i++)
        rows.push(cells(lines[i]));
      out.push({ kind: "table", head, rows });
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); i++)
        body.push(lines[i].replace(/^\s*>\s?/, ""));
      out.push({ kind: "quote", text: body.join(" ") });
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item) {
      const ordered = !!item[2];
      const items: string[] = [];
      for (; i < lines.length; i++) {
        const next = LIST_ITEM.exec(lines[i]);
        if (next && !!next[2] === ordered) items.push(next[3]);
        else if (lines[i].trim() && /^\s{2,}/.test(lines[i]) && items.length)
          items[items.length - 1] += ` ${lines[i].trim()}`;
        else break;
      }
      out.push({ kind: "list", ordered, start: ordered ? Number(item[2]) : 1, items });
      continue;
    }
    const body: string[] = [];
    for (
      ;
      i < lines.length &&
      lines[i].trim() &&
      !LIST_ITEM.test(lines[i]) &&
      !/^(#{1,4})\s|^\s*```|^\s*>/.test(lines[i]) &&
      !(i>0&&body.length&&/^\s*\$\$\s*$/.test(lines[i])&&lines.slice(i+1).some(candidate=>/^\s*\$\$\s*$/.test(candidate)));
      i++
    )
      body.push(lines[i].trim());
    out.push({ kind: "p", text: body.join(" ") });
  }
  return out;
}

/** The gap above a block, from the block before it. A rule's own default is 20px. */
function gapBefore(prev: Block | undefined, block: Block): keyof typeof markdownStyles.gap | null {
  if (!prev) return null;
  if (prev.kind === "h") return "afterHeading";
  if (block.kind === "h") return "beforeHeading";
  if (block.kind === "hr") return null;
  if (prev.kind === "p" && block.kind === "list") return "list";
  return "normal";
}

export function MarkdownBlocks({ text }: { text: string }) {
  const all = blocks(text);
  return (
    <>
      {all.map((b, i) => {
        const k = `b${i}`;
        const gap = gapBefore(all[i - 1], b);
        const block = clsx(markdownStyles.block, names.block, gap && markdownStyles.gap[gap]);
        switch (b.kind) {
          case "p":
            return (
              <p key={k} className={block}>
                {inline(b.text, k)}
              </p>
            );
          case "quote":
            return (
              <blockquote key={k} className={clsx(block, markdownStyles.quote, names.quote)}>
                {inline(b.text, k)}
              </blockquote>
            );
          case "h": {
            const level = b.level as 1 | 2 | 3 | 4;
            return (
              <div
                key={k}
                role="heading"
                aria-level={b.level + 1}
                className={clsx(
                  block,
                  markdownStyles.heading,
                  names.heading,
                  markdownStyles.headingLevel[level],
                  names.headingLevel[level],
                )}
              >
                {inline(b.text, k)}
              </div>
            );
          }
          case "math":return <div key={k} className={block}><MathBlock tex={b.text}/></div>;
          case "code":
            return (
              <pre key={k} className={clsx(block, markdownStyles.codeBlock, names.codeBlock)}>
                <code>{b.text}</code>
              </pre>
            );
          case "hr":
            return (
              <hr
                key={k}
                className={clsx(markdownStyles.rule, names.rule, gap && markdownStyles.gap[gap])}
              />
            );
          case "list": {
            const list = clsx(block, markdownStyles.list, names.list);
            const items = b.items.map((t, j) => (
              <li
                key={j}
                className={clsx(
                  markdownStyles.listItem,
                  names.listItem,
                  b.ordered && markdownStyles.orderedItem,
                )}
              >
                {inline(t, `${k}-${j}`)}
              </li>
            ));
            return b.ordered ? (
              <ol key={k} start={b.start} className={list}>
                {items}
              </ol>
            ) : (
              <ul key={k} className={list}>
                {items}
              </ul>
            );
          }
          case "table":
            return (
              <div key={k} className={clsx(block, markdownStyles.tableScroll, names.tableScroll)}>
                <table className={clsx(markdownStyles.table, names.table)}>
                  <thead>
                    <tr>
                      {b.head.map((h, j) => (
                        <th key={j} className={clsx(markdownStyles.headCell, names.headCell)}>
                          {inline(h, `${k}-h${j}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j} className={clsx(markdownStyles.row, names.row)}>
                        {r.map((c, m) => (
                          <td key={m} className={clsx(markdownStyles.cell, names.cell)}>
                            {inline(c, `${k}-${j}-${m}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
        }
      })}
    </>
  );
}
