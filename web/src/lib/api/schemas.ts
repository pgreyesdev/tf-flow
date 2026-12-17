/** Esquemas de las respuestas de la API. Se validan al llegar: la web no confía en su forma. */
import { z } from "zod";

export const LEVELS = ["low", "medium", "high"] as const;
export const levelSchema = z.enum(LEVELS);
export type Level = z.infer<typeof levelSchema>;

export const directionSchema = z.union([z.literal(-1), z.literal(0), z.literal(1)]);
export type Direction = z.infer<typeof directionSchema>;

/** Fecha y hora local sin zona, tal como la devuelve la API. */
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/);
const isoDate = z.iso.date();

export const stationSchema = z.object({
  station_id: z.number().int().positive(),
  direction: directionSchema,
  direction_label: z.string(),
  name: z.string(),
  // Del catálogo de estaciones del Cabildo. Faltan en modelos antiguos o si no constan.
  latitude: z.number().min(-90).max(90).nullish(),
  longitude: z.number().min(-180).max(180).nullish(),
});
export type Station = z.infer<typeof stationSchema>;

export const factorSchema = z.object({
  feature: z.string(),
  label: z.string(),
  contribution: z.number(),
});
export type Factor = z.infer<typeof factorSchema>;

export const hourlyForecastSchema = z.object({
  time: localDateTime,
  vehicles: z.number().nonnegative(),
  level: levelSchema,
  probability_high: z.number().min(0).max(1),
  factors: z.array(factorSchema),
});
export type HourlyForecast = z.infer<typeof hourlyForecastSchema>;

export const dayForecastSchema = z.object({
  station: stationSchema,
  date: isoDate,
  timezone: z.string(),
  data_until: localDateTime,
  hours: z.array(hourlyForecastSchema),
  worst_hour: hourlyForecastSchema,
});
export type DayForecast = z.infer<typeof dayForecastSchema>;

export const networkNowSchema = z.object({
  time: localDateTime,
  stations: z.array(z.object({ station: stationSchema, hour: hourlyForecastSchema })),
});
export type NetworkNow = z.infer<typeof networkNowSchema>;

export const hourLevelSchema = z.object({
  hour: z.number().int().min(0).max(23),
  vehicles: z.number().nonnegative(),
  level: levelSchema,
  probability_high: z.number().min(0).max(1),
});

export const networkDaySchema = z.object({
  date: isoDate,
  stations: z.array(z.object({ station: stationSchema, hours: z.array(hourLevelSchema) })),
});
export type NetworkDay = z.infer<typeof networkDaySchema>;

export const INCIDENT_KINDS = [
  "accident",
  "congestion",
  "works",
  "obstruction",
  "restriction",
  "weather",
  "other",
] as const;

export const incidentSchema = z.object({
  id: z.string(),
  kind: z.enum(INCIDENT_KINDS),
  label: z.string(),
  details: z.array(z.string()),
  road: z.string().nullish(),
  kilometer: z.number().nullish(),
  municipality: z.string().nullish(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  start: z.iso.datetime({ offset: true }).nullish(),
  end: z.iso.datetime({ offset: true }).nullish(),
});
export type Incident = z.infer<typeof incidentSchema>;

export const incidentsNowSchema = z.object({
  available: z.boolean(),
  updated: z.iso.datetime({ offset: true }).nullish(),
  source: z.string(),
  incidents: z.array(incidentSchema),
});
export type IncidentsNow = z.infer<typeof incidentsNowSchema>;

export const placeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string(),
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
});
export type Place = z.infer<typeof placeSchema>;

export const routeStationSchema = z.object({
  station_id: z.number().int().positive(),
  name: z.string(),
  latitude: z.number(),
  longitude: z.number(),
  passing: localDateTime,
  level: levelSchema,
  probability_high: z.number().min(0).max(1),
});
export type RouteStation = z.infer<typeof routeStationSchema>;

export const routeOptionSchema = z.object({
  name: z.string(),
  roads: z.array(z.string()),
  distance_km: z.number().nonnegative(),
  duration_minutes: z.number().nonnegative(),
  geometry: z.array(z.tuple([z.number(), z.number()])).min(2),
  stations: z.array(routeStationSchema),
  incidents: z.array(incidentSchema),
  closed: z.boolean(),
  score_minutes: z.number(),
  recommended: z.boolean(),
});
export type RouteOption = z.infer<typeof routeOptionSchema>;

export const routePlanSchema = z.object({
  origin: placeSchema,
  destination: placeSchema,
  departure: localDateTime,
  source: z.string(),
  routes: z.array(routeOptionSchema),
});
export type RoutePlan = z.infer<typeof routePlanSchema>;

export const modelInfoSchema = z.object({
  data_until: localDateTime,
  high_threshold: z.number(),
  metrics: z.record(z.string(), z.number()),
});
export type ModelInfo = z.infer<typeof modelInfoSchema>;

export const chatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(1000),
});
export type ChatMessage = z.infer<typeof chatMessageSchema>;

/** Eventos de `POST /assistant/chat/stream`: la respuesta llega a trozos según se genera. */
export const chatEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tool"), name: z.string() }),
  z.object({ type: z.literal("delta"), text: z.string() }),
  z.object({ type: z.literal("replace"), text: z.string() }),
  z.object({
    type: z.literal("done"),
    tools_used: z.array(z.string()),
    tokens_used: z.number().int().nonnegative(),
  }),
  z.object({ type: z.literal("error"), detail: z.string() }),
]);
export type ChatEvent = z.infer<typeof chatEventSchema>;

export const errorBodySchema = z.object({ detail: z.unknown() }).partial();
