import {
  ApiError,
  getDayForecast,
  getModelInfo,
  getIncidents,
  getPlaces,
  getRoutes,
  getNetworkDay,
  getNetworkNow,
  getStations,
  streamAssistant,
} from "@/lib/api/client";
import { getHomeData } from "@/lib/api/featured";
import { dayForecast, INCIDENTS, MODEL, ROUTE_PLAN, STATIONS } from "@/test/fixtures";

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function mockFetch(handler: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const fetchMock = vi.fn((input: string | URL | Request, init?: RequestInit) =>
    Promise.resolve(handler(new URL(String(input)), init ?? {})),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

beforeEach(() => {
  vi.stubEnv("TFFLOW_API_URL", "http://api.test");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("API client", () => {
  it("asks for the whole network on a given day", async () => {
    const station = { ...STATIONS[0]!, latitude: 28.05, longitude: -16.71 };
    const hours = [{ hour: 8, vehicles: 3000, level: "high", probability_high: 0.9 }];
    const fetchMock = mockFetch(() => json({ date: "2026-10-27", stations: [{ station, hours }] }));
    const day = await getNetworkDay("2026-10-27");
    expect(day.stations[0]?.hours[0]?.level).toBe("high");
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      "http://api.test/api/v1/network/day?date=2026-10-27",
    );
    await getNetworkDay();
    expect(String(fetchMock.mock.calls[1]?.[0])).toBe("http://api.test/api/v1/network/day");
  });

  it("validates and returns the stations", async () => {
    const fetchMock = mockFetch(() => json(STATIONS));
    await expect(getStations()).resolves.toEqual(STATIONS);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe("http://api.test/api/v1/stations");
    expect(init).toMatchObject({ next: { revalidate: 600 } });
  });

  it("asks for a day forecast with direction and date", async () => {
    const forecast = dayForecast();
    const fetchMock = mockFetch(() => json(forecast));
    await expect(getDayForecast(57, -1, "2026-10-27")).resolves.toEqual(forecast);
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "http://api.test/api/v1/stations/57/forecast?direction=-1&date=2026-10-27",
    );
    await getDayForecast(57, 1);
    expect(String(fetchMock.mock.calls[1]![0])).toMatch(/forecast\?direction=1$/);
  });

  it("returns the model info", async () => {
    mockFetch(() => json(MODEL));
    await expect(getModelInfo()).resolves.toEqual(MODEL);
  });

  it("reads the whole network at the current hour, with coordinates", async () => {
    const station = { ...STATIONS[0]!, latitude: 28.448319, longitude: -16.27364 };
    const network = {
      time: "2026-10-28T08:00:00",
      stations: [{ station, hour: dayForecast().hours[8] }],
    };
    const fetchMock = mockFetch(() => json(network));
    await expect(getNetworkNow()).resolves.toEqual(network);
    expect(String(fetchMock.mock.calls[0]![0])).toBe("http://api.test/api/v1/network/now");
  });

  it("reads the places and the routes between two of them", async () => {
    const places = [ROUTE_PLAN.origin];
    let fetchMock = mockFetch(() => json(places));
    await expect(getPlaces()).resolves.toEqual(places);
    expect(String(fetchMock.mock.calls[0]![0])).toBe("http://api.test/api/v1/places");

    fetchMock = mockFetch(() => json(ROUTE_PLAN));
    await expect(getRoutes({ origin: "a", destination: "b" })).resolves.toEqual(ROUTE_PLAN);
    await getRoutes({ origin: "a", destination: "b", date: "2026-10-28", hour: 0 });
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "http://api.test/api/v1/routes?origin=a&destination=b",
    );
    expect(String(fetchMock.mock.calls[1]![0])).toBe(
      "http://api.test/api/v1/routes?origin=a&destination=b&date=2026-10-28&hour=0",
    );
  });

  it("reads the live incidents", async () => {
    const fetchMock = mockFetch(() => json(INCIDENTS));
    await expect(getIncidents()).resolves.toEqual(INCIDENTS);
    expect(String(fetchMock.mock.calls[0]![0])).toBe("http://api.test/api/v1/incidents");
  });

  it.each([
    [404, "not_found"],
    [422, "out_of_range"],
    [429, "rate_limited"],
    [403, "forbidden"],
    [503, "unavailable"],
    [500, "unavailable"],
  ] as const)("maps HTTP %i to %s", async (status, kind) => {
    mockFetch(() => json({ detail: "motivo" }, status, { "Retry-After": "12" }));
    const error = await getStations().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ kind, message: "motivo", retryAfter: 12 });
  });

  it("describes errors without a readable body", async () => {
    mockFetch(() => new Response("<html>", { status: 502 }));
    await expect(getStations()).rejects.toMatchObject({
      kind: "unavailable",
      message: "La API respondió 502",
      retryAfter: undefined,
    });
  });

  it("rejects answers with an unexpected shape", async () => {
    mockFetch(() => json([{ station_id: "57" }]));
    await expect(getStations()).rejects.toMatchObject({ kind: "invalid_response" });
  });

  it("reports a network failure as unavailable", async () => {
    mockFetch(() => Promise.reject(new TypeError("fetch failed")));
    await expect(getStations()).rejects.toMatchObject({ kind: "unavailable" });
  });

  it("opens the assistant stream and sends the token only when configured", async () => {
    const fetchMock = mockFetch(
      () => new Response('data: {"type":"delta","text":"Hola"}\n\n', { status: 200 }),
    );
    const messages = [{ role: "user" as const, content: "¿Hola?" }];

    const body = await streamAssistant(messages);
    expect(await new Response(body).text()).toBe('data: {"type":"delta","text":"Hola"}\n\n');
    expect(String(fetchMock.mock.calls[0]![0])).toBe(
      "http://api.test/api/v1/assistant/chat/stream",
    );
    let init = fetchMock.mock.calls[0]![1]!;
    expect(init.method).toBe("POST");
    expect(init.headers).not.toHaveProperty("X-Assistant-Token");
    expect(JSON.parse(String(init.body))).toEqual({ messages });

    vi.stubEnv("TFFLOW_ASSISTANT_TOKEN", "secreto");
    const visitor = new AbortController();
    await streamAssistant(messages, visitor.signal);
    init = fetchMock.mock.calls[1]![1]!;
    expect(init.headers).toHaveProperty("X-Assistant-Token", "secreto");
    visitor.abort();
    expect(init.signal?.aborted).toBe(true);
  });

  it("reports assistant errors before the stream starts", async () => {
    mockFetch(() => json({ detail: "sin presupuesto" }, 503));
    await expect(streamAssistant([{ role: "user", content: "a" }])).rejects.toMatchObject({
      kind: "unavailable",
      message: "sin presupuesto",
    });
    mockFetch(() => Promise.reject(new TypeError("fetch failed")));
    await expect(streamAssistant([{ role: "user", content: "a" }])).rejects.toMatchObject({
      kind: "unavailable",
    });
    mockFetch(() => new Response(null, { status: 200 }));
    await expect(streamAssistant([{ role: "user", content: "a" }])).rejects.toMatchObject({
      kind: "invalid_response",
    });
  });

  it("refuses a malformed API address", async () => {
    vi.stubEnv("TFFLOW_API_URL", "ftp://api.test");
    await expect(getStations()).rejects.toThrow();
  });
});

describe("home data", () => {
  const TODAY = "2026-10-27";

  function api(forecastStatus = 200) {
    return mockFetch((url) => {
      if (url.pathname.endsWith("/stations")) return json(STATIONS);
      if (url.pathname.endsWith("/model")) return json(MODEL);
      const id = Number(url.pathname.split("/")[4]);
      const direction = Number(url.searchParams.get("direction"));
      const station = STATIONS.find((s) => s.station_id === id && s.direction === direction)!;
      const date = url.searchParams.get("date") ?? TODAY;
      return forecastStatus === 200 ? json(dayForecast(date, station)) : json({}, forecastStatus);
    });
  }

  it("features the configured station", async () => {
    vi.stubEnv("TFFLOW_FEATURED_STATION", "57:-1");
    api();
    const data = await getHomeData(TODAY);
    expect(data.outlook?.forecast.station).toEqual(STATIONS[1]);
    expect(data.outlook?.forecast.date).toBe(TODAY);
    expect(data.outlook?.days.map((d) => d.date)).toEqual([
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
      "2026-11-02",
    ]);
    expect(data.model).toEqual(MODEL);
  });

  it("falls back to the first station in order", async () => {
    api();
    expect((await getHomeData(TODAY)).outlook?.forecast.station).toEqual(STATIONS[2]);
  });

  it("still renders when the forecast fails", async () => {
    api(503);
    const data = await getHomeData(TODAY);
    expect(data.stations).toHaveLength(3);
    expect(data.outlook).toBeUndefined();
  });

  it("still renders when the API is down", async () => {
    mockFetch(() => Promise.reject(new TypeError("fetch failed")));
    await expect(getHomeData()).resolves.toEqual({
      stations: [],
      outlook: undefined,
      model: undefined,
    });
  });
});
