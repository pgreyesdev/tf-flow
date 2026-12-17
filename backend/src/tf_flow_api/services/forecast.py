"""Casos de uso de previsión sobre el modelo empaquetado por ``tf_flow_ml``."""

import datetime as dt
import math
import re
from collections import OrderedDict
from collections.abc import Callable, Hashable, Mapping
from dataclasses import asdict
from threading import Lock
from typing import Any
from zoneinfo import ZoneInfo

import pandas as pd

from tf_flow_api.domain.forecast import (
    DIRECTION_LABELS,
    TIMEZONE,
    DayForecast,
    Factor,
    HourLevel,
    HourlyForecast,
    Level,
    ModelInfo,
    NetworkDay,
    NetworkNow,
    Station,
    StationDay,
    StationNow,
)
from tf_flow_ml.serving.predictor import HourlyForecast as PredictedHour
from tf_flow_ml.serving.predictor import Predictor


class StationNotFoundError(LookupError):
    pass


class DateOutOfRangeError(ValueError):
    pass


ROAD_CODE = re.compile(r"^[A-Z]{1,3}-?\d+[A-Z]?$")
"""Códigos de vía como ``TF-5`` o ``TF1``, que se dejan en mayúsculas, igual que abreviaturas como
``S/C``."""
PREPOSITIONS = frozenset({"a", "al", "de", "del", "en", "por", "y"})
ARTICLES = frozenset({"el", "la", "las", "los"})


def readable_name(raw: str) -> str:
    """``TF-5 PUERTO DE LA CRUZ`` → ``TF-5 Puerto de la Cruz``.

    Los artículos solo van en minúscula tras una preposición: «Los Cristianos» es un nombre propio.
    """
    readable: list[str] = []
    for word in raw.split():
        lower = word.lower()
        after_preposition = bool(readable) and readable[-1] in PREPOSITIONS
        if ROAD_CODE.match(word.upper()) or "/" in word:
            readable.append(word.upper())
        elif readable and (lower in PREPOSITIONS or (lower in ARTICLES and after_preposition)):
            readable.append(lower)
        else:
            readable.append(word.capitalize())
    return " ".join(readable)


def _coordinate(value: Any) -> float | None:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(number) else round(number, 6)


def _station(row: Mapping[Hashable, Any]) -> Station:
    direction = int(row["direction"])
    return Station(
        station_id=int(row["station_id"]),
        direction=direction,
        direction_label=DIRECTION_LABELS[direction],
        name=readable_name(str(row["name"])),
        latitude=_coordinate(row.get("latitude")),
        longitude=_coordinate(row.get("longitude")),
    )


def _hourly(forecast: PredictedHour) -> HourlyForecast:
    return HourlyForecast(
        time=forecast.timestamp.to_pydatetime(),
        vehicles=forecast.vehicles,
        level=Level(forecast.level),
        probability_high=forecast.probability_high,
        factors=[Factor(**asdict(factor)) for factor in forecast.factors],
    )


def today_in_tenerife() -> dt.date:
    return dt.datetime.now(ZoneInfo(TIMEZONE)).date()


#: Días por estación y sentido que caben en caché: de sobra para toda la red y el rango servido.
CACHE_SIZE = 4096
#: Días que la web enseña a partir de hoy. Se calculan juntos cuando se pide uno que falta.
OUTLOOK_DAYS = 7
HOURS_PER_DAY = 24
PAST_DAYS = 7
#: Días de toda la red que se guardan: hoy y unos pocos más que alguien haya consultado.
NETWORK_DAYS_CACHED = 8


class ForecastService:
    def __init__(
        self,
        predictor: Predictor,
        max_days: int,
        today: Callable[[], dt.date] = today_in_tenerife,
    ) -> None:
        self.predictor = predictor
        self.max_days = max_days
        self.today = today
        # Lo normal es que el paquete traiga las previsiones ya calculadas al entrenar. Si falta
        # alguna hora, el modelo la calcula: varios días en una sola llamada cuestan poco más que
        # uno y la web pide la semana entera de golpe, así que el primer día que falta trae consigo
        # el resto de la semana. Ese cálculo ocupa la CPU entera: se hace de uno en uno y nadie
        # repite el trabajo, porque cada día queda en memoria.
        self._cache: OrderedDict[tuple[int, int, dt.date], DayForecast] = OrderedDict()
        self._lock = Lock()
        self._network_days: OrderedDict[dt.date, NetworkDay] = OrderedDict()
        catalogue = predictor.bundle.stations
        self._stations: dict[tuple[int, int], Station] = {
            (station.station_id, station.direction): station
            for station in (_station(row) for row in catalogue.to_dict("records"))
        }

    def stations(self) -> list[Station]:
        return list(self._stations.values())

    def network_now(self, now: dt.datetime | None = None) -> NetworkNow:
        """La previsión de la hora actual en las estaciones situadas en el mapa.

        Solo pide esa hora a cada estación: con las previsiones precalculadas es leerlas, y sin
        ellas no merece la pena calcular la semana entera de toda la red.
        """
        if now is None:
            current = dt.datetime.now(ZoneInfo(TIMEZONE)).hour
            now = dt.datetime.combine(self.today(), dt.time(current))
        moment = now.replace(minute=0, second=0, microsecond=0, tzinfo=None)
        stations = [
            StationNow(
                station=station,
                hour=_hourly(
                    self.predictor.predict(
                        station.station_id, station.direction, [pd.Timestamp(moment)]
                    )[0]
                ),
            )
            for station in self._stations.values()
            if station.latitude is not None and station.longitude is not None
        ]
        return NetworkNow(time=moment, stations=stations)

    def network_day(self, date: dt.date | None = None) -> NetworkDay:
        """Las 24 horas de un día en las estaciones situadas en el mapa, para recorrerlo por horas.

        Igual que ``network_now``, pide al modelo solo esas horas y no la semana entera.
        """
        today = self.today()
        date = date or today
        last = today + dt.timedelta(days=self.max_days)
        if not today - dt.timedelta(days=PAST_DAYS) <= date <= last:
            raise DateOutOfRangeError(
                f"Solo hay previsiones desde hace una semana hasta el {last.isoformat()}"
            )
        with self._lock:
            cached = self._network_days.get(date)
        if cached is not None:
            return cached
        hours = [pd.Timestamp(date) + pd.Timedelta(hours=h) for h in range(HOURS_PER_DAY)]
        stations = []
        for station in self._stations.values():
            if station.latitude is None or station.longitude is None:
                continue
            predicted = self.predictor.predict(station.station_id, station.direction, hours)
            stations.append(
                StationDay(
                    station=station,
                    hours=[
                        HourLevel(
                            hour=h,
                            vehicles=f.vehicles,
                            level=Level(f.level),
                            probability_high=f.probability_high,
                        )
                        for h, f in enumerate(predicted)
                    ],
                )
            )
        network = NetworkDay(date=date, stations=stations)
        with self._lock:
            self._network_days[date] = network
            while len(self._network_days) > NETWORK_DAYS_CACHED:
                self._network_days.popitem(last=False)
        return network

    def hour_forecast(self, station: Station, moment: dt.datetime) -> HourlyForecast:
        """La previsión de una sola hora: con las precalculadas es leerla."""
        timestamp = pd.Timestamp(moment.replace(minute=0, second=0, microsecond=0, tzinfo=None))
        predicted = self.predictor.predict(station.station_id, station.direction, [timestamp])
        return _hourly(predicted[0])

    def model_info(self) -> ModelInfo:
        bundle = self.predictor.bundle
        return ModelInfo(
            data_until=bundle.data_until.to_pydatetime(),
            high_threshold=bundle.high_threshold,
            metrics=bundle.metrics,
        )

    def day_forecast(self, station_id: int, direction: int, date: dt.date | None) -> DayForecast:
        station = self._stations.get((station_id, direction))
        if station is None:
            raise StationNotFoundError(f"No existe la estación {station_id} en sentido {direction}")
        today = self.today()
        date = date or today
        last = today + dt.timedelta(days=self.max_days)
        if not today - dt.timedelta(days=PAST_DAYS) <= date <= last:
            raise DateOutOfRangeError(
                f"Solo hay previsiones desde hace una semana hasta el {last.isoformat()}"
            )

        key = (station_id, direction, date)
        with self._lock:
            if key not in self._cache:
                week = (today + dt.timedelta(days=i) for i in range(OUTLOOK_DAYS))
                days = sorted(
                    day
                    for day in {date, *week}
                    if day <= last and (station_id, direction, day) not in self._cache
                )
                for forecast in self._compute_days(station, days):
                    self._cache[(station_id, direction, forecast.date)] = forecast
                while len(self._cache) > CACHE_SIZE:
                    self._cache.popitem(last=False)
            self._cache.move_to_end(key)
            return self._cache[key]

    def _compute_days(self, station: Station, days: list[dt.date]) -> list[DayForecast]:
        hours = [
            pd.Timestamp(day) + pd.Timedelta(hours=hour)
            for day in days
            for hour in range(HOURS_PER_DAY)
        ]
        predicted = self.predictor.predict(station.station_id, station.direction, hours)
        data_until = self.predictor.bundle.data_until.to_pydatetime()
        result = []
        for i, day in enumerate(days):
            forecasts = [_hourly(f) for f in predicted[i * HOURS_PER_DAY : (i + 1) * HOURS_PER_DAY]]
            result.append(
                DayForecast(
                    station=station,
                    date=day,
                    data_until=data_until,
                    hours=forecasts,
                    worst_hour=max(forecasts, key=lambda h: h.probability_high),
                )
            )
        return result
