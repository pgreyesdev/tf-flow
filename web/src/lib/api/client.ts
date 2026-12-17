import "server-only";

import type { z } from "zod";

import { serverEnv } from "@/lib/env";

import {
  type ChatMessage,
  type DayForecast,
  dayForecastSchema,
  type Direction,
  errorBodySchema,
  type IncidentsNow,
  incidentsNowSchema,
  type ModelInfo,
  modelInfoSchema,
  type NetworkDay,
  networkDaySchema,
  type NetworkNow,
  networkNowSchema,
  type Place,
  placeSchema,
  type RoutePlan,
  routePlanSchema,
  type Station,
  stationSchema,
} from "./schemas";

export type ApiErrorKind =
  "not_found" | "out_of_range" | "rate_limited" | "unavailable" | "forbidden" | "invalid_response";

export class ApiError extends Error {
  constructor(
    readonly kind: ApiErrorKind,
    message: string,
    readonly retryAfter?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ApiError";
  }
}

/** Las previsiones solo cambian cuando se publica un modelo nuevo: se reutilizan unos minutos. */
const FORECAST_REVALIDATE_SECONDS = 600;
/** La API lee la DGT cada cinco minutos: no tiene sentido preguntarle mucho más a menudo. */
const INCIDENTS_REVALIDATE_SECONDS = 120;
const READ_TIMEOUT_MS = 10_000;
/** La primera previsión de una estación calcula su semana entera y en Fly puede tardar más. */
const FORECAST_TIMEOUT_MS = 25_000;
const CHAT_TIMEOUT_MS = 75_000;

const STATUS_KIND: Record<number, ApiErrorKind> = {
  403: "forbidden",
  404: "not_found",
  422: "out_of_range",
  429: "rate_limited",
};

async function errorFrom(response: Response): Promise<ApiError> {
  const kind = STATUS_KIND[response.status] ?? "unavailable";
  const body = errorBodySchema.safeParse(await response.json().catch(() => ({})));
  const detail = body.success ? body.data.detail : undefined;
  const message = typeof detail === "string" ? detail : `La API respondió ${response.status}`;
  const retryAfter = Number(response.headers.get("Retry-After")) || undefined;
  return new ApiError(kind, message, retryAfter);
}

async function request<T>(
  path: string,
  schema: z.ZodType<T>,
  init: RequestInit & { next?: { revalidate?: number } },
  timeoutMs: number,
): Promise<T> {
  const url = new URL(path, serverEnv().TFFLOW_API_URL);
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: { Accept: "application/json", ...init.headers },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (cause) {
    throw new ApiError("unavailable", "No se pudo conectar con la API", undefined, { cause });
  }
  if (!response.ok) {
    throw await errorFrom(response);
  }
  const parsed = schema.safeParse(await response.json().catch(() => undefined));
  if (!parsed.success) {
    throw new ApiError("invalid_response", `Respuesta inesperada de ${url.pathname}`);
  }
  return parsed.data;
}

const cached = { next: { revalidate: FORECAST_REVALIDATE_SECONDS } };

export function getStations(): Promise<Station[]> {
  return request("/api/v1/stations", stationSchema.array(), cached, READ_TIMEOUT_MS);
}

export function getModelInfo(): Promise<ModelInfo> {
  return request("/api/v1/model", modelInfoSchema, cached, READ_TIMEOUT_MS);
}

/** La hora actual en toda la red, para el mapa. Lee las previsiones ya calculadas. */
export function getNetworkNow(): Promise<NetworkNow> {
  return request("/api/v1/network/now", networkNowSchema, cached, FORECAST_TIMEOUT_MS);
}

/** Las 24 horas de un día en toda la red, para recorrer la isla por horas en la portada. */
export function getNetworkDay(date?: string): Promise<NetworkDay> {
  const query = date ? `?${new URLSearchParams({ date }).toString()}` : "";
  return request(`/api/v1/network/day${query}`, networkDaySchema, cached, FORECAST_TIMEOUT_MS);
}

/** Incidencias de tráfico de ahora mismo en Tenerife, según la DGT. */
export function getIncidents(): Promise<IncidentsNow> {
  return request(
    "/api/v1/incidents",
    incidentsNowSchema,
    { next: { revalidate: INCIDENTS_REVALIDATE_SECONDS } },
    READ_TIMEOUT_MS,
  );
}

/** Lugares que se pueden usar como origen o destino. Cambian solo con una versión nueva. */
export function getPlaces(): Promise<Place[]> {
  return request("/api/v1/places", placeSchema.array(), cached, READ_TIMEOUT_MS);
}

export interface RouteQuery {
  origin: string;
  destination: string;
  date?: string;
  hour?: number;
}

/** Rutas entre dos lugares. Llevan las incidencias del momento: se reutilizan poco tiempo. */
export function getRoutes({ origin, destination, date, hour }: RouteQuery): Promise<RoutePlan> {
  const query = new URLSearchParams({ origin, destination });
  if (date) {
    query.set("date", date);
  }
  if (hour !== undefined) {
    query.set("hour", String(hour));
  }
  return request(
    `/api/v1/routes?${query.toString()}`,
    routePlanSchema,
    { next: { revalidate: INCIDENTS_REVALIDATE_SECONDS } },
    FORECAST_TIMEOUT_MS,
  );
}

export function getDayForecast(
  stationId: number,
  direction: Direction,
  date?: string,
): Promise<DayForecast> {
  const query = new URLSearchParams({ direction: String(direction) });
  if (date) {
    query.set("date", date);
  }
  return request(
    `/api/v1/stations/${stationId}/forecast?${query.toString()}`,
    dayForecastSchema,
    cached,
    FORECAST_TIMEOUT_MS,
  );
}

/**
 * Abre la respuesta del asistente en streaming y devuelve el cuerpo tal cual (Server-Sent Events).
 * Los errores antes de empezar (token, límite, presupuesto) llegan como {@link ApiError}; los de a
 * mitad de respuesta, como un evento `error` dentro del propio flujo.
 */
export async function streamAssistant(
  messages: ChatMessage[],
  signal?: AbortSignal,
): Promise<ReadableStream<Uint8Array>> {
  const { TFFLOW_API_URL, TFFLOW_ASSISTANT_TOKEN: token } = serverEnv();
  const timeout = AbortSignal.timeout(CHAT_TIMEOUT_MS);
  let response: Response;
  try {
    response = await fetch(new URL("/api/v1/assistant/chat/stream", TFFLOW_API_URL), {
      method: "POST",
      cache: "no-store",
      headers: {
        Accept: "text/event-stream",
        "Content-Type": "application/json",
        ...(token ? { "X-Assistant-Token": token } : {}),
      },
      body: JSON.stringify({ messages }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (cause) {
    throw new ApiError("unavailable", "No se pudo conectar con la API", undefined, { cause });
  }
  if (!response.ok) {
    throw await errorFrom(response);
  }
  if (!response.body) {
    throw new ApiError("invalid_response", "El asistente respondió sin contenido");
  }
  return response.body;
}
