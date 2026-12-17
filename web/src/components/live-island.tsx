"use client";

import "maplibre-gl/dist/maplibre-gl.css";

import type {
  FilterSpecification,
  GeoJSONSource,
  Map as MapLibreMap,
  StyleSpecification,
} from "maplibre-gl";
import { ArrowRight, Pause, Play, RotateCcw, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { incidentPopup, INCIDENT_COLOR, LEVEL_COLORS, TERRAIN } from "@/components/island-map";
import { LEVEL_CHIP, LevelIcon } from "@/components/level-badge";
import type { Incident, Level } from "@/lib/api/schemas";
import { formatPercent } from "@/lib/format";
import {
  closestHour,
  hourSummary,
  idsByLevel,
  type IslandDay,
  type IslandStation,
  levelColorExpression,
  midpoint,
  nearestStations,
  nextHour,
  stationFilter,
} from "@/lib/island";
import { LEVEL_INFO } from "@/lib/levels";
import { cx } from "@/lib/ui";
import { addWarningIcon, WARNING_ICON } from "@/lib/warning-icon";

/** Trazado de las carreteras principales (OpenStreetMap vía Overture), servido por la web. */
export const ROADS_URL = "/roads/tenerife.json";

/** Tramos sin estación cerca: un azul tenue, que no es ningún nivel. */
const UNMEASURED = "#1d4f7a";
const SEA = "#02060f";

/** La isla de noche: relieve oscuro con las cumbres algo más claras, y bruma en el horizonte. */
const STYLE: StyleSpecification = {
  version: 8,
  sources: { relief: TERRAIN, terrain: TERRAIN },
  layers: [
    { id: "sea", type: "background", paint: { "background-color": SEA } },
    {
      id: "relief",
      type: "color-relief",
      source: "relief",
      paint: {
        "color-relief-color": [
          "interpolate",
          ["linear"],
          ["elevation"],
          0,
          SEA,
          1,
          "#0a1626",
          500,
          "#0e1f33",
          1500,
          "#16283d",
          2400,
          "#223349",
          3200,
          "#3a4a60",
          3715,
          "#8ea3bd",
        ],
      },
    },
    {
      id: "hillshade",
      type: "hillshade",
      source: "relief",
      paint: {
        "hillshade-shadow-color": "#000000",
        "hillshade-highlight-color": "rgba(125,211,252,0.22)",
        "hillshade-accent-color": "#0b1a2c",
        "hillshade-exaggeration": 0.85,
      },
    },
  ],
  terrain: { source: "terrain", exaggeration: 1.6 },
  sky: {
    "sky-color": "#050b18",
    "horizon-color": "#0c2a4a",
    "fog-color": "#02060f",
    "sky-horizon-blend": 0.6,
    "horizon-fog-blend": 0.4,
    "fog-ground-blend": 0.35,
  },
};

const BOUNDS: [number, number, number, number] = [-16.93, 27.99, -16.11, 28.6];
const PITCH = 58;
const BEARING = -18;
/** Grados por segundo del giro lento de la isla mientras nadie la toca. */
const ORBIT_SPEED = 1.1;
/** Milisegundos por hora al reproducir el día. */
const PLAY_STEP_MS = 1100;

/**
 * Trazos que avanzan por la carretera. Cada paso desplaza el trazo un poco; el ritmo depende del
 * nivel: rápido si el tráfico es fluido y casi parado si hay atasco.
 */
const DASH_STEPS: number[][] = [
  [0, 4, 3],
  [0.5, 4, 2.5],
  [1, 4, 2],
  [1.5, 4, 1.5],
  [2, 4, 1],
  [2.5, 4, 0.5],
  [3, 4, 0],
  [0, 0.5, 3, 3.5],
  [0, 1, 3, 3],
  [0, 1.5, 3, 2.5],
  [0, 2, 3, 2],
  [0, 2.5, 3, 1.5],
  [0, 3, 3, 1],
  [0, 3.5, 3, 0.5],
];
const FLOW_MS: Record<Level, number> = { low: 45, medium: 110, high: 320 };

/** Margen para que la isla no quede tapada por el título ni por el panel de la hora. */
export function cameraPadding(width: number, height: number) {
  if (width >= 1024) {
    return { top: 60, bottom: 200, left: Math.round(width * 0.4), right: 300 };
  }
  return { top: Math.round(height * 0.34), bottom: 175, left: 8, right: 8 };
}

/** La isla inclinada se ve más pequeña que en planta: se acerca un poco al girarla. */
function tiltZoom(width: number): number {
  return width >= 1024 ? 0.45 : 0.75;
}

interface RoadData {
  type: "FeatureCollection";
  features: {
    type: "Feature";
    properties: { r: number; s?: number };
    geometry: { type: "LineString"; coordinates: [number, number][] };
  }[];
}

function stationsGeoJson(stations: IslandStation[], hour: number) {
  return {
    type: "FeatureCollection" as const,
    features: stations
      .filter((s) => s.levels[hour] != null)
      .map((s) => {
        const level = s.levels[hour] as Level;
        return {
          type: "Feature" as const,
          id: s.stationId,
          geometry: { type: "Point" as const, coordinates: [s.longitude, s.latitude] },
          properties: {
            stationId: s.stationId,
            color: LEVEL_COLORS[level],
            high: level === "high",
          },
        };
      }),
  };
}

function paragraph(text: string, className?: string): HTMLParagraphElement {
  const p = document.createElement("p");
  if (className) {
    p.className = className;
  }
  p.textContent = text;
  return p;
}

function stationPopup(station: IslandStation, hour: number): HTMLElement {
  const box = document.createElement("div");
  box.className = "space-y-1 text-night";
  box.append(paragraph(station.name, "font-bold"));
  const level = station.levels[hour];
  const risk = station.risks[hour];
  if (level) {
    const detail = risk == null ? "" : ` · ${formatPercent(risk)} de riesgo de atasco`;
    box.append(paragraph(`${hourText(hour)} · ${LEVEL_INFO[level].label}${detail}`));
  }
  const link = document.createElement("a");
  link.href = `/prediccion?${new URLSearchParams({ estacion: station.key }).toString()}`;
  link.className = "font-semibold text-accent-ink underline";
  link.textContent = "Ver la previsión del día";
  box.append(link);
  return box;
}

export function hourText(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** Barra de la franja: cada hora del día con el color de cómo va la isla entera. */
const STRIP: Record<Level, string> = {
  low: "bg-low/55",
  medium: "bg-medium/75",
  high: "bg-high",
};

export function LiveIsland({
  day,
  incidents,
  currentHour,
  isToday,
}: {
  day: IslandDay;
  incidents: Incident[];
  currentHour: number;
  isToday: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<MapLibreMap | undefined>(undefined);
  const ready = useRef(false);
  const initialHour = closestHour(day.hours, currentHour);
  const [hour, setHour] = useState(initialHour);
  const hourRef = useRef(hour);
  const [playing, setPlaying] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const router = useRouter();
  // El mapa se crea una sola vez: el router se lee desde aquí para no rehacerlo.
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const summaries = useMemo(
    () => Array.from({ length: 24 }, (_, h) => hourSummary(day.stations, h)),
    [day.stations],
  );
  const summary = summaries[hour] ?? hourSummary(day.stations, hour);
  const canSlide = day.hours.length > 1;

  /** Pinta en el mapa la hora elegida: el color de cada tramo, su latido y su ritmo. */
  const paint = useCallback(
    (map: MapLibreMap, h: number) => {
      const groups = idsByLevel(day.stations, h);
      const color = levelColorExpression(groups, LEVEL_COLORS, UNMEASURED) as string;
      for (const layer of ["roads-glow", "roads-core"]) {
        map.setPaintProperty(layer, "line-color", color);
      }
      map.setFilter("roads-jam", stationFilter(groups.high) as FilterSpecification);
      for (const level of ["low", "medium", "high"] as const) {
        map.setFilter(`roads-flow-${level}`, [
          "all",
          ["<=", ["get", "r"], 1],
          stationFilter(groups[level]),
        ] as FilterSpecification);
      }
      (map.getSource("stations") as GeoJSONSource | undefined)?.setData(
        stationsGeoJson(day.stations, h),
      );
    },
    [day.stations],
  );

  useEffect(() => {
    hourRef.current = hour;
    const map = mapRef.current;
    if (map && ready.current) {
      paint(map, hour);
    }
  }, [hour, paint]);

  useEffect(() => {
    if (!playing) {
      return;
    }
    const timer = window.setInterval(() => {
      setHour((h) => nextHour(day.hours, h));
    }, PLAY_STEP_MS);
    return () => window.clearInterval(timer);
  }, [playing, day.hours]);

  useEffect(() => {
    const element = container.current;
    if (!element) {
      return;
    }
    let map: MapLibreMap | undefined;
    let cancelled = false;
    let frame = 0;
    let visible = true;
    let orbiting = true;
    const byId = new Map(day.stations.map((s) => [s.stationId, s]));
    const incidentsById = new Map(incidents.map((i) => [i.id, i]));
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const navigate = (event: MouseEvent) => {
      const href = (event.target as HTMLElement).closest("a")?.getAttribute("href");
      if (!href?.startsWith("/") || event.button !== 0 || event.metaKey || event.ctrlKey) {
        return;
      }
      event.preventDefault();
      routerRef.current.push(href as Parameters<typeof routerRef.current.push>[0]);
    };
    const observer =
      typeof IntersectionObserver === "undefined"
        ? undefined
        : new IntersectionObserver(([entry]) => {
            visible = entry?.isIntersecting ?? true;
          });
    observer?.observe(element);

    const roads = fetch(ROADS_URL)
      .then((response) => (response.ok ? (response.json() as Promise<RoadData>) : undefined))
      .catch(() => undefined);

    void import("maplibre-gl")
      .then((maplibre) => {
        if (cancelled) {
          return;
        }
        maplibre.setWorkerUrl(
          new URL("maplibre-gl/dist/maplibre-gl-worker.mjs", import.meta.url).href,
        );
        const padding = cameraPadding(element.clientWidth, element.clientHeight);
        map = new maplibre.Map({
          container: element,
          style: STYLE,
          bounds: BOUNDS,
          fitBoundsOptions: { padding },
          pitch: reduceMotion ? PITCH : 0,
          bearing: reduceMotion ? BEARING : 25,
          minZoom: 7,
          maxZoom: 13,
          maxPitch: 75,
          maxBounds: [
            [-17.4, 27.7],
            [-15.7, 28.9],
          ],
          attributionControl: {
            compact: true,
            customAttribution: "Carreteras: © OpenStreetMap, Overture Maps",
          },
          cooperativeGestures: true,
          fadeDuration: reduceMotion ? 0 : 300,
          locale: {
            "NavigationControl.ZoomIn": "Acercar",
            "NavigationControl.ZoomOut": "Alejar",
            "NavigationControl.ResetBearing": "Orientar al norte",
            "CooperativeGesturesHandler.WindowsHelpText": "Usa Ctrl + rueda para hacer zoom",
            "CooperativeGesturesHandler.MacHelpText": "Usa ⌘ + rueda para hacer zoom",
            "CooperativeGesturesHandler.MobileHelpText": "Usa dos dedos para mover la isla",
          },
        });
        mapRef.current = map;
        // El margen se queda fijo: la isla gira y se acerca sin meterse bajo el título.
        map.setPadding(padding);
        map.on("resize", () => {
          map?.setPadding(cameraPadding(element.clientWidth, element.clientHeight));
        });
        const popup = new maplibre.Popup({ closeButton: true, maxWidth: "260px", offset: 10 });
        // En cuanto alguien toca la isla, deja de girar sola.
        for (const type of ["mousedown", "touchstart", "wheel"]) {
          map.on(type as "mousedown", () => {
            orbiting = false;
          });
        }

        map.on("load", () => {
          // Los créditos empiezan plegados: un botón «i» que no tapa la isla.
          const credits = element.querySelector(".maplibregl-ctrl-attrib");
          credits?.removeAttribute("open");
          credits?.classList.remove("maplibregl-compact-show");
          if (reduceMotion) {
            map?.setZoom(map.getZoom() + tiltZoom(element.clientWidth));
          }
          void roads.then((data) => {
            if (!map || cancelled) {
              return;
            }
            if (data) {
              const owners = nearestStations(
                data.features.map((f) => midpoint(f.geometry.coordinates)),
                day.stations,
              );
              data.features.forEach((f, i) => {
                f.properties.s = owners[i] ?? -1;
              });
            }
            addLayers(map, data ?? { type: "FeatureCollection", features: [] });
            ready.current = true;
            paint(map, hourRef.current);
            setLoaded(true);
          });

          map?.on("click", "stations", (event) => {
            const id = Number(event.features?.[0]?.properties.stationId);
            const station = byId.get(id);
            if (!map || !station) {
              return;
            }
            const content = stationPopup(station, hourRef.current);
            content.addEventListener("click", navigate);
            popup
              .setLngLat([station.longitude, station.latitude])
              .setDOMContent(content)
              .addTo(map);
          });
          map?.on("click", "incidents", (event) => {
            const incident = incidentsById.get(String(event.features?.[0]?.properties.id));
            if (!map || !incident) {
              return;
            }
            popup
              .setLngLat([incident.longitude, incident.latitude])
              .setDOMContent(incidentPopup(incident))
              .addTo(map);
          });
          for (const layer of ["stations", "incidents"]) {
            map?.on("mouseenter", layer, () => {
              map?.getCanvas().style.setProperty("cursor", "pointer");
            });
            map?.on("mouseleave", layer, () => {
              map?.getCanvas().style.removeProperty("cursor");
            });
          }

          if (reduceMotion || !map) {
            return;
          }
          map.easeTo({
            pitch: PITCH,
            bearing: BEARING,
            zoom: map.getZoom() + tiltZoom(element.clientWidth),
            duration: 2600,
            easing: (t) => 1 - Math.pow(1 - t, 3),
          });
          const start = performance.now();
          let last = start;
          const steps: Record<Level, number> = { low: -1, medium: -1, high: -1 };
          const tick = (now: number) => {
            frame = requestAnimationFrame(tick);
            if (!map || !ready.current || !visible || document.hidden) {
              last = now;
              return;
            }
            const elapsed = now - start;
            // El halo de los tramos con atasco late como un corazón acelerado.
            const beat = (Math.sin((elapsed / 900) * Math.PI * 2) + 1) / 2;
            map.setPaintProperty("roads-jam", "line-opacity", 0.25 + beat * 0.55);
            map.setPaintProperty("roads-glow", "line-opacity", 0.32 + beat * 0.12);
            map.setPaintProperty("stations-pulse", "circle-radius", 6 + (elapsed % 1800) / 110);
            map.setPaintProperty(
              "stations-pulse",
              "circle-opacity",
              0.5 * (1 - (elapsed % 1800) / 1800),
            );
            for (const level of ["low", "medium", "high"] as const) {
              const step = Math.floor(elapsed / FLOW_MS[level]) % DASH_STEPS.length;
              if (step !== steps[level]) {
                steps[level] = step;
                map.setPaintProperty(`roads-flow-${level}`, "line-dasharray", DASH_STEPS[step]);
              }
            }
            if (orbiting && elapsed > 2800 && !map.isMoving()) {
              map.setBearing(map.getBearing() + (ORBIT_SPEED * (now - last)) / 1000);
            }
            last = now;
          };
          frame = requestAnimationFrame(tick);
        });

        function addLayers(m: MapLibreMap, data: RoadData) {
          m.addSource("roads", { type: "geojson", data });
          const width = (r0: number[], r1: number[], r2: number[]) =>
            [
              "interpolate",
              ["linear"],
              ["zoom"],
              8,
              ["match", ["get", "r"], 0, r0[0], 1, r1[0], r2[0]],
              12,
              ["match", ["get", "r"], 0, r0[1], 1, r1[1], r2[1]],
            ] as unknown as number;
          const measured = ["!=", ["get", "s"], -1] as FilterSpecification;
          m.addLayer({
            id: "roads-base",
            type: "line",
            source: "roads",
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": UNMEASURED,
              "line-width": width([1.4, 4], [0.9, 2.6], [0.5, 1.4]),
              "line-opacity": 0.75,
            },
          });
          m.addLayer({
            id: "roads-glow",
            type: "line",
            source: "roads",
            filter: measured,
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": UNMEASURED,
              "line-width": width([7, 18], [5, 12], [3, 7]),
              "line-blur": width([5, 12], [4, 9], [2, 5]),
              "line-opacity": 0.38,
            },
          });
          m.addLayer({
            id: "roads-jam",
            type: "line",
            source: "roads",
            filter: stationFilter([]) as FilterSpecification,
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": LEVEL_COLORS.high,
              "line-width": width([14, 30], [10, 22], [6, 12]),
              "line-blur": width([10, 20], [8, 16], [4, 8]),
              "line-opacity": 0.5,
            },
          });
          m.addLayer({
            id: "roads-core",
            type: "line",
            source: "roads",
            filter: measured,
            layout: { "line-cap": "round", "line-join": "round" },
            paint: {
              "line-color": UNMEASURED,
              "line-width": width([1.8, 4.5], [1.3, 3.2], [0.8, 1.8]),
            },
          });
          for (const level of ["low", "medium", "high"] as const) {
            m.addLayer({
              id: `roads-flow-${level}`,
              type: "line",
              source: "roads",
              filter: stationFilter([]) as FilterSpecification,
              paint: {
                "line-color": "#ffffff",
                "line-width": width([1.2, 2.6], [1, 2], [0.6, 1.2]),
                "line-opacity": 0.75,
                "line-dasharray": DASH_STEPS[0],
              },
            });
          }

          m.addSource("stations", { type: "geojson", data: stationsGeoJson([], 0) });
          m.addLayer({
            id: "stations-pulse",
            type: "circle",
            source: "stations",
            filter: ["==", ["get", "high"], true],
            paint: {
              "circle-color": LEVEL_COLORS.high,
              "circle-radius": 9,
              "circle-opacity": 0.3,
              "circle-pitch-alignment": "viewport",
            },
          });
          m.addLayer({
            id: "stations",
            type: "circle",
            source: "stations",
            paint: {
              "circle-color": ["get", "color"],
              "circle-radius": ["interpolate", ["linear"], ["zoom"], 8, 2, 11, 5, 13, 8],
              "circle-stroke-color": "#02060f",
              "circle-stroke-width": ["interpolate", ["linear"], ["zoom"], 8, 0, 11, 1.5],
              "circle-pitch-alignment": "viewport",
            },
          });

          m.addSource("incidents", {
            type: "geojson",
            data: {
              type: "FeatureCollection",
              features: incidents.map((i) => ({
                type: "Feature",
                geometry: { type: "Point", coordinates: [i.longitude, i.latitude] },
                properties: { id: i.id },
              })),
            },
          });
          if (addWarningIcon(m)) {
            m.addLayer({
              id: "incidents",
              type: "symbol",
              source: "incidents",
              layout: {
                "icon-image": WARNING_ICON,
                "icon-size": ["interpolate", ["linear"], ["zoom"], 8, 0.75, 11, 1, 13, 1.3],
                "icon-allow-overlap": true,
                "icon-pitch-alignment": "viewport",
              },
            });
          } else {
            m.addLayer({
              id: "incidents",
              type: "circle",
              source: "incidents",
              paint: {
                "circle-color": "#ffffff",
                "circle-radius": 5,
                "circle-stroke-color": INCIDENT_COLOR,
                "circle-stroke-width": 3,
              },
            });
          }
        }

        map.on("error", (event) => {
          if (!("sourceId" in event)) {
            console.error(event.error);
          }
        });
      })
      .catch(() => setFailed(true));

    return () => {
      cancelled = true;
      ready.current = false;
      cancelAnimationFrame(frame);
      observer?.disconnect();
      map?.remove();
      map = undefined;
      mapRef.current = undefined;
    };
  }, [day.stations, incidents, paint]);

  const top = summary.ranked.slice(0, 4);
  const when = isToday ? (hour === currentHour ? "Ahora" : "Hoy") : "Previsión";

  return (
    <>
      <div
        ref={container}
        role="region"
        aria-label={`Tenerife en relieve con las carreteras coloreadas por el tráfico previsto a las ${hourText(hour)}`}
        className={cx(
          "live-island absolute inset-0 transition-opacity duration-1000",
          loaded ? "opacity-100" : "opacity-0",
        )}
      />
      {failed && (
        <p className="absolute inset-x-0 top-1/2 z-10 text-center text-ink-soft">
          Tu navegador no puede mostrar la isla en 3D.
        </p>
      )}

      {/* Ranking de la hora: solo en pantallas grandes, a la derecha de la isla. */}
      <aside
        aria-label={`Dónde hay más riesgo a las ${hourText(hour)}`}
        className="glass stagger-4 absolute top-6 right-6 z-20 hidden w-72 animate-rise bg-night/55 p-4 lg:block"
      >
        <p className="text-xs font-bold tracking-widest text-ink-soft uppercase">
          Más riesgo a las {hourText(hour)}
        </p>
        <ol className="mt-3 space-y-1">
          {top.map((s) => (
            <li key={s.stationId}>
              <Link
                href={{ pathname: "/prediccion", query: { estacion: s.key } }}
                className="flex items-center justify-between gap-3 rounded-xl px-2 py-1.5 transition-colors hover:bg-glass-strong"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <LevelIcon level={s.level} className={TEXT[s.level]} />
                  <span className="truncate text-sm font-semibold">{s.name}</span>
                </span>
                <span className="shrink-0 text-sm text-ink-soft tabular">
                  {formatPercent(s.risk)}
                </span>
              </Link>
            </li>
          ))}
        </ol>
        {incidents.length > 0 && (
          <a
            href="#incidencias"
            className="mt-3 flex items-center gap-2 rounded-xl border border-incident/40 bg-incident/10 px-3 py-2 text-sm font-semibold transition-colors hover:bg-incident/20"
          >
            <TriangleAlert aria-hidden="true" className="size-4 text-incident" />
            {incidents.length === 1
              ? "1 incidencia ahora"
              : `${incidents.length} incidencias ahora`}
          </a>
        )}
      </aside>

      {/* El panel de la hora: la franja del día y el deslizador. */}
      <div className="absolute inset-x-0 bottom-0 z-20 px-3 pb-3 sm:px-6 sm:pb-6">
        <div className="glass stagger-3 mx-auto max-w-5xl animate-rise bg-night/60 p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3 sm:gap-x-5">
            {canSlide && (
              <button
                type="button"
                onClick={() => setPlaying((p) => !p)}
                aria-pressed={playing}
                className="flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white text-night shadow-[0_0_30px_-4px] shadow-accent/70 transition-transform hover:scale-105 active:scale-95 sm:size-12"
              >
                {playing ? (
                  <Pause aria-hidden="true" className="size-5" />
                ) : (
                  <Play aria-hidden="true" className="size-5 translate-x-px" />
                )}
                <span className="sr-only">{playing ? "Pausar el día" : "Reproducir el día"}</span>
              </button>
            )}
            <div className="min-w-0">
              <p className="text-xs font-bold tracking-widest text-accent uppercase">{when}</p>
              <p
                aria-live="polite"
                className="font-display text-3xl leading-none font-bold tabular sm:text-5xl"
              >
                {hourText(hour)}
              </p>
            </div>
            {isToday && hour !== initialHour && (
              <button
                type="button"
                onClick={() => {
                  setPlaying(false);
                  setHour(initialHour);
                }}
                className="ml-auto inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-full px-3 text-sm font-semibold text-ink-soft transition-colors hover:bg-glass hover:text-ink sm:order-last sm:ml-0"
              >
                <RotateCcw aria-hidden="true" className="size-4" />
                <span className="max-sm:sr-only">Volver a ahora</span>
              </button>
            )}
            <ul
              aria-label={`Estaciones por nivel a las ${hourText(hour)}`}
              className="flex w-full flex-wrap gap-1.5 sm:ml-auto sm:w-auto"
            >
              {(["low", "medium", "high"] as const).map((level) => (
                <li
                  key={level}
                  className={cx(
                    "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold tabular sm:gap-1.5 sm:px-2.5 sm:text-sm",
                    LEVEL_CHIP[level],
                  )}
                >
                  <LevelIcon level={level} />
                  {LEVEL_INFO[level].label}: {summary.counts[level]}
                </li>
              ))}
            </ul>
          </div>

          {canSlide && (
            <div className="relative mt-3 sm:mt-4">
              <div aria-hidden="true" className="grid h-7 grid-cols-24 gap-px sm:gap-0.5">
                {summaries.map((s, h) => (
                  <span
                    key={h}
                    className={cx(
                      "rounded-[3px] transition-all duration-300",
                      day.hours.includes(h) ? STRIP[s.level] : "bg-glass",
                      h === hour ? "scale-y-125 ring-2 ring-white" : "opacity-80",
                    )}
                  />
                ))}
              </div>
              <input
                type="range"
                min={day.hours[0]}
                max={day.hours.at(-1)}
                step={1}
                value={hour}
                onChange={(event) => {
                  setPlaying(false);
                  setHour(closestHour(day.hours, Number(event.target.value)));
                }}
                aria-label="Hora del día"
                aria-valuetext={`${hourText(hour)}, ${LEVEL_INFO[summary.level].label.toLowerCase()} en la isla`}
                className="hour-range absolute inset-0 h-7 w-full cursor-pointer"
              />
              <div
                aria-hidden="true"
                className="mt-1.5 flex justify-between text-xs text-ink-soft tabular"
              >
                <span>00:00</span>
                <span>06:00</span>
                <span>12:00</span>
                <span>18:00</span>
                <span>23:00</span>
              </div>
            </div>
          )}

          {top[0] && (
            <Link
              href={{ pathname: "/prediccion", query: { estacion: top[0].key } }}
              className="group mt-3 hidden items-center gap-2 text-sm text-ink-soft sm:flex lg:hidden"
            >
              <span className="truncate">
                Más riesgo: <strong className="text-ink">{top[0].name}</strong> (
                {formatPercent(top[0].risk)})
              </span>
              <ArrowRight
                aria-hidden="true"
                className="size-4 shrink-0 transition-transform group-hover:translate-x-1"
              />
            </Link>
          )}
        </div>
      </div>
    </>
  );
}

const TEXT: Record<Level, string> = { low: "text-low", medium: "text-medium", high: "text-high" };
