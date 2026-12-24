// Explicit facts from a map result only: never infer opening hours from a name,
// category, prose or other OpenLang elements. A schedule is a complete weekly
// table in the place's timezone. Unlisted weekdays are closed.
const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
const time = (value, end = false) => {
  if (end && value === "24:00") return 1440;
  if (typeof value !== "string" || !/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/.test(value)) return NaN;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
};

export function compileOpeningHours(timeZone, rows) {
  if (typeof timeZone !== "string" || !timeZone || /^[+-]/.test(timeZone) || !Array.isArray(rows)) return null;
  const daily = days.map(() => []);
  for (const row of rows) {
    if (!Array.isArray(row) || row.length !== 3) return null;
    const day = days.indexOf(row[0]);
    const from = time(row[1]);
    const to = time(row[2], true);
    if (day < 0 || !Number.isFinite(from) || !Number.isFinite(to) || from === to) return null;
    if (from < to) daily[day].push([from, to]);
    else {
      daily[day].push([from, 1440]);
      if (to > 0) daily[(day + 1) % 7].push([0, to]);
    }
  }
  let formatter;
  try {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hourCycle: "h23",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return null;
  }
  return (timestamp) => {
    const parts = formatter.formatToParts(timestamp);
    const day = days.indexOf(parts.find(({ type }) => type === "weekday")?.value.toLowerCase());
    const minute = Number(parts.find(({ type }) => type === "hour")?.value) * 60
      + Number(parts.find(({ type }) => type === "minute")?.value);
    return daily[day]?.some(([from, to]) => minute >= from && minute < to);
  };
}

export function openingState(place) {
  if (typeof place.openNow === "boolean") return place.openNow;
  const schedule = compileOpeningHours(place.timeZone, place.openingHours);
  return schedule ?? undefined;
}

export function filterMapPlaces(places, category, openOnly) {
  return places.filter((place) =>
    (category === "all" || place.category === category)
    && (!openOnly || place.openNow === true),
  );
}
