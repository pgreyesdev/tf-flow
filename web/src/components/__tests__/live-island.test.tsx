import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { IslandHero, loadIsland } from "@/components/landing/island-hero";
import { cameraPadding, hourText, LiveIsland } from "@/components/live-island";
import { getIncidents, getNetworkDay, getNetworkNow } from "@/lib/api/client";
import type { NetworkDay, Station } from "@/lib/api/schemas";
import { islandFromDay } from "@/lib/island";
import { hourly, INCIDENTS, STATIONS } from "@/test/fixtures";

type Handler = (event?: unknown) => void;

const maplibre = vi.hoisted(() => {
  const handlers = new Map<string, Handler>();
  const popup = { content: undefined as HTMLElement | undefined };
  const calls: unknown[][] = [];
  class FakeMap {
    static options: Record<string, unknown>;
    static layers: { id: string }[] = [];
    constructor(options: Record<string, unknown>) {
      FakeMap.options = options;
    }
    addSource() {}
    addLayer(layer: { id: string }) {
      FakeMap.layers.push(layer);
    }
    getCanvas() {
      return document.createElement("canvas");
    }
    on(type: string, layerOrHandler: string | Handler, handler?: Handler) {
      handlers.set(
        handler ? `${type}:${String(layerOrHandler)}` : type,
        handler ?? (layerOrHandler as Handler),
      );
    }
    remove() {}
    setPadding(padding: unknown) {
      calls.push(["setPadding", padding]);
    }
    getZoom() {
      return 9;
    }
    setZoom(zoom: number) {
      calls.push(["setZoom", zoom]);
    }
    easeTo(options: unknown) {
      calls.push(["easeTo", options]);
    }
    isMoving() {
      return false;
    }
    getBearing() {
      return 0;
    }
    setBearing(bearing: number) {
      calls.push(["setBearing", bearing]);
    }
    setPaintProperty(layer: string, name: string, value: unknown) {
      calls.push(["paint", layer, name, value]);
    }
    setFilter(layer: string, filter: unknown) {
      calls.push(["filter", layer, filter]);
    }
    getSource() {
      return { setData: (data: unknown) => calls.push(["data", data]) };
    }
  }
  class FakePopup {
    setLngLat() {
      return this;
    }
    setDOMContent(content: HTMLElement) {
      popup.content = content;
      return this;
    }
    addTo() {
      return this;
    }
  }
  return {
    handlers,
    popup,
    calls,
    FakeMap,
    module: { setWorkerUrl: vi.fn(), Map: FakeMap, Popup: FakePopup },
  };
});

vi.mock("maplibre-gl", () => maplibre.module);
const warning = vi.hoisted(() => ({ available: true }));
vi.mock("@/lib/warning-icon", () => ({
  WARNING_ICON: "alerta",
  addWarningIcon: () => warning.available,
}));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ alt }: { alt: string }) => <img alt={alt} />,
}));
vi.mock("@/lib/api/client", () => ({
  getNetworkDay: vi.fn(),
  getNetworkNow: vi.fn(),
  getIncidents: vi.fn(),
}));

const station: Station = { ...STATIONS[0]!, latitude: 28.05, longitude: -16.71 };
const NETWORK: NetworkDay = {
  date: "2026-10-27",
  stations: [
    {
      station,
      hours: Array.from({ length: 24 }, (_, h) => {
        const { level, probability_high, vehicles } = hourly("2026-10-27", h);
        return { hour: h, level, probability_high, vehicles };
      }),
    },
  ],
};
const DAY = islandFromDay(NETWORK);
const ROADS = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      properties: { r: 0 },
      geometry: {
        type: "LineString",
        coordinates: [
          [-16.71, 28.05],
          [-16.7, 28.06],
        ],
      },
    },
  ],
};

let reduceMotion = false;

beforeEach(() => {
  reduceMotion = false;
  warning.available = true;
  push.mockReset();
  maplibre.calls.length = 0;
  maplibre.FakeMap.layers = [];
  maplibre.handlers.clear();
  maplibre.popup.content = undefined;
  vi.stubGlobal("matchMedia", () => ({ matches: reduceMotion }));
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(JSON.stringify(ROADS)))),
  );
  vi.mocked(getIncidents).mockResolvedValue(INCIDENTS);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function loadMap() {
  await waitFor(() => expect(maplibre.handlers.has("load")).toBe(true));
  await act(async () => {
    maplibre.handlers.get("load")?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function filtersFor(layer: string) {
  return maplibre.calls.filter((c) => c[0] === "filter" && c[1] === layer);
}

describe("LiveIsland", () => {
  it("lights up the roads with the forecast and moves through the day", async () => {
    render(<LiveIsland day={DAY} incidents={INCIDENTS.incidents} currentHour={8} isToday={true} />);
    await loadMap();
    expect(maplibre.FakeMap.layers.map((l) => l.id)).toEqual(
      expect.arrayContaining(["roads-base", "roads-jam", "roads-flow-high", "incidents"]),
    );
    expect(screen.getByText("08:00", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Ahora")).toBeInTheDocument();
    expect(screen.getByRole("list", { name: /Estaciones por nivel/ })).toHaveTextContent(
      "Fluido: 0Denso: 0Atasco: 1",
    );
    // A las 8 hay atasco: la carretera de la estación 57 late en rojo.
    expect(filtersFor("roads-jam").at(-1)?.[2]).toEqual(["in", ["get", "s"], ["literal", [57]]]);
    expect(screen.getByRole("link", { name: /2 incidencias ahora/ })).toHaveAttribute(
      "href",
      "#incidencias",
    );

    fireEvent.change(screen.getByRole("slider", { name: "Hora del día" }), {
      target: { value: "3" },
    });
    expect(screen.getByText("03:00", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Hoy")).toBeInTheDocument();
    expect(filtersFor("roads-jam").at(-1)?.[2]).toEqual(["in", ["get", "s"], ["literal", []]]);

    fireEvent.click(screen.getByRole("button", { name: /Volver a ahora/ }));
    expect(screen.getByText("08:00", { selector: "p" })).toBeInTheDocument();
    expect(maplibre.calls).toContainEqual(["easeTo", expect.objectContaining({ pitch: 58 })]);
  });

  it("plays the day hour by hour", async () => {
    vi.useFakeTimers();
    try {
      render(<LiveIsland day={DAY} incidents={[]} currentHour={23} isToday={false} />);
      expect(screen.getByText("Previsión")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Reproducir el día" }));
      act(() => {
        vi.advanceTimersByTime(1100);
      });
      expect(screen.getByText("00:00", { selector: "p" })).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Pausar el día" }));
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(screen.getByText("00:00", { selector: "p" })).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens the forecast of a station from its popup", async () => {
    render(<LiveIsland day={DAY} incidents={INCIDENTS.incidents} currentHour={8} isToday />);
    await loadMap();
    act(() =>
      maplibre.handlers.get("click:stations")?.({ features: [{ properties: { stationId: 57 } }] }),
    );
    const content = maplibre.popup.content!;
    expect(content).toHaveTextContent("Los Cristianos");
    expect(content).toHaveTextContent("08:00 · Atasco · 88 % de riesgo de atasco");
    const link = within(content).getByText("Ver la previsión del día", { selector: "a" });
    fireEvent.click(link, { button: 0 });
    expect(push).toHaveBeenCalledWith("/prediccion?estacion=57%3A1");

    act(() =>
      maplibre.handlers.get("click:incidents")?.({
        features: [{ properties: { id: INCIDENTS.incidents[0]!.id } }],
      }),
    );
    expect(maplibre.popup.content).not.toBe(content);
    act(() => maplibre.handlers.get("click:stations")?.({ features: [] }));
    act(() => maplibre.handlers.get("mouseenter:stations")?.());
    act(() => maplibre.handlers.get("mouseleave:stations")?.());
    act(() => maplibre.handlers.get("mousedown")?.());
  });

  it("stays still with reduced motion and draws circles without the warning sign", async () => {
    reduceMotion = true;
    warning.available = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new Error("offline"))),
    );
    render(<LiveIsland day={DAY} incidents={[]} currentHour={8} isToday />);
    await loadMap();
    expect(maplibre.calls).toContainEqual(["setZoom", expect.any(Number)]);
    expect(maplibre.calls.some((c) => c[0] === "easeTo")).toBe(false);
    expect(maplibre.FakeMap.layers.find((l) => l.id === "incidents")).toMatchObject({
      type: "circle",
    });
  });

  it("hides the slider with only the current hour", () => {
    const single = { ...DAY, hours: [8] };
    render(<LiveIsland day={single} incidents={[]} currentHour={8} isToday />);
    expect(screen.queryByRole("slider")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Reproducir/ })).not.toBeInTheDocument();
  });

  it("explains when the browser cannot draw the island", async () => {
    maplibre.module.setWorkerUrl.mockImplementationOnce(() => {
      throw new Error("no WebGL");
    });
    render(<LiveIsland day={DAY} incidents={[]} currentHour={8} isToday />);
    expect(await screen.findByText(/no puede mostrar la isla en 3D/)).toBeInTheDocument();
  });

  it("leaves room for the title and the hour panel", () => {
    expect(cameraPadding(1440, 900).left).toBe(576);
    expect(cameraPadding(390, 700).top).toBe(238);
    expect(hourText(7)).toBe("07:00");
  });
});

describe("IslandHero", () => {
  it("prefers the whole day and falls back to the current hour", async () => {
    vi.mocked(getNetworkDay).mockResolvedValue(NETWORK);
    expect((await loadIsland("2026-10-27"))?.hours).toHaveLength(24);

    vi.mocked(getNetworkDay).mockRejectedValue(new Error("404"));
    vi.mocked(getNetworkNow).mockResolvedValue({
      time: "2026-10-27T08:00:00",
      stations: [{ station, hour: hourly("2026-10-27", 8) }],
    });
    expect((await loadIsland("2026-10-27"))?.hours).toEqual([8]);

    vi.mocked(getNetworkNow).mockRejectedValue(new Error("down"));
    expect(await loadIsland("2026-10-27")).toBeUndefined();
  });

  it("shows the title and leads to the map and the assistant", () => {
    render(<IslandHero today="2026-10-27" currentHour={8} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Mira el atasco antes de que exista",
    );
    expect(screen.getByRole("link", { name: /Elegir mi tramo/ })).toHaveAttribute(
      "href",
      "/prediccion",
    );
    expect(screen.getByRole("link", { name: /Preguntar al asistente/ })).toHaveAttribute(
      "href",
      "/asistente",
    );
  });
});
