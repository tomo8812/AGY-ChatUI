"use client";

import {
  Table as RCTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@openuidev/react-components";
import { defineComponent } from "@openuidev/react-lang";
import { inline } from "../../components/Markdown/markdownBlocks";
import { isElement, type Render } from "../schemas";
import { TableSchema } from "./schema";

export * from "./schema";

const NUMERIC = /^[-+−]?[$€£¥₹]?\s?\d[\d,]*(\.\d+)?\s?(%|[kKmMbB]|bn)?$/;
/** Normalize the matrix once for both the upstream renderer and the host's
 * reference Table frame. Preserve upstream numeric and cell formatting. */
export function prepareTableMatrix(props:{columns?:unknown;rows?:unknown;columnAlignment?:unknown},renderNode:Render){
  const columns = Array.isArray(props.columns) ? props.columns.map((c) => String(c ?? "")) : [];
  const rows = (Array.isArray(props.rows) ? props.rows : []).filter(Array.isArray) as unknown[][];

  // A column of numbers (or amounts like "$1.2k" and "45%") aligns right.
  // Kept from the kit's own Table: react-components has the align prop but
  // not the detection, and the schema promises this behaviour.
  const numericColumns = columns.map((_, c) => {
    if(Array.isArray(props.columnAlignment)&&props.columnAlignment[c]==="right")return true;
    const cells = rows
      .map((r) => r[c])
      .filter(
        (v) =>
          v != null && v !== "" && !(typeof v === "string" && /^(n\/a|—|–|-)$/i.test(v.trim())),
      );
    return (
      cells.length > 0 &&
      cells.every(
        (v) => typeof v === "number" || (typeof v === "string" && NUMERIC.test(v.trim())),
      )
    );
  });

  // A cell may be a component, a number, or markdown-bearing text.
  const cell = (value: unknown) =>
    isElement(value)
      ? renderNode(value)
      : typeof value === "number"
        ? value.toLocaleString("en-US", { maximumFractionDigits: 2 })
        : inline(String(value ?? ""));

  return {columns,numericColumns,rows:rows.map(row=>columns.map((_,index)=>cell(row[index])))};
}

export const Table = defineComponent({
  name: "Table",
  props: TableSchema,
  description:
    'Each row lists its cells in column order; a cell may be a component. Optional columnAlignment is an array of auto or right values in column order, e.g. ["auto", "right"]; by default, number columns align right.',
  component: ({ props, renderNode }) => {
    const {columns,rows,numericColumns}=prepareTableMatrix(props,renderNode);

    // react-components' container is 100% wide with a 1px border and sets no box-sizing, so it is
    // 2px wider than its column on a page with no reset.
    return (
      <RCTable containerStyle={{ boxSizing: "border-box" }}>
        <TableHeader>
          <TableRow>
            {columns.map((c, i) => (
              <TableHead key={i} align={numericColumns[i] ? "right" : "left"}>
                {c}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row, r) => (
            <TableRow key={r}>
              {columns.map((_, c) => (
                <TableCell key={c} align={numericColumns[c] ? "right" : "left"}>
                  {row[c]}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </RCTable>
    );
  },
});
