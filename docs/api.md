# API

La API sirve las previsiones del modelo final. Todas las rutas cuelgan de `/api/v1` y solo admiten
`GET`. Fuera de producción, la documentación interactiva está en `/docs`.

| Ruta | Qué devuelve |
| --- | --- |
| `GET /health` | Estado del servicio y si el modelo está cargado |
| `GET /stations` | Estaciones y sentidos con previsión |
| `GET /stations/{id}/forecast?direction=1&date=AAAA-MM-DD` | Previsión hora a hora de un día |
| `GET /network/now` | Previsión de la hora actual en las estaciones con coordenadas, para el mapa |
| `GET /network/day?date=AAAA-MM-DD` | Las 24 horas de un día en las estaciones con coordenadas, para recorrer la isla por horas en la portada |
| `GET /incidents` | Incidencias de tráfico activas en Tenerife según la DGT ([ADR 0011](adr/0011-incidencias-dgt.md)) |
| `GET /places` | Lugares que se pueden usar como origen o destino de una ruta |
| `GET /routes?origin=…&destination=…&date=AAAA-MM-DD&hour=8` | Rutas alternativas con la previsión de sus aforos y las incidencias ([ADR 0012](adr/0012-rutas-alternativas.md)) |
| `GET /model` | Último dato con el que se entrenó, umbral de aviso y métricas en test |
| `POST /assistant/chat` | Respuesta del asistente conversacional ([ADR 0009](adr/0009-asistente-openai.md)) |
| `POST /assistant/chat/stream` | La misma respuesta, en streaming según la genera el modelo |

## Incidencias

`available` es falso si no se ha podido leer la DGT en la última media hora; entonces `incidents`
viene vacío y no significa que no haya incidencias. `updated` es la última lectura buena.

```json
{
  "available": true,
  "updated": "2026-10-31T21:15:00Z",
  "source": "DGT · Punto de Acceso Nacional (DATEX II)",
  "incidents": [
    {
      "id": "17264754",
      "kind": "works",
      "label": "Obras",
      "details": ["Vía cortada"],
      "road": "TF-82",
      "kilometer": 9.5,
      "municipality": "El Tanque",
      "latitude": 28.352394,
      "longitude": -16.780691,
      "start": "2026-06-22T09:06:00Z",
      "end": "2027-03-10T23:00:00Z"
    }
  ]
}
```

`kind` es uno de `accident`, `congestion`, `works`, `obstruction`, `restriction`, `weather` u
`other`.

## Previsión de un día

Cada hora trae los vehículos previstos, el nivel de congestión (`low`, `medium`, `high`), la
probabilidad de atasco fuerte y los tres motivos que más pesan en esa probabilidad según SHAP.
Cada motivo trae su contribución a las log-odds de atasco fuerte frente a tráfico fluido: positiva si
acerca el atasco y negativa si lo aleja.
`worst_hour` es la hora con más riesgo, la que la web y la app destacan.

```json
{
  "station": {"station_id": 57, "direction": 1, "direction_label": "creciente", "name": "Los Cristianos"},
  "date": "2026-10-27",
  "timezone": "Atlantic/Canary",
  "data_until": "2026-09-30T23:00:00",
  "hours": [
    {
      "time": "2026-10-27T08:00:00",
      "vehicles": 3120.5,
      "level": "high",
      "probability_high": 0.81,
      "factors": [
        {"feature": "recent_high", "label": "los atascos fuertes recientes a esa hora", "contribution": 1.92}
      ]
    }
  ],
  "worst_hour": {"time": "2026-10-27T08:00:00", "level": "high", "probability_high": 0.81}
}
```

Las horas son locales de Canarias. La fecha por defecto es hoy; se aceptan fechas desde una semana
atrás hasta `TFFLOW_MAX_FORECAST_DAYS` días después (14 por defecto). Una estación o sentido
desconocido da 404 y una fecha fuera de rango, 422.

## Modelo en servicio

El flujo **Entrenamiento** deja en su artefacto `serving.joblib` y `serving.joblib.sha256`. La API lo
carga al arrancar desde `TFFLOW_MODEL_PATH` y solo si su SHA-256 coincide con
`TFFLOW_MODEL_SHA256`: el paquete usa pickle, y cargar un fichero alterado podría ejecutar código.
Sin modelo configurado la API arranca igualmente, `/health` indica `model_loaded: false` y las
previsiones responden 503.

El paquete trae además las previsiones de todas las estaciones, con sus motivos, calculadas al
entrenar: desde una semana antes del día del entrenamiento hasta 45 días después, lo que da un mes
de margen hasta reentrenar. Un año entero tardaba horas en el modelo real. Explicar cada hora con SHAP es lo que más
CPU cuesta y la máquina de Fly es compartida: así el servidor solo lee el resultado y responde en
milisegundos. Las horas que falten, por ejemplo con un paquete antiguo, se calculan al momento y
quedan en memoria.

```bash
mkdir -p models && cp ~/Descargas/modelos/artifacts/serving.joblib* models/
export TFFLOW_MODEL_PATH=models/serving.joblib
export TFFLOW_MODEL_SHA256=$(cut -d' ' -f1 models/serving.joblib.sha256)
make api
```

## Asistente

```json
POST /api/v1/assistant/chat
{"messages": [{"role": "user", "content": "¿Cómo estará mañana la TF-1 en Los Cristianos a las 8?"}]}

{"reply": "Mañana a las 8 se espera atasco fuerte...", "tools_used": ["find_stations", "get_day_forecast"], "tokens_used": 5120}
```

El historial lo guarda el cliente y se envía completo en cada pregunta, alternando `user` y
`assistant` y terminando en `user`. Se activa con `TFFLOW_OPENAI_API_KEY`; sin clave responde
503. Si se define `TFFLOW_ASSISTANT_ACCESS_TOKEN`, hay que enviar ese valor en la cabecera
`X-Assistant-Token`. Responde 429 al superar `TFFLOW_ASSISTANT_RATE_LIMIT_PER_MINUTE` preguntas por
minuto y 503 cuando se agota `TFFLOW_ASSISTANT_DAILY_TOKEN_BUDGET`.

### En streaming

`POST /api/v1/assistant/chat/stream` recibe el mismo cuerpo, pero responde con Server-Sent Events
(`text/event-stream`): una línea `data: {json}` por evento, separadas por una línea en blanco. La web
usa esta versión para que el texto aparezca según lo escribe el modelo.

```text
data: {"type": "tool", "name": "get_incidents"}

data: {"type": "delta", "text": "Hay un "}

data: {"type": "delta", "text": "accidente en la TF-5"}

data: {"type": "done", "tools_used": ["get_incidents"], "tokens_used": 5120}
```

| `type` | Qué significa |
|---|---|
| `tool` | El asistente consulta una herramienta (`name`); útil para enseñar qué está haciendo |
| `delta` | Un trozo más del texto (`text`), que se añade a lo recibido |
| `replace` | Sustituye todo el texto recibido (`text`): negativas del modelo o consultas demasiado largas |
| `done` | Fin de la respuesta, con las herramientas usadas y los tokens gastados |
| `error` | El proveedor falló a mitad de respuesta (`detail`); lo recibido no vale |

Los errores antes de empezar (token, límite por minuto, presupuesto agotado u OpenAI caído) siguen
llegando como 401, 429 o 503 normales. Si el cliente corta la conexión, la API deja de pedir texto
al modelo y los tokens de las rondas terminadas cuentan para el presupuesto del día.

## Protección

- Cada cliente puede hacer `TFFLOW_RATE_LIMIT_PER_MINUTE` peticiones por minuto (60 por defecto);
  al pasarse recibe 429 con `Retry-After`. `/health` no cuenta. Detrás de un proxy, uvicorn debe
  arrancar con `--proxy-headers --forwarded-allow-ips=<IP del proxy>` para limitar por la IP real.
- Todas las respuestas llevan cabeceras de seguridad (HSTS, `nosniff`, `X-Frame-Options`) y una
  política de contenido que impide al navegador cargar nada desde la API.
- CORS solo acepta los orígenes de `TFFLOW_CORS_ORIGINS` y los métodos `GET` y `POST`.
- Los parámetros se validan antes de llegar al modelo: estación entre 1 y 99 999, sentido -1, 0 o 1
  y fecha dentro del rango permitido.
