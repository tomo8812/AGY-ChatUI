import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import {landCoordinates} from "../worldLand";
import type { StyleSpecification } from "maplibre-gl";

export type MapLibre = typeof import("maplibre-gl");

/** Loads MapLibre on first use; Next emits its worker as a versioned same-origin asset. */
export async function loadMapLibre(): Promise<MapLibre> {
  const lib = await import("maplibre-gl");
  lib.setWorkerUrl(workerUrl);
  return lib;
}

// Geometry is bundled; no tiles, fonts, or coordinates are requested remotely.
export function vectorStyle(dark:boolean):StyleSpecification{
  return {version:8,sources:{land:{type:"geojson",attribution:"Natural Earth 1:110m",data:{type:"Feature",properties:{},geometry:{type:"MultiPolygon",coordinates:landCoordinates}}}},
    layers:[{id:"water",type:"background",paint:{"background-color":dark?"#23384a":"#dceefa"}},
      {id:"land",type:"fill",source:"land",paint:{"fill-color":dark?"#40534a":"#c8dcc9"}}]};
}
