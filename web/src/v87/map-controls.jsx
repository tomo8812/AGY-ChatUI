import React, { useEffect, useReducer } from "react";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  X, Clock, Compass, Expand, MapsDirections, Minus, Plus,
} from "@openai/apps-sdk-ui/components/Icon";

const motion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 220;

function Control({ label, children, className = "", ...props }) {
  return (
    <Button color="primary" variant="outline" size="lg" uniform
      className={"iui-map-pill oi-map-control " + className}
      aria-label={label} title={label} {...props}>{children}</Button>
  );
}

// Keep subscriptions and mutations local to this fullscreen-renderer instance.
export function watchExpandedCamera(map, notify) {
  const cooperative = map.cooperativeGestures.isEnabled();
  // Both rotation handlers are disabled by the original inline map constructor.
  map.dragRotate.enable();
  map.touchZoomRotate.enableRotation();
  if (cooperative) map.cooperativeGestures.disable();
  for (const event of ["zoomend", "rotateend", "pitchend"]) map.on(event, notify);
  return () => {
    for (const event of ["zoomend", "rotateend", "pitchend"]) map.off(event, notify);
    // Nothing to restore if the answer and map were unmounted together.
    if (!map.getCanvas().isConnected) return;
    map.dragRotate.disable();
    map.touchZoomRotate.disableRotation();
    if (cooperative) map.cooperativeGestures.enable();
  };
}

export function cameraActions({map, svgCamera, fit}) {
  const pitched = map && map.getPitch() > 0.1;
  return {
    zoomIn: map ? map.getZoom() < map.getMaxZoom() : svgCamera && svgCamera.scale < svgCamera.maxScale,
    zoomOut: map ? map.getZoom() > map.getMinZoom() : svgCamera?.scale > 1,
    pitched,
    zoom: up => {
      if (svgCamera) svgCamera.zoom(up ? 2 : 0.5);
      else if (map) map[up ? "zoomIn" : "zoomOut"]({duration:motion()});
    },
    recenter: () => {
      if (svgCamera) svgCamera.fit();
      else if (map) fit(motion());
    },
    north: () => map.resetNorth({duration:motion()}),
    tilt: () => map.easeTo({
      pitch:pitched ? 0 : Math.min(50, map.getMaxPitch()), duration:motion(),
    }),
  };
}

// Operate the renderer already showing the answer; no second map, device
// location request, route lookup, marker rewrite or synthetic key event.
export function MapControls({
  expanded, toggle, durationText, category, canFit, expandedRoute,
  fit, map, svgCamera,
}) {
  const [, updateCamera] = useReducer((x) => x + 1, 0);
  useEffect(() => expanded && map ? watchExpandedCamera(map, updateCamera) : undefined,
    [expanded, map]);
  const camera = cameraActions({map, svgCamera, fit});

  const expand = (
    <Control label={expanded ? "地図を閉じる" : "地図を全画面表示"}
      className="iui-map-expand" aria-expanded={expanded} onClick={() => toggle(!expanded)}>
      {expanded ? <X aria-hidden /> : <Expand aria-hidden />}
    </Control>
  );
  return (
    <>
      <div className="oi-map-open">{expand}</div>
      <div className={"oi-map-controls " + (expanded ? "oi-map-rail" : "oi-map-inline")}
        role="group" aria-label="地図の表示操作">
        {!expanded && durationText && <span className="iui-map-pill oi-map-duration">
          <Clock aria-hidden />{durationText}
        </span>}
        <Control label="全地点を表示" className="iui-map-recenter"
          disabled={!canFit || (!map && !svgCamera)}
          onClick={camera.recenter}>
          <MapsDirections aria-hidden />
        </Control>
        {expanded && <>
          <div className="oi-map-zoom" role="group" aria-label="縮尺と方位">
            <Control label="地図を拡大" disabled={!camera.zoomIn}
              onClick={() => camera.zoom(true)}>
              <Plus aria-hidden />
            </Control>
            <Control label="地図を縮小" disabled={!camera.zoomOut}
              onClick={() => camera.zoom(false)}>
              <Minus aria-hidden />
            </Control>
            {map && <Control label="北を上に戻す" onClick={camera.north}>
              <Compass aria-hidden style={{transform:"rotate(" + -map.getBearing() + "deg)"}}/>
            </Control>}
          </div>
          {map && map.getMaxPitch() > 0 && <Control label={camera.pitched ? "平面表示に戻す" : "3D表示に切り替える"}
            aria-pressed={camera.pitched} onClick={camera.tilt}>{camera.pitched ? "2D" : "3D"}</Control>}
        </>}
      </div>
      {!expanded && svgCamera && <div className="oi-map-inline-zoom" role="group" aria-label="縮尺">
        <Control label="地図を拡大" disabled={!camera.zoomIn} onClick={() => camera.zoom(true)}><Plus aria-hidden /></Control>
        <Control label="地図を縮小" disabled={!camera.zoomOut} onClick={() => camera.zoom(false)}><Minus aria-hidden /></Control>
      </div>}
      {category && !expandedRoute && <div className="oi-map-extras">
        <label className="iui-map-pill iui-map-filter">{category}</label>
      </div>}
    </>
  );
}
