"""Genera ``web/public/roads/tenerife.json``, las carreteras principales de Tenerife.

Lee los tramos de carretera de Overture Maps (datos de OpenStreetMap, licencia ODbL) dentro del
recuadro de la isla, los une, los simplifica y los parte en trozos de un kilómetro y pico para que
la web pinte cada trozo con la estación de aforo más cercana.

    uv run --with pyarrow --with shapely python backend/scripts/carreteras_web.py

``r`` es el rango de la vía: 0 autopistas y autovías, 1 carreteras principales, 2 secundarias.
"""

import itertools
import json
import math
import sys
from pathlib import Path

import pyarrow.compute as pc
import pyarrow.dataset as ds
import pyarrow.fs as pafs
from shapely import wkb
from shapely.geometry import LineString, MultiLineString
from shapely.ops import linemerge

RELEASE = "2026-12-16.0"
SEGMENTS = f"overturemaps-us-west-2/release/{RELEASE}/theme=transportation/type=segment/"
WEST, EAST, SOUTH, NORTH = -16.95, -16.1, 27.98, 28.62
RANK = {"motorway": 0, "trunk": 0, "primary": 1, "secondary": 2}
#: Tolerancia de simplificación por rango, en grados (unos 15-30 m).
TOLERANCE = {0: 0.00015, 1: 0.0002, 2: 0.0003}
#: Longitud mínima por rango, en grados: se descartan los ramales sueltos muy cortos.
MIN_LENGTH = {0: 0.0005, 1: 0.0005, 2: 0.002}
#: Largo de cada trozo, en grados (algo más de un kilómetro).
CHUNK = 0.012
OUTPUT = Path(__file__).resolve().parents[2] / "web" / "public" / "roads" / "tenerife.json"

Point = tuple[float, float]


def read_roads() -> dict[int, list[LineString]]:
    s3 = pafs.S3FileSystem(anonymous=True, region="us-west-2")
    dataset = ds.dataset(SEGMENTS, filesystem=s3, format="parquet")
    bbox = (
        (pc.field("bbox", "xmin") > WEST)
        & (pc.field("bbox", "xmax") < EAST)
        & (pc.field("bbox", "ymin") > SOUTH)
        & (pc.field("bbox", "ymax") < NORTH)
    )
    wanted = (pc.field("subtype") == "road") & pc.field("class").isin(list(RANK))
    table = dataset.to_table(columns=["class", "geometry"], filter=bbox & wanted)
    groups: dict[int, list[LineString]] = {}
    for row in table.to_pylist():
        geometry = wkb.loads(row["geometry"])
        if geometry.geom_type == "LineString":
            groups.setdefault(RANK[row["class"]], []).append(geometry)
    return groups


def chunks(coordinates: list[Point]) -> list[list[Point]]:
    parts: list[list[Point]] = []
    current = [coordinates[0]]
    length = 0.0
    for a, b in itertools.pairwise(coordinates):
        current.append(b)
        length += math.dist(a, b)
        if length > CHUNK:
            parts.append(current)
            current, length = [b], 0.0
    if len(current) > 1:
        parts.append(current)
    return parts


def features(groups: dict[int, list[LineString]]) -> list[dict[str, object]]:
    result: list[dict[str, object]] = []
    for rank, lines in sorted(groups.items()):
        merged = linemerge(MultiLineString(lines))
        parts = list(merged.geoms) if merged.geom_type == "MultiLineString" else [merged]
        for part in parts:
            line = part.simplify(TOLERANCE[rank])
            if line.length < MIN_LENGTH[rank]:
                continue
            coordinates = [(round(x, 5), round(y, 5)) for x, y in line.coords]
            result.extend(
                {
                    "type": "Feature",
                    "properties": {"r": rank},
                    "geometry": {"type": "LineString", "coordinates": chunk},
                }
                for chunk in chunks(coordinates)
            )
    return result


def main() -> None:
    collection = {"type": "FeatureCollection", "features": features(read_roads())}
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(json.dumps(collection, separators=(",", ":")))
    sys.stdout.write(f"{len(collection['features'])} tramos en {OUTPUT}\n")


if __name__ == "__main__":
    main()
