"use client";

import "maplibre-gl/dist/maplibre-gl.css";
import "./map.css";
import {HostFigure} from "../hostParts";
import {MapCanvas, type SvgMapCamera} from "../mapCanvas";

import { defineComponent, reactive, useIsStreaming, useStateField } from "@openuidev/react-lang";
import { useEffect, useLayoutEffect, useId, useRef, useState } from "react";
import type { GeoJSONSource, Map as MapLibreMap, Marker } from "maplibre-gl";
import { z } from "zod/v4";
import { useColorScheme } from "./scheme";
import { loadMapLibre, vectorStyle, type MapLibre } from "./basemap";
import { boundsOf, coordinate, createPinElement, lngLat, partialLine, pinEmoji, reducedMotion, type LatLng } from "./map-utils";
import {
  MapChatComposerSlot,
  MapControls,
  MapOpenNowFilter,
  ExpandedMapResults,
  useMapResults,
  mapFitPadding,
  RouteDetails,
  RouteLookup,
  mapCredits,
  paintMap,
  useMapDialog,
  useMapExpansion,
  useTravelRoute,
} from "../../../v87/answers.jsx";


const ROUTE = "route";

// Room for the controls on top and for labels, which hang below and beside each pin.
const FRAME_PADDING = { top: 70, left: 72, bottom: 50, right: 72 };
const FLY_MS = 920;
const DRAW_MS = 760;

export type Place = { key: string; label: string; lat: number; lng: number; category?: string; icon: string | null; order: number; openNow?: boolean | null; timeZone?: string; openingHours?: string[][] };

function setLine(map: MapLibreMap, points: LatLng[]) {
  (map.getSource(ROUTE) as GeoJSONSource | undefined)?.setData({
    type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: points.reduce<number[][]>((out,p)=>{
      const [lng,lat]=lngLat(p),last=out.at(-1)?.[0];
      out.push([last===undefined?lng:last+((lng-last+540)%360+360)%360-180,lat]);return out;
    },[]) },
  });
}

/** Markers as plain data. While streaming, only finished markers count, so a half-written -12 never moves a pin. */
export function placesOf(markers: unknown, streaming: boolean): Place[] {
  const seen = new Map<string, number>();
  const out: Place[] = [];
  (Array.isArray(markers) ? markers.flat() : []).forEach((item, order) => {
    const el = item as { type?: string; partial?: boolean; props?: Record<string, unknown> } | null;
    if (el?.type !== "element" || !el.props || (streaming && el.partial)) return;
    const { label, lat, lng, category, icon, openNow, timeZone, openingHours } = el.props;
    if (typeof label !== "string" || !label.trim() || !coordinate({ lat, lng })) return;
    const count = seen.get(label) ?? 0;
    seen.set(label, count + 1);
    out.push({
      key: count ? `${label} (${count + 1})` : label,
      label,
      lat: lat as number,
      lng: lng as number,
      category: typeof category === "string" && category.trim() ? category.trim() : undefined,
      icon: pinEmoji(icon),
      order,
      openNow: typeof openNow === "boolean" ? openNow : undefined,
      timeZone: typeof timeZone === "string" ? timeZone : undefined,
      openingHours: Array.isArray(openingHours) ? openingHours as string[][] : undefined,
    });
  });
  return out;
}

export const MapMarker = defineComponent({
  name: "MapMarker",
  props: z.object({
    label: z.string(),
    lat: z.number(),
    lng: z.number(),
    category: z.string().optional(),
    icon: z.string().optional(),
    openNow: z.boolean().nullable().optional(),
    timeZone: z.string().optional(),
    openingHours: z.array(z.array(z.string())).optional(),
  }),
  description: "A place on a Map; icon is one emoji, else the pin shows its number. Optional openNow is an explicit current boolean. Alternatively use its IANA timeZone and full weekly openingHours rows (weekday mon..sun, start HH:mm, end HH:mm; absent days closed, overnight allowed).",
  component: () => null,
});

export const MapView = defineComponent({
  name: "Map",
  props: z.object({
    markers: z.array(MapMarker.ref),
    route: z.boolean().optional(),
    selected: reactive(z.string().optional()),
    height: z.number().optional(),
  }),
  description: "Local map fitted to its markers. route joins them in order; selected holds the clicked marker's label.",
  component: function MapComponent({ props, statementId }) {
    const streaming = useIsStreaming();
    const fallbackId = useId();
    const selection = useStateField(statementId ?? `map-${fallbackId}`, props.selected);
    const selected = typeof selection.value === "string" ? selection.value : null;
    const container = useRef<HTMLDivElement>(null);
    const surface = useRef<HTMLDivElement>(null);
    const map = useRef<MapLibreMap | null>(null);
    const markers = useRef(new Map<string, { marker: Marker; element: HTMLDivElement; pin: HTMLSpanElement; label: HTMLSpanElement }>());
    const fitPoints = useRef<LatLng[]>([]);
    const fitSignature = useRef("");
    const linePoints = useRef<LatLng[]>([]);
    const lineDrawn = useRef(false);
    const anchored = useRef(false);
    const userMoved = useRef(false);
    const select = useRef<(label: string) => void>(() => {});
    const [lib, setLib] = useState<MapLibre | null>(null);
    const [ready, setReady] = useState(false);
    const [framedKey, setFramedKey] = useState("");
    const [group, setGroup] = useState("all");
    const [mapError, setMapError] = useState(false);
    const dark = useColorScheme(container) === "dark";
    const mapNight = useRef(dark);
    // Phones get a shorter map so it never fills the whole screen.
    const height = `min(${Math.min(720, Math.max(200, props.height ?? 400))}px, max(280px, 82vw))`;

    const places = placesOf(props.markers, streaming);
    const [expanded, setExpanded, mapChatTarget] = useMapExpansion(statementId, fallbackId, !streaming, places.length > 0);
    const categories = Array.from(new Set(places.map((p) => p.category).filter((c): c is string => !!c)));
    const placeSignature = JSON.stringify(places.map((p) => [p.key, p.lat, p.lng, p.icon, p.category, p.order, p.openNow, p.timeZone, p.openingHours]));
    const mapResults = useMapResults(places, placeSignature, { expanded, route: !!props.route, category: group });
    const visible: Place[] = mapResults.visible;
    const routingKey = visible.map((p) => `${p.lng},${p.lat}`).join(";");
    // Only complete, route-enabled answers expose an explicit route lookup.
    const road = useTravelRoute(props.route && !streaming ? routingKey : "");

    select.current = (label) => selection.setValue(label);
    // The answer lives in an isolated stacking context underneath the app
    // header. Use the native top layer, retaining the live MapLibre element.
    useLayoutEffect(()=>{
      if(!expanded||!container.current)return;
      const el=container.current;el.showPopover();
      return ()=>{if(el.matches(':popover-open'))el.hidePopover();};
    },[expanded]);
    useMapDialog(container, expanded, setExpanded, mapChatTarget);

    useEffect(() => {
      let active = true;
      loadMapLibre().then((module) => { if (active) setLib(module); }).catch(() => { if (active) setMapError(true); });
      return () => { active = false; };
    }, []);

    useEffect(() => {
      if (mapError || !lib || !surface.current) return;
      // Zoom levels are one lower than Leaflet's: MapLibre uses 512px tiles.
      let instance: MapLibreMap;
      try { instance = new lib.Map({
        container: surface.current,
        style: "https://tiles.openfreemap.org/styles/liberty",
        center: [0, 20], zoom: 1, minZoom: 0,
        locale: {
          "AttributionControl.ToggleAttribution": "地図の出典",
          "CooperativeGesturesHandler.MobileHelpText": "2本の指で地図を移動",
          "NavigationControl.ZoomIn": "拡大",
          "NavigationControl.ZoomOut": "縮小",
        },
        scrollZoom: false, dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false,
        // On a phone a one-finger swipe scrolls the answer instead of getting stuck on the map.
        cooperativeGestures: window.matchMedia("(pointer: coarse)").matches,
      });
      } catch { setMapError(true); return; }
      instance.touchZoomRotate.disableRotation();

      // Re-adds the route line whenever a style (vector, dark or fallback) finishes loading.
      instance.on("style.load", () => {
        if (!instance.getSource(ROUTE)) instance.addSource(ROUTE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
        if (!instance.getLayer(ROUTE)) instance.addLayer({ id: ROUTE, type: "line", source: ROUTE, layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": "#176de5", "line-width": 4 } });
        paintMap(instance, mapNight.current, ROUTE);
        setLine(instance, linePoints.current);
        setReady(true);
      });
      instance.once("error", () => { if (!instance.isStyleLoaded()) instance.setStyle(vectorStyle(mapNight.current)); });
      instance.on("dragstart", () => { userMoved.current = true; });
      map.current = instance;
      const markerEntries = markers.current;
      // A resize must never reframe the camera during streaming or user panning.
      const observer = new ResizeObserver(() => instance.resize());
      observer.observe(surface.current);
      return () => {
        observer.disconnect(); markerEntries.forEach((entry) => entry.marker.remove()); markerEntries.clear();
        instance.remove(); map.current = null; fitSignature.current = ""; lineDrawn.current = false; anchored.current = false; setReady(false);
      };
      // The theme is applied by the effect below without rebuilding the map.
    }, [lib, mapError]);

    // Inline uses MapLibre's original navigation control; expanded uses the
    // SDK rail. Mount only the active control, without rebuilding the map.
    useEffect(() => {
      const instance = map.current;
      if (expanded || mapError || !lib || !instance) return;
      const navigation = new lib.NavigationControl({ showCompass: false });
      instance.addControl(navigation, "bottom-right");
      return () => {
        if (instance.hasControl(navigation)) instance.removeControl(navigation);
      };
    }, [lib, mapError, expanded]);

    useLayoutEffect(() => {
      mapNight.current = dark;
      const instance = map.current;
      if (instance && instance.getLayer(ROUTE)) paintMap(instance, dark, ROUTE);
    }, [dark]);

    useEffect(() => {
      if (ready && map.current && lib) return mapCredits(map.current, lib, Boolean(road?.points));
    }, [ready, lib, Boolean(road?.points)]);

    // Reconcile pins with the visible places; existing pins update in place.
    useEffect(() => {
      if (!lib || !ready || !map.current) return;
      const keys = new Set(visible.map((p) => p.key));
      for (const [key, entry] of markers.current) {
        if (!keys.has(key)) { entry.marker.remove(); markers.current.delete(key); }
      }
      visible.forEach((place) => {
        let entry = markers.current.get(place.key);
        if (!entry) {
          const pinElement = createPinElement(() => {
            select.current(place.label);
          });
          // Anchor the pin's centre (not the label below it) on the coordinate.
          const marker = new lib.Marker({ element: pinElement.element, anchor: "top", offset: [0, -17] }).setLngLat(lngLat([place.lat, place.lng])).addTo(map.current!);
          entry = { marker, ...pinElement };
          markers.current.set(place.key, entry);
        }
        entry.marker.setLngLat(lngLat([place.lat, place.lng]));
        entry.element.style.zIndex = selected === place.label ? "2" : "";
        entry.element.title = place.label;
        entry.element.setAttribute("aria-label", place.label);
        entry.element.setAttribute("aria-pressed", String(selected === place.label));
        entry.pin.classList.toggle("is-selected", selected === place.label);
        entry.pin.classList.toggle("is-numbered", !place.icon);
        entry.pin.textContent = place.icon ?? String(place.order + 1);
        entry.label.textContent = place.label;
      });
      fitPoints.current = visible.map((p) => [p.lat, p.lng] as LatLng);
      if (fitPoints.current.length && !anchored.current) {
        // Begin with a steady city overview; later points do not move the camera.
        map.current.jumpTo({ center: lngLat(fitPoints.current[0]), zoom: 10.5 });
        anchored.current = true;
      }
      // Object identities change every token; reconcile completed primitive values only.
    }, [lib, ready, placeSignature, group, selected, mapResults.visibleKey]);

    // Once streaming ends (or the filter changes), fly to fit the markers.
    useEffect(() => {
      if (!ready || !map.current || streaming || !fitPoints.current.length) return;
      const nextFit = JSON.stringify([group, routingKey]);
      if (fitSignature.current === nextFit) return;
      fitSignature.current = nextFit;
      // A filter change must not keep displaying the previous group's route.
      linePoints.current = []; setLine(map.current, []);
      if (userMoved.current || reducedMotion()) {
        if (!userMoved.current) map.current.fitBounds(boundsOf(fitPoints.current), { padding: mapFitPadding(container.current, FRAME_PADDING), maxZoom: 13, animate: false });
        setFramedKey(routingKey);
        return;
      }
      map.current.fitBounds(boundsOf(fitPoints.current), { padding: mapFitPadding(container.current, FRAME_PADDING), maxZoom: 13, duration: FLY_MS, linear: false });
      // fitBounds may not emit moveend when the viewport already matches.
      const timer = window.setTimeout(() => setFramedKey(routingKey), FLY_MS + 40);
      return () => clearTimeout(timer);
    }, [ready, streaming, routingKey, group]);

    // After framing, draw the route line once; later geometry changes update it in place.
    useEffect(() => {
      if (!ready || !map.current || streaming || framedKey !== routingKey) return;
      const instance = map.current;
      // Keep a direct line as the fallback until the user opts in to a road lookup.
      const positions = props.route ? (road.points ?? fitPoints.current) : [];
      linePoints.current = positions.length > 1 ? positions : [];
      if (positions.length < 2 || lineDrawn.current || reducedMotion()) {
        lineDrawn.current = positions.length > 1;
        setLine(instance, linePoints.current);
        return;
      }
      const start = performance.now();
      let frame = requestAnimationFrame(function draw(now) {
        const t = Math.min(1, (now - start) / DRAW_MS);
        setLine(instance, partialLine(positions, t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2));
        if (t < 1) frame = requestAnimationFrame(draw);
        else lineDrawn.current = true;
      });
      return () => { cancelAnimationFrame(frame); setLine(instance, linePoints.current); };
    }, [ready, framedKey, routingKey, props.route, streaming, road.points]);

    useEffect(() => {
      const frame = requestAnimationFrame(() => {
        const instance = map.current;
        if (!instance) return;
        instance.resize();
        if (!userMoved.current && fitPoints.current.length) {
          instance.fitBounds(boundsOf(road.points ?? fitPoints.current), {
            padding: mapFitPadding(container.current, FRAME_PADDING), maxZoom: 16, duration: 0,
          });
        }
      });
      return () => cancelAnimationFrame(frame);
    }, [expanded]);

    useEffect(() => {
      if (ready && map.current && road.points && !streaming && !userMoved.current) {
        map.current.fitBounds(boundsOf(road.points), {
          padding: mapFitPadding(container.current, FRAME_PADDING), maxZoom: 16, duration: reducedMotion() ? 0 : 220,
        });
      }
    }, [ready, road.points, streaming]);

    const routeNote = road?.label ?? "";
    const routeStatus = routeNote;
    const filter = <select aria-label="地点の分類" value={group} onChange={event=>setGroup(event.target.value)}>
      <option value="all">すべての地点</option>
      {categories.map(category=><option key={category} value={category}>{category}</option>)}
    </select>;
    const controls = {
      expanded, toggle: setExpanded, durationText: road.durationText,
      category: categories.length > 1 ? filter : null,
      canFit: visible.length > 0, expandedRoute: road.available,
      map: ready && !mapError ? map.current : null,
      fit: (duration: number) => {
        if (fitPoints.current.length && map.current) map.current.fitBounds(boundsOf(road.points ?? fitPoints.current), {
          padding: mapFitPadding(container.current, FRAME_PADDING), maxZoom: 16, duration,
        });
      },
    };
    const renderControls = (svgCamera?: SvgMapCamera) => <MapControls {...controls} svgCamera={svgCamera} />;
    return (
      <HostFigure name="Map" title={road?.label || "周辺地図"} className="agy-openui-map" aria-label="地点の位置図" data-map-engine={mapError?'svg':ready?'maplibre':'loading'}>

        <div className="iui-map-slot">
        <div
          ref={container}
          popover={expanded?"manual":undefined}
          className={`iui-map${expanded ? " is-expanded" : ""}`}
          style={expanded || mapError ? undefined : { height }}
          role={expanded ? "dialog" : "region"}
          aria-modal={expanded || undefined}
          aria-label="Map"
          tabIndex={expanded ? -1 : undefined}
        >
          {mapError?<div className="agy-openui-map-fallback"><MapCanvas key={group} places={visible} selected={selected}
            onSelect={label=>selection.setValue(label)} route={road.points ?? !!props.route} height={props.height??260} streaming={streaming} expanded={expanded} renderControls={renderControls}/></div>
            :<><div className="iui-map-surface" data-horizontal-gesture="" ref={surface} />{renderControls()}</>}
          <RouteDetails route={road} expanded={expanded} category={categories.length > 1 ? filter : null} />
          {expanded && mapResults.showOpenNow && <MapOpenNowFilter active={mapResults.active} setOpenOnly={mapResults.setOpenOnly} disabled={streaming} />}
          {expanded && <ExpandedMapResults places={visible} selected={selected} choose={(label: string) => selection.setValue(label)} disabled={streaming} showAvailability={mapResults.showOpenNow} route={!!props.route} openOnly={mapResults.active} />}
          <span className="iui-map-status" role="status">{routeStatus}</span>
          <MapChatComposerSlot target={mapChatTarget} expanded={expanded} />

        </div>
      </div>
      {!expanded && <RouteLookup route={road} />}
      {!visible.length&&!streaming&&<span>表示できる地点がありません。</span>}
      </HostFigure>
    );
  },
});
