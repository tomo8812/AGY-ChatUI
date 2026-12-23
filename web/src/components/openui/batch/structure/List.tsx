import React, { createContext, useContext } from "react";
import {
  LIST_MARKERS,
  normalizeEnum,
  normalizeNonNegativeLength,
  type CssLengthInput,
  type ListMarker,
} from "../shared/normalize";


interface ListContextValue {
  marker: ListMarker;
  connector: "solid" | undefined;
  markerLayout: "native" | "custom";
}

const ListContext = createContext<ListContextValue>({
  marker: "bullet",
  connector: undefined,
  markerLayout: "native",
});

function mergeClassName(...parts: Array<string | undefined | false>): string {
  return parts.filter(Boolean).join(" ");
}

/* ==================== List ==================== */

export interface ListProps extends React.HTMLAttributes<HTMLElement> {
  children?: React.ReactNode;
  marker?: ListMarker | (string & {});
  connector?: "solid" | "none" | (string & {});
  gap?: CssLengthInput;
}

export function List({
  children,
  marker = "bullet",
  connector,
  gap,
  className,
  style,
  ...rest
}: ListProps) {
  const normalizedMarker = normalizeEnum(marker, LIST_MARKERS, "bullet") ?? "bullet";
  const normalizedConnector = connector === "solid" ? "solid" : undefined;
  const markerLayout: "native" | "custom" =
    normalizedMarker === "none" || normalizedConnector === "solid" ? "custom" : "native";

  const defaultGap =
    normalizedConnector === "solid"
      ? "calc(var(--spacing, 0.25rem) * 4)"
      : "calc(var(--spacing, 0.25rem) * 0)";
  const normalizedGap = normalizeNonNegativeLength(gap) ?? defaultGap;

  const mergedStyle = {
    "--d-list-row-gap": normalizedGap,
    gap: normalizedGap,
    ...style,
  } as React.CSSProperties;

  const Tag = normalizedMarker === "number" ? "ol" : "ul";

  return (
    <ListContext.Provider
      value={{
        marker: normalizedMarker,
        connector: normalizedConnector,
        markerLayout,
      }}
    >
      <Tag
        role="list" data-agy-batch="structure" data-d-component="list"
        data-d-marker={normalizedMarker}
        data-d-marker-layout={markerLayout}
        data-d-connector={normalizedConnector}
        className={mergeClassName("dil-list", className)}
        style={mergedStyle}
        {...rest}
      >
        {children}
      </Tag>
    </ListContext.Provider>
  );
}

/* ==================== ListItem ==================== */

export interface ListItemProps extends React.LiHTMLAttributes<HTMLLIElement> {
  children?: React.ReactNode;
  description?: React.ReactNode;
  detailChildren?: React.ReactNode;
  marker?: ListMarker | (string & {});
}

export function ListItem({
  children,
  description,
  detailChildren,
  marker: itemMarker,
  className,
  ...rest
}: ListItemProps) {
  const ctx = useContext(ListContext);
  const effectiveMarker =
    itemMarker !== undefined
      ? normalizeEnum(itemMarker, LIST_MARKERS, ctx.marker) ?? ctx.marker
      : ctx.marker;
  const rich = typeof itemMarker === "string" && itemMarker.length > 0 && !(LIST_MARKERS as readonly string[]).includes(itemMarker);
  const markerLayout = rich ? "custom" : ctx.markerLayout;
  const isConnected = ctx.connector === "solid";

  return (
    <li
      role="listitem" data-d-component="list-item"
      data-d-marker-layout={markerLayout}
      data-d-connector={ctx.connector}
      data-d-marker={rich ? "rich" : isConnected || itemMarker !== undefined ? effectiveMarker : undefined}
      className={mergeClassName("dil-list-item", className)}
      {...rest}
    >
      {markerLayout === "custom" && (rich || effectiveMarker !== "none") ? (
        <span
          aria-hidden="true"
          className="dil-list-item-marker"
          data-d-marker={rich ? "rich" : effectiveMarker}
        >{rich ? itemMarker : null}</span>
      ) : null}
      <div className="dil-list-item-body">
        <div
          className="dil-list-item-content"
          data-d-list-item-content={isConnected ? "connected" : ""}
        >
          {children}
        </div>
        {description !== undefined && description !== null ? (
          <div className="dil-list-item-description" data-d-component="list-item-description">
            {description}
          </div>
        ) : null}
        {detailChildren}
      </div>
    </li>
  );
}
