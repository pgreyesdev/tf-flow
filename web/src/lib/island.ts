import type { Level, NetworkDay, NetworkNow } from "@/lib/api/schemas";
import { TENERIFE_BOUNDS } from "@/lib/map";
import { stationKey } from "@/lib/stations";

/**
 * La isla viva de la portada: cada estación con su nivel en cada hora del día, para pintar las
 * carreteras y recorrer el día con el deslizador.
 */
export interface IslandStation {
  stationId: number;
  name: string;
  latitude: number;
  longitude: number;
  /** Sentido que peor va en el día, para abrir su previsión. */
  key: string;
  /** Nivel por hora (índice 0–23). Falta en las horas sin previsión. */
  levels: (Level | null)[];
  /** Riesgo de atasco fuerte por hora, de 0 a 1. */
  risks: (number | null)[];
}

export interface IslandDay {
  date: string;
  /** Horas con previsión. Con solo la hora actual, la portada no muestra el deslizador. */
  hours: number[];
  stations: IslandStation[];
}

const RANK: Record<Level, number> = { low: 0, medium: 1, high: 2 };
const HOURS = 24;

function inside(latitude: number, longitude: number): boolean {
  const b = TENERIFE_BOUNDS;
  return latitude >= b.south && latitude <= b.north && longitude >= b.west && longitude <= b.east;
}

interface Reading {
  hour: number;
  level: Level;
  risk: number;
}

function build(
  date: string,
  rows: { station: NetworkNow["stations"][number]["station"]; readings: Reading[] }[],
): IslandDay {
  const merged = new Map<number, IslandStation & { worst: number }>();
  const hours = new Set<number>();
  for (const { station, readings } of rows) {
    const { latitude, longitude } = station;
    if (latitude == null || longitude == null || !inside(latitude, longitude)) {
      continue;
    }
    let entry = merged.get(station.station_id);
    if (!entry) {
      entry = {
        stationId: station.station_id,
        name: station.name.trim() || `Estación ${station.station_id}`,
        latitude,
        longitude,
        key: stationKey(station),
        levels: Array.from({ length: HOURS }, () => null),
        risks: Array.from({ length: HOURS }, () => null),
        worst: -1,
      };
      merged.set(station.station_id, entry);
    }
    // Los dos sentidos comparten punto: en cada hora se pinta el que peor va.
    let worst = 0;
    for (const { hour, level, risk } of readings) {
      hours.add(hour);
      worst = Math.max(worst, risk);
      const current = entry.levels[hour];
      if (current == null || RANK[level] > RANK[current]) {
        entry.levels[hour] = level;
      }
      entry.risks[hour] = Math.max(entry.risks[hour] ?? 0, risk);
    }
    if (worst > entry.worst) {
      entry.worst = worst;
      entry.key = stationKey(station);
    }
  }
  const stations = [...merged.values()].map((entry) => {
    const { worst, ...station } = entry;
    void worst;
    return station;
  });
  return { date, hours: [...hours].sort((a, b) => a - b), stations };
}

export function islandFromDay(day: NetworkDay): IslandDay {
  return build(
    day.date,
    day.stations.map(({ station, hours }) => ({
      station,
      readings: hours.map((h) => ({ hour: h.hour, level: h.level, risk: h.probability_high })),
    })),
  );
}

/** Sin la previsión del día entero, la isla se pinta igual con la hora actual. */
export function islandFromNow(now: NetworkNow): IslandDay {
  const hour = Number(now.time.slice(11, 13));
  return build(
    now.time.slice(0, 10),
    now.stations.map(({ station, hour: h }) => ({
      station,
      readings: [{ hour, level: h.level, risk: h.probability_high }],
    })),
  );
}

export interface HourSummary {
  counts: Record<Level, number>;
  /** Estaciones con previsión en esa hora, de más a menos riesgo. */
  ranked: (IslandStation & { level: Level; risk: number })[];
  /** Cómo va la isla en conjunto, para la franja de colores del deslizador. */
  level: Level;
}

/** Con una de cada diez estaciones en atasco, la isla «va mal» a esa hora. */
const HIGH_SHARE = 0.1;
const MEDIUM_SHARE = 0.25;

export function hourSummary(stations: IslandStation[], hour: number): HourSummary {
  const counts: Record<Level, number> = { low: 0, medium: 0, high: 0 };
  const ranked: HourSummary["ranked"] = [];
  for (const station of stations) {
    const level = station.levels[hour];
    if (level == null) {
      continue;
    }
    counts[level] += 1;
    ranked.push({ ...station, level, risk: station.risks[hour] ?? 0 });
  }
  ranked.sort((a, b) => b.risk - a.risk);
  const total = ranked.length || 1;
  const level: Level =
    counts.high / total >= HIGH_SHARE
      ? "high"
      : (counts.high + counts.medium) / total >= MEDIUM_SHARE
        ? "medium"
        : "low";
  return { counts, ranked, level };
}

/** Distancia aproximada en km: sobra precisión para unos pocos kilómetros. */
export function distanceKm(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180;
  const x = (b[0] - a[0]) * Math.cos(((a[1] + b[1]) / 2) * rad);
  const y = b[1] - a[1];
  return Math.sqrt(x * x + y * y) * 111.32;
}

/** Un tramo de carretera se pinta con la estación más cercana si está a menos de esto. */
export const ROAD_RADIUS_KM = 3;

/**
 * Para cada tramo (su punto medio), la estación más cercana dentro de `radius`, o `-1` si no hay
 * ninguna: ese tramo no tiene medida y se queda con el azul de fondo.
 */
export function nearestStations(
  midpoints: [number, number][],
  stations: Pick<IslandStation, "stationId" | "latitude" | "longitude">[],
  radius = ROAD_RADIUS_KM,
): number[] {
  return midpoints.map((mid) => {
    let best = -1;
    let bestDistance = radius;
    for (const s of stations) {
      const d = distanceKm(mid, [s.longitude, s.latitude]);
      if (d < bestDistance) {
        bestDistance = d;
        best = s.stationId;
      }
    }
    return best;
  });
}

/** El punto de la mitad de una línea, para situar el tramo. */
export function midpoint(coordinates: [number, number][]): [number, number] {
  return coordinates[Math.floor(coordinates.length / 2)] ?? [0, 0];
}

/** Estaciones agrupadas por nivel en una hora, para las expresiones del mapa. */
export function idsByLevel(stations: IslandStation[], hour: number): Record<Level, number[]> {
  const groups: Record<Level, number[]> = { low: [], medium: [], high: [] };
  for (const station of stations) {
    const level = station.levels[hour];
    if (level != null) {
      groups[level].push(station.stationId);
    }
  }
  return groups;
}

/** La hora siguiente con previsión, volviendo a la primera al acabar el día. */
export function nextHour(hours: number[], hour: number): number {
  return hours.find((h) => h > hour) ?? hours[0] ?? hour;
}

/** La hora con previsión más cercana a `hour`. */
export function closestHour(hours: number[], hour: number): number {
  return hours.reduce(
    (best, h) => (Math.abs(h - hour) < Math.abs(best - hour) ? h : best),
    hours[0] ?? hour,
  );
}

/**
 * Color de cada tramo según el nivel de su estación, como expresión de MapLibre. Los grupos vacíos
 * se omiten porque `match` no admite listas vacías.
 */
export function levelColorExpression(
  groups: Record<Level, number[]>,
  colors: Record<Level, string>,
  fallback: string,
): unknown {
  const branches = (Object.keys(groups) as Level[]).flatMap((level) =>
    groups[level].length > 0 ? [groups[level], colors[level]] : [],
  );
  return branches.length > 0 ? ["match", ["get", "s"], ...branches, fallback] : fallback;
}

/** Filtro de MapLibre: los tramos de estas estaciones. */
export function stationFilter(ids: number[]): unknown {
  return ["in", ["get", "s"], ["literal", ids]];
}
