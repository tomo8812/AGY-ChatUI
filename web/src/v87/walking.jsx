import React, { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { SegmentedControl } from "@openai/apps-sdk-ui/components/SegmentedControl";
import { TRAVEL_MODES } from "./route-profiles.mjs";
import "./map-modes.css";

// Reserve space below the real fullscreen composer as the native disclosure
// opens and wraps. The map, its source metadata and the composer stay put.
function measureCredits(panel) {
  const box = panel.closest(".iui-map");
  if (!box) return () => {};
  const size = () => box.style.setProperty("--map-credit-height", Math.ceil(panel.getBoundingClientRect().height) + "px");
  const observer = new ResizeObserver(size);
  observer.observe(panel);
  size();
  return () => { observer.disconnect(); box.style.removeProperty("--map-credit-height"); };
}

// Compact only the documented OpenFreeMap provider credit. MapLibre still
// owns the live attribution list; don't parse or replace arbitrary tile HTML.
function compactCredits(inner) {
  const provider = inner.querySelector('a[href="https://openfreemap.org/"],a[href="https://openfreemap.org"]');
  const schema = inner.querySelector('a[href="https://www.openmaptiles.org/"],a[href="https://openmaptiles.org/"]');
  const osm = inner.querySelector('a[href="https://www.openstreetmap.org/copyright"]');
  if (provider?.textContent !== "OpenFreeMap" || schema?.textContent !== "© OpenMapTiles" ||
      osm?.textContent !== "OpenStreetMap" || schema.nextElementSibling !== osm ||
      osm.previousSibling?.nodeType !== 3 || osm.previousSibling.data.trim() !== "Data from") return;
  provider.textContent = "OFM";
  provider.title = "OpenFreeMap";
  provider.setAttribute("aria-label", "OpenFreeMap");
  osm.previousSibling.data = " · © ";
}
export function mapCredits(map, lib, walking) {
  const control = new lib.AttributionControl({
    compact: true,
    customAttribution: walking
      ? 'OSRM · <a href="https://www.openstreetmap.org/fixthemap">地図を修正</a>'
      : undefined,
  });
  map.addControl(control, "bottom-left");
  const panel = map.getContainer().querySelector(".maplibregl-ctrl-attrib");
  const stopMeasure = measureCredits(panel);
  const inner = panel.querySelector(".maplibregl-ctrl-attrib-inner");
  const sources = new MutationObserver(() => compactCredits(inner));
  sources.observe(inner, {childList:true});
  compactCredits(inner);
  // MapLibre opens the compact control on first display. Allow at least
  // five seconds in view and respect any interaction with the attribution.
  let timer;
  const stop = () => {
    clearTimeout(timer);
    observer.disconnect();
  };
  const observer = new IntersectionObserver(([entry]) => {
    clearTimeout(timer);
    if (entry.isIntersecting)
      timer = setTimeout(() => {
        if (!panel.matches(":focus-within, :hover")) {
          panel.classList.remove("maplibregl-compact-show");
          panel.open = false;
        }
        stop();
      }, 5200);
  });
  observer.observe(panel);
  panel.addEventListener("pointerdown", stop);
  panel.addEventListener("keydown", stop);
  return () => {
    stop();
    sources.disconnect();
    stopMeasure();
    panel.removeEventListener("pointerdown", stop);
    panel.removeEventListener("keydown", stop);
    if (map.hasControl(control)) map.removeControl(control);
  };
}
function WalkingCredit() {
  return (
    <small>
      OSRM ·{" "}
      <a href="https://www.openstreetmap.org/copyright">
        © OpenStreetMap
      </a>{" "}
      · <a href="https://www.openstreetmap.org/fixthemap">地図を修正</a>
    </small>
  );
}
export function SvgMapCredits({ walked }) {
  const details = useRef(null);
  useLayoutEffect(() => measureCredits(details.current), []);
  return (
    <details ref={details} className="oi-svg-credits">
      <summary aria-label="地図の出典" title="地図の出典"></summary>
      <div><small>Natural Earth</small>{walked && <> · <WalkingCredit /></>}</div>
    </details>
  );
}
export function RouteLookup({ route }) {
  if (!route.available || route.points) return null;
  const loading = route.state === "loading";
  return (
    <div className="oi-route-lookup">
        <Button type="button" color="primary" variant="outline"
          size="lg" disabled={loading} onClick={route.load}>
          {loading ? "検索中…" : "経路を検索"}
        </Button>
        <small role="status">
          {route.state === "error"
            ? "経路を取得できませんでした。"
            : route.state === "wait"
              ? "少し待ってからお試しください。"
              : loading
                ? "選んだ移動手段の経路を検索しています。"
                : "検索時に各地点の座標をOSRM（FOSSGIS）に送信します。"}
        </small>
      </div>
  );
}
export function RouteDetails({ route, expanded = false, category }) {
  if (!route.available) return null;
  return (
    <div className={"oi-route" + (expanded ? " oi-route-expanded" : " oi-route-inline")}
      role="group" aria-label="経路">
      <SegmentedControl className="oi-route-modes" size="lg"
        aria-label="移動手段" value={route.mode} onChange={route.selectMode}>
        {Object.entries(TRAVEL_MODES).map(([mode, { label }]) => (
          <SegmentedControl.Option key={mode} value={mode}>{label}</SegmentedControl.Option>
        ))}
      </SegmentedControl>
      {category && <label className="oi-route-category">{category}</label>}
      {expanded && route.label && <small>{route.label}</small>}
      {expanded && <RouteLookup route={route} />}
    </div>
  );
}
export function MapStops({ places, selected, choose, disabled, showAvailability = false }) {
  return (
    <ol className="oi-stops">
      {places.map((place) => (
        <li key={place.key}>
          <Button
            variant={place.label === selected ? "soft" : "ghost"}
            color="primary"
            size="lg"
            block
            disabled={disabled}
            aria-pressed={place.label === selected}
            onClick={() => choose(place.label)}
          >
            <span className="oi-stop">
              <b>{place.icon || place.order + 1}</b>
              {showAvailability ? (
                <span className="oi-stop-copy">
                  <span>{place.label}</span>
                  {place.category && <small>{place.category}</small>}
                  <small>{place.openNow === true ? "営業中" : place.openNow === false ? "営業時間外" : "営業情報なし"}</small>
                </span>
              ) : (
                <>
                  {place.label}
                  {place.category && <small>{place.category}</small>}
                </>
              )}
            </span>
          </Button>
        </li>
      ))}
    </ol>
  );
}
