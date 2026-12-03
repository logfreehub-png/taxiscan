"""Taksi xizmatlarining aniq xizmat hududlari (JSON fayllar shu papkada).

wb_taxi.json — WB Taxi ilovasi xaritasidagi qizil zona chegarasi
(research/wb_taxi_zones/ dagi o'lchovlardan). TaxiService.coverage_area formatida.
uzbekistan.json — O'zbekiston davlat chegarasi (OSM relation 196240,
polygons.openstreetmap.fr, ~100 m gacha soddalashtirilgan), GeoJSON MultiPolygon.
Qizil zona faqat shu chegara ichida chiziladi.
"""
import json
from pathlib import Path

ZONES_DIR = Path(__file__).resolve().parent


def load_zone(name: str) -> dict:
    with open(ZONES_DIR / f"{name}.json", encoding="utf-8") as f:
        return json.load(f)
