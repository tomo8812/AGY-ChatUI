// AGY's Japanese-language cartography, not an Apple Maps tile/style service.
// The underlying OpenMapTiles names, feature rank and zoom coverage are retained.
const jaName = ["coalesce", ["get", "name:ja"], ["get", "name"], ["get", "name:en"], ""];
const primary = ["Noto Sans Bold"];
const regular = ["Noto Sans Regular"];
const kinds = ["national", "prefectural"];

// In actual Tokyo/Nagoya tiles "network" is often merely "road". An associated
// route_1..20_network applies ONLY if its paired ref is the ref being painted.
const networkForRef = ["case"];
for (let i = 1; i <= 20; ++i) {
  const key = "route_" + i + "_";
  networkForRef.push(["all", ["has", key + "network"], ["==", ["get", key + "ref"], ["get", "ref"]]], ["get", key + "network"]);
}
networkForRef.push(["get", "network"]);
export const japanShieldKind = ["let", "net", ["to-string", networkForRef],
  ["case",
    ["==", ["var", "net"], "JP:national"], "national",
    ["any", ["==", ["var", "net"], "JP:prefectural"], ["==", ["slice", ["var", "net"], 0, 15], "JP:prefectural:"]], "prefectural",
    ["match", ["var", "net"], ["首都高速道路", "名古屋高速道路", "JP:expressway"], true, false], "expressway",
    ""]];

// Two small, independently drawn pictograms. The separate Japanese symbol
// layer stretches their central portion to fit the actual ref, not vice versa.
function shieldImage(kind, palette) {
  const cv = document.createElement("canvas");
  cv.width = 76; cv.height = 48;
  const g = cv.getContext("2d");
  g.scale(2, 2);
  g.lineJoin = "round";
  g.beginPath();
  if (kind === "prefectural") {
    g.moveTo(7, 2); g.lineTo(31, 2); g.lineTo(37, 12);
    g.lineTo(31, 22); g.lineTo(7, 22); g.lineTo(1, 12); g.closePath();
  } else {
    g.moveTo(4, 2); g.quadraticCurveTo(0, 2, 2, 7);
    g.quadraticCurveTo(7, 18, 16, 22); g.quadraticCurveTo(19, 24, 22, 22);
    g.quadraticCurveTo(31, 18, 36, 7); g.quadraticCurveTo(38, 2, 34, 2); g.closePath();
  }
  g.fillStyle = palette.blue;
  g.fill(); g.strokeStyle = palette.white; g.lineWidth = 1; g.stroke();
  return g.getImageData(0, 0, cv.width, cv.height);
}

const namedStation = ["all", ["==", ["get","class"], "railway"], ["match", ["get","subclass"], ["station","subway"], true, false]];
const transitPoi = ["any", ["match", ["get","class"], ["airport","bus","rail"], true, false], namedStation];

const shieldLayer = "highway-shield-non-us";
const jpLayer = "agy-road-number-jp";
const zoomSize = (z1, s1, z2, s2) => ["interpolate", ["linear"], ["zoom"], z1, s1, z2, s2];
const badgeId = kind => "agy-jp-ref-" + kind;
const naturalIds = {park: "agy-named-park", mountain_peak: "agy-named-peak"};

export function annotationLayout(layer) {
  if (layer.type !== "symbol" || !layer.layout?.["text-field"]) return null;
  const src = layer["source-layer"], id = layer.id;
  if (!["transportation_name", "place", "waterway", "water_name", "poi", "aerodrome_label"].includes(src) || src === "transportation_name" && !id.startsWith("highway-name-")) return null;
  const props = {"text-field":jaName, "text-font":regular, "text-letter-spacing":0,
    "text-transform":"none", "text-allow-overlap":false};
  if (src === "transportation_name" || layer.layout["symbol-placement"] === "line") {
    props["text-keep-upright"] = true;
    props["text-rotation-alignment"] = "map";
    props["text-size"] = src === "transportation_name"
      ? id === "highway-name-major" ? zoomSize(12,10,17,12) : zoomSize(15,9.5,18,11)
      : zoomSize(10,10,16,11.5);
  } else if (src === "poi" || src === "aerodrome_label") {
    const transit = id === "poi_transit" || id === "airport";
    props["text-size"] = transit ? zoomSize(11,11,17,12.5) : zoomSize(14,10,18,11.5);
    props["text-font"] = transit ? primary : regular;
    props["text-anchor"] = "left";
    props["text-offset"] = [transit ? 0.95 : 0.8, 0];
    props["text-max-width"] = 9;
    props["text-optional"] = true;
    props["text-padding"] = 2;
  } else if (src === "place") {
    if (id === "label_city" || id === "label_city_capital" || id.startsWith("label_country")) props["text-font"] = primary;
    const sizes = layer.layout["text-size"];
    // Keep the original interpolation and zoom stops, changing only glyph size.
    if (Array.isArray(sizes) && sizes[0] === "interpolate" && sizes.slice(3).every(Number.isFinite)) {
      props["text-size"] = sizes.map((n,i) => i >= 4 && i % 2 === 0 ? Math.max(9,Math.round(n * 1.7) / 2) : n);
    }
    if (id === "label_other") props["text-size"] = zoomSize(9,9,16,11);
  }
  return props;
}

export function prepareAnnotations(map, layers, palette) {
  // This hook also runs again on theme updates. Do not relayout the tiles on
  // every update. MapLibre removes our layer and images on a real style swap.
  if (map.getLayer(jpLayer)) return;
  const shield = layers.find(l => l.id === shieldLayer && l["source-layer"] === "transportation_name");
  if (!shield) return; // Natural Earth / other non-Liberty style.
  for (const layer of layers) {
    const layout = annotationLayout(layer);
    if (!layout) continue;
    for (const [k,v] of Object.entries(layout)) map.setLayoutProperty(layer.id, k, v);
    if (layer.id === "poi_transit") {
      map.setFilter(layer.id, transitPoi);
      map.setLayoutProperty(layer.id,"icon-image",["case",
        ["all",namedStation,["==",["get","subclass"],"subway"]],"railway_metro",
        ["any",namedStation,["==",["get","class"],"rail"]],"railway",["to-string",["get","class"]]]);
      map.setLayoutProperty(layer.id,"symbol-sort-key",["coalesce",["get","rank"],100]);
    }
    if (/^poi_r(?:20|7|1)$/.test(layer.id)) {
      // Transit features have their own higher-priority symbol + name. Do
      // not paint a second facility name from the same POI and coordinates.
      map.setFilter(layer.id, ["all", layer.filter, ["!",transitPoi]]);
    }
  }
  for (const kind of kinds) if (!map.hasImage(badgeId(kind))) {
    map.addImage(badgeId(kind), shieldImage(kind, palette),
      {pixelRatio:2,stretchX:[[34,42]],content:[19,7,57,37]});
  }
  const typed = ["match", japanShieldKind, kinds, true, false];
  const plain = ["any", ["==", japanShieldKind, "expressway"],
    ["match", ["to-string",networkForRef], ["","road"], true, false]];
  // Unknown networks must not inherit the generic sprite's rectangular shield.
  // Keep explicit foreign network styles on their original path.
  const textOnly = Object.fromEntries(Object.entries(shield.layout).filter(([k]) => !k.startsWith("icon-")));
  const base = shield.filter ?? true;
  map.setFilter(shield.id, ["all",base,["!",typed],["!",plain]]);
  map.addLayer({...shield,id:"agy-road-ref-plain",filter:["all",base,plain,["!",typed]],
    layout:{...textOnly,"text-size":10,"text-font":regular,"text-padding":2}},shield.id);
  map.addLayer({...shield, id:jpLayer, filter:["all",base,typed],
    layout:{...shield.layout, "icon-image":["concat","agy-jp-ref-",japanShieldKind],
      "icon-text-fit":"width","icon-size":0.75,"text-size":9,"text-font":primary,"text-padding":3,
      "text-keep-upright":true},
    paint:{"text-color":palette.white}}, shield.id);
  // Landuse polygons and relief geometry are not place labels. The
  // documented OpenMapTiles park & mountain_peak layers carry actual names.
  for (const [src, id] of Object.entries(naturalIds)) {
    map.addLayer({id,type:"symbol",source:shield.source,"source-layer":src,
      minzoom:src==="park"?12:10,filter:["any",["has","name:ja"],["has","name"]],
      layout:{"text-field":jaName,"text-font":regular,"text-size":zoomSize(10,10,17,11.5),
        "text-padding":3,"text-max-width":9,"symbol-sort-key":["coalesce",["get","rank"],100]}},
      "poi_r20");
  }
}

export function annotationInk(layer, color) {
  const src=layer["source-layer"];
  const id=layer.id;
  if (src==="waterway" || src==="water_name") return color("waterText");
  if (id==="poi_transit") return color("ink");
  if (id===naturalIds.park || id===naturalIds.mountain_peak) return color("natureText");
  if (src==="poi") return ["match",["get","class"],
    ["park","garden","cemetery"],color("natureText"),
    ["restaurant","cafe","fast_food","bar"],color("foodText"),color("muted")];
  if (src==="transportation_name" || id==="label_other" || id==="label_state") return color("muted");
  return color("ink");
}
