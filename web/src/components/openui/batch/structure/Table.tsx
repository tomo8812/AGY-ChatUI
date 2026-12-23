import React from "react";
import {
  TABLE_ALIGN_VALUES,
  TABLE_COLUMN_SIZINGS,
  normalizeEnum,
  normalizePositiveInt,
  type TableAlign,
  type TableColumnSizing,
} from "../shared/normalize";


function mergeClassName(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

/* ==================== TableSection ==================== */

export interface TableSectionProps extends React.HTMLAttributes<HTMLTableSectionElement> {
  children?: React.ReactNode;
  type?: "head" | "body" | "foot";
}

export function TableSection({
  children,
  type = "body",
  className,
  ...rest
}: TableSectionProps) {
  const Tag = type === "head" ? "thead" : type === "foot" ? "tfoot" : "tbody";
  return (
    <Tag data-d-component="table-section" className={className} {...rest}>
      {children}
    </Tag>
  );
}

/* ==================== TableRow ==================== */

export interface TableRowProps extends React.HTMLAttributes<HTMLTableRowElement> {
  children?: React.ReactNode;
}

export function TableRow({ children, className, ...rest }: TableRowProps) {
  return (
    <tr data-d-component="table-row" className={className} {...rest}>
      {children}
    </tr>
  );
}

/* ==================== TableCell ==================== */

export interface TableCellProps
  extends Omit<React.TdHTMLAttributes<HTMLTableCellElement>, "align" | "valign"> {
  children?: React.ReactNode;
  header?: boolean;
  align?: TableAlign | (string & {});
  valign?: TableAlign | (string & {});
  colSpan?: number;
  rowSpan?: number;
  scope?: "col" | "row" | "colgroup" | "rowgroup";
  breakLongToken?: boolean;
}

export function TableCell({
  children,
  header = false,
  align,
  valign = "start",
  colSpan,
  rowSpan,
  scope,
  breakLongToken = false,
  className,
  ...rest
}: TableCellProps) {
  const normalizedAlign = normalizeEnum(align, TABLE_ALIGN_VALUES);
  const normalizedValign = normalizeEnum(valign, TABLE_ALIGN_VALUES, "start");
  const safeColSpan = colSpan !== undefined ? normalizePositiveInt(colSpan, 1) : undefined;
  const safeRowSpan = rowSpan !== undefined ? normalizePositiveInt(rowSpan, 1) : undefined;

  const commonProps = {
    "data-d-component": "table-cell",
    "data-d-align": normalizedAlign,
    "data-d-valign": normalizedValign,
    "data-d-break-long-token": breakLongToken ? "" : undefined,
    colSpan: safeColSpan,
    rowSpan: safeRowSpan,
    className,
    ...rest,
  };

  if (header) {
    return (
      <th scope={scope ?? "col"} {...commonProps}>
        {children}
      </th>
    );
  }

  return <td {...commonProps}>{children}</td>;
}

/* ==================== Table ==================== */

export interface TableProps extends React.HTMLAttributes<HTMLDivElement> {
  children?: React.ReactNode;
  columnSizing?: TableColumnSizing | (string & {});
  dividers?: boolean;
  hasSections?: boolean;
}

function hasTableSectionChild(children: React.ReactNode): boolean {
  let found = false;
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (
      child.type === TableSection ||
      child.type === "thead" ||
      child.type === "tbody" ||
      child.type === "tfoot"
    ) {
      found = true;
    }
  });
  return found;
}

export function Table({
  children,
  columnSizing = "auto",
  dividers = true,
  hasSections = false,
  className,
  style,
  ...rest
}: TableProps) {
  const normalizedSizing = normalizeEnum(columnSizing, TABLE_COLUMN_SIZINGS, "auto") ?? "auto";
  const tableLayout = normalizedSizing === "equal" ? "fixed" : "auto";
  const content = hasSections || hasTableSectionChild(children) ? children : <tbody>{children}</tbody>;

  return (
    <div
      data-agy-batch="structure" data-d-component="table"
      data-d-column-sizing={normalizedSizing}
      className={mergeClassName("dil-table-wrapper", className)}
      style={style}
      {...rest}
    >
      <div className="dil-table-viewport" data-d-table-viewport="true">
        <table
          className="dil-table"
          data-d-column-sizing={normalizedSizing}
          data-d-dividers={dividers ? "" : undefined}
          style={{ tableLayout }}
        >
          {content}
        </table>
      </div>
    </div>
  );
}
