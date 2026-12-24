import {prepareAnnotations, annotationInk} from "./map-labels.js";
// Approximate street palettes sampled from Apple's Maps examples and the
// Tokyo reference. Keep Liberty's sources, zoom rules, widths and geometry.
const colors = {
  // day, night
  background: ["#edf0f2", "#303e51"],
  landuse_residential: ["#e4e9ec", "#344457"],
  park: ["#c2e9a7", "#215949"],
  landcover_grass: ["#cbefa5", "#27604d"],
  landcover_wood: ["#afe19a", "#194e40"],
  landcover_wetland: ["#acdcca", "#226260"],
  landuse_cemetery: ["#c1dfb2", "#355947"],
  landuse_pitch: ["#a6db96", "#23614e"],
  landuse_track: ["#e7c9b4", "#695055"],
  landuse_hospital: ["#f5d7d9", "#624955"],
  landuse_school: ["#f5e7cc", "#544e5f"],
  landcover_sand: ["#f8eac9", "#665b51"],
  landcover_ice: ["#f7fdff", "#54718a"],
  water: ["#83cefa", "#1b3670"],
  building: ["#dedfe1", "#455d7b"],
  outline: ["#ced2d6", "#34475f"],
  road: ["#ffffff", "#657894"],
  major: ["#ffffff", "#8391a9"],
  edge: ["#d5dce2", "#35475d"],
  path: ["#f9fafb", "#70819b"],
  rail: ["#9dabb9", "#447aca"],
  railEdge: ["#b2bdc7", "#274d84"],
  ink: ["#323942", "#f1f5fb"],
  muted: ["#525d68", "#c0cee1"],
  halo: ["#ffffff", "#263343"],
  natureText: ["#215949", "#c2e9a7"],
  foodText: ["#695055", "#e7c9b4"],
  waterText: ["#226797", "#a8c9ef"],
  route: ["#087aff", "#ffffff"],
};
export function paintMap(map, dark, route) {
  const color = (k) => colors[k][dark ? 1 : 0];
  const before = map.getStyle()?.layers ?? [];
  if (!before.some((l) => l.id === "landuse_residential")) return;
  prepareAnnotations(map, before, {blue:colors.waterText[0], white:colors.halo[0]});
  const layers = map.getStyle()?.layers ?? [];
  for (const layer of layers) {
    const {id, type, layout}=layer;
    const paint = (prop, val) => map.setPaintProperty(id, prop, val);
    if (id === route) continue;
    if (type === "background") paint("background-color", color("background"));
    if (type === "fill" && colors[id]) {
      paint("fill-color", color(id));
      if (id === "park" || id.startsWith("landcover_"))
        paint("fill-opacity", 0.94);
      if (id === "park") paint("fill-outline-color", color("park"));
      if (id === "building") paint("fill-outline-color", color("outline"));
    }
    if (id === "building-3d") {
      paint("fill-extrusion-color", color("building"));
      paint("fill-extrusion-vertical-gradient", false);
    }
    if (id === "road_area_pattern") paint("fill-opacity", dark ? 0.08 : 0.32);
    if (type === "line") {
      const key = id.startsWith("waterway")
        ? "water"
        : id === "park_outline"
          ? "park"
          : id.includes("rail")
            ? id.endsWith("hatching")
              ? "railEdge"
              : "rail"
            : id.endsWith("_casing")
              ? "edge"
              : /trunk|motorway|secondary/.test(id)
                ? "major"
                : /path|track/.test(id)
                  ? "path"
                  : /^(road|tunnel|bridge)_/.test(id)
                    ? "road"
                    : "outline";
      paint("line-color", color(key));
    }
    if (type === "symbol" && layout?.["text-field"] && !/shield|^agy-road-number-jp$/.test(id)) {
      paint("text-color", annotationInk(layer, color));
      paint("text-halo-color", color("halo"));
      paint("text-halo-width", /^(poi_r|highway-name)/.test(id) ? 0.85 : 1.1);
    }
  }
  if (map.getLayer(route))
    map.setPaintProperty(route, "line-color", color("route"));
}
