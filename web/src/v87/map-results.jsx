import React, { useEffect, useMemo, useState } from "react";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { MapStops } from "./walking.jsx";
import { filterMapPlaces, openingState } from "./map-hours.mjs";
import "./map-results.css";

export function useMapResults(places, signature, { expanded, route, category }) {
  const entries = useMemo(
    () => places.map((place) => [place, route || !expanded ? undefined : openingState(place)]),
    [signature, route, expanded],
  );
  const [requested, setOpenOnly] = useState(false);
  const [timestamp, setTime] = useState(Date.now);
  const showOpenNow = entries.some(([, state]) => state !== undefined);
  const hasSchedule = entries.some(([, state]) => typeof state === "function");
  const active = expanded && requested && showOpenNow;
  useEffect(() => {
    if (!expanded || !showOpenNow) setOpenOnly(false);
  }, [expanded, showOpenNow]);
  // No clock is needed for positions or a known status supplied by the result.
  // Weekly schedules change at minute boundaries in their own timezones.
  useEffect(() => {
    if (!expanded || !hasSchedule) return;
    let timeout;
    function tick() {
      const now = Date.now();
      setTime(now);
      timeout = setTimeout(tick, 60_000 - now % 60_000);
    }
    tick();
    return () => clearTimeout(timeout);
  }, [expanded, hasSchedule]);
  const visible = useMemo(() => {
    const selected = expanded
      ? entries.map(([place, state]) => ({
          ...place,
          openNow: typeof state === "function" ? state(timestamp) : state,
        }))
      : entries.map(([place]) => place);
    return filterMapPlaces(selected, category, active);
  }, [entries, expanded, timestamp, category, active]);
  // MapLibre need not reconcile unchanged pins at each schedule boundary.
  const visibleKey = active ? JSON.stringify(visible.map(({ key }) => key)) : '';
  return { visible, visibleKey, showOpenNow, active, setOpenOnly };
}

export function MapOpenNowFilter({ active, setOpenOnly, disabled }) {
  return (
    <div className="iui-map-open-filter">
      <Button
        type="button"
        size="md"
        color="primary"
        variant={active ? "solid" : "soft"}
        aria-pressed={active}
        disabled={disabled}
        onClick={() => setOpenOnly(!active)}
      >
        現在営業中
      </Button>
    </div>
  );
}

export function ExpandedMapResults({ places, selected, choose, disabled, showAvailability, route, openOnly }) {
  return (
    <div className="iui-map-results" aria-label="地図の結果">
      {!route && <div className="iui-map-result-count" role="status">
        {disabled ? "" : (places.length === 0 && openOnly ? "0か所（営業中の地点はありません）" : places.length + "か所")}
      </div>}
      {places.length > 0 &&
        <MapStops places={places} selected={selected} choose={choose} disabled={disabled} showAvailability={showAvailability} />}
    </div>
  );
}
