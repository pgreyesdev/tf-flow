import type { NetworkDay, NetworkNow, Station } from "@/lib/api/schemas";
import {
  closestHour,
  distanceKm,
  hourSummary,
  idsByLevel,
  islandFromDay,
  islandFromNow,
  levelColorExpression,
  midpoint,
  nearestStations,
  nextHour,
  stationFilter,
} from "@/lib/island";
import { hourly, STATIONS } from "@/test/fixtures";

const up: Station = { ...STATIONS[0]!, latitude: 28.05, longitude: -16.71 };
const down: Station = { ...STATIONS[1]!, latitude: 28.05, longitude: -16.71 };
const nowhere: Station = { ...STATIONS[2]!, latitude: 40, longitude: -3 };

function hours(risk: (h: number) => number) {
  return Array.from({ length: 24 }, (_, hour) => {
    const p = risk(hour);
    return {
      hour,
      vehicles: 100,
      level: p > 0.5 ? ("high" as const) : p > 0.2 ? ("medium" as const) : ("low" as const),
      probability_high: p,
    };
  });
}

const DAY: NetworkDay = {
  date: "2026-10-27",
  stations: [
    { station: up, hours: hours((h) => (h === 8 ? 0.3 : 0.05)) },
    { station: down, hours: hours((h) => (h === 8 ? 0.9 : 0.1)) },
    { station: nowhere, hours: hours(() => 0.9) },
  ],
};

describe("islandFromDay", () => {
  it("merges both directions, keeping the worst one at each hour", () => {
    const island = islandFromDay(DAY);
    expect(island.hours).toHaveLength(24);
    expect(island.stations).toHaveLength(1);
    const [station] = island.stations;
    expect(station?.levels[8]).toBe("high");
    expect(station?.risks[8]).toBe(0.9);
    expect(station?.levels[0]).toBe("low");
    expect(station?.risks[0]).toBe(0.1);
    // Abre la previsión del sentido que peor va en el día.
    expect(station?.key).toBe("57:-1");
  });

  it("names stations without a name", () => {
    const blank = { ...up, name: "  " };
    const island = islandFromDay({ ...DAY, stations: [{ station: blank, hours: hours(() => 0) }] });
    expect(island.stations[0]?.name).toBe("Estación 57");
  });

  it("skips stations without coordinates", () => {
    const island = islandFromDay({
      ...DAY,
      stations: [{ station: STATIONS[2]!, hours: hours(() => 0) }],
    });
    expect(island.stations).toEqual([]);
  });
});

describe("islandFromNow", () => {
  it("keeps only the current hour", () => {
    const now: NetworkNow = {
      time: "2026-10-27T08:00:00",
      stations: [{ station: up, hour: hourly("2026-10-27", 8) }],
    };
    const island = islandFromNow(now);
    expect(island.date).toBe("2026-10-27");
    expect(island.hours).toEqual([8]);
    expect(island.stations[0]?.levels[8]).toBe("high");
    expect(island.stations[0]?.levels[9]).toBeNull();
  });
});

describe("hourSummary", () => {
  const stations = islandFromDay({
    date: "2026-10-27",
    stations: Array.from({ length: 10 }, (_, i) => ({
      station: { ...up, station_id: i + 1, longitude: -16.7 + i / 100 },
      hours: hours((h) => (h === 8 && i < 2 ? 0.9 : h === 14 && i < 3 ? 0.3 : 0.01)),
    })),
  }).stations;

  it("counts levels and ranks the stations by risk", () => {
    const rush = hourSummary(stations, 8);
    expect(rush.counts).toEqual({ low: 8, medium: 0, high: 2 });
    expect(rush.ranked[0]?.risk).toBe(0.9);
    expect(rush.level).toBe("high");
    expect(hourSummary(stations, 14).level).toBe("medium");
    expect(hourSummary(stations, 3).level).toBe("low");
  });

  it("is calm with nothing to show", () => {
    expect(hourSummary([], 8)).toEqual({
      counts: { low: 0, medium: 0, high: 0 },
      ranked: [],
      level: "low",
    });
  });

  it("groups station ids by level", () => {
    expect(idsByLevel(stations, 8).high).toEqual([1, 2]);
    expect(
      idsByLevel(islandFromNow({ time: "2026-10-27T08:00:00", stations: [] }).stations, 8),
    ).toEqual({ low: [], medium: [], high: [] });
  });
});

describe("roads", () => {
  it("measures short distances in kilometres", () => {
    expect(distanceKm([-16.71, 28.05], [-16.71, 28.06])).toBeCloseTo(1.11, 1);
  });

  it("gives each road its nearest station within the radius", () => {
    const stations = [
      { stationId: 1, latitude: 28.05, longitude: -16.71 },
      { stationId: 2, latitude: 28.1, longitude: -16.71 },
    ];
    expect(
      nearestStations(
        [
          [-16.71, 28.06],
          [-16.71, 28.09],
          [-16.2, 28.5],
        ],
        stations,
      ),
    ).toEqual([1, 2, -1]);
  });

  it("finds the middle of a line", () => {
    expect(
      midpoint([
        [0, 0],
        [1, 1],
        [2, 2],
      ]),
    ).toEqual([1, 1]);
    expect(midpoint([])).toEqual([0, 0]);
  });

  it("builds map expressions without empty groups", () => {
    const colors = { low: "g", medium: "a", high: "r" };
    expect(levelColorExpression({ low: [1], medium: [], high: [2, 3] }, colors, "x")).toEqual([
      "match",
      ["get", "s"],
      [1],
      "g",
      [2, 3],
      "r",
      "x",
    ]);
    expect(levelColorExpression({ low: [], medium: [], high: [] }, colors, "x")).toBe("x");
    expect(stationFilter([4])).toEqual(["in", ["get", "s"], ["literal", [4]]]);
  });
});

describe("hours", () => {
  it("steps through the day and wraps around", () => {
    expect(nextHour([6, 7, 8], 7)).toBe(8);
    expect(nextHour([6, 7, 8], 8)).toBe(6);
    expect(nextHour([], 8)).toBe(8);
  });

  it("finds the closest hour with a forecast", () => {
    expect(closestHour([8], 22)).toBe(8);
    expect(closestHour([0, 12, 23], 14)).toBe(12);
    expect(closestHour([], 5)).toBe(5);
  });
});
