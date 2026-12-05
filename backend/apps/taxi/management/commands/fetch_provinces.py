"""
O'zbekiston viloyatlari (+ Toshkent shahri, Qoraqalpog'iston) chegaralarini
Nominatim (OSM) dan olib, apps/taxi/zones/provinces.json ga yozadi.

Fayl repoga qo'shiladi — prod serverda internet so'rovi shart emas,
Province jadvali migratsiya orqali shu fayldan to'ldiriladi.

    python manage.py fetch_provinces
"""
import json
import time

import requests
from django.core.management.base import BaseCommand

from apps.taxi.zones import ZONES_DIR

NOMINATIM = "https://nominatim.openstreetmap.org/search"
HEADERS = {"User-Agent": "TaxiNarx/1.0 (Tashkent taxi aggregator)"}

# (slug, nom, Nominatim so'rovlari)
PROVINCES = [
    ("tashkent_city", "Toshkent shahri", ["Tashkent, Uzbekistan"]),
    ("tashkent", "Toshkent viloyati", ["Tashkent Region", "Toshkent viloyati"]),
    ("andijan", "Andijon viloyati", ["Andijan Region", "Andijon viloyati"]),
    ("fergana", "Farg'ona viloyati", ["Fergana Region", "Farg'ona viloyati"]),
    ("namangan", "Namangan viloyati", ["Namangan Region", "Namangan viloyati"]),
    ("samarkand", "Samarqand viloyati", ["Samarqand Region", "Samarkand Region"]),
    ("bukhara", "Buxoro viloyati", ["Bukhara Region", "Buxoro viloyati"]),
    ("navoi", "Navoiy viloyati", ["Navoiy Region", "Navoi Region"]),
    ("kashkadarya", "Qashqadaryo viloyati", ["Qashqadaryo Region", "Kashkadarya Region"]),
    ("surkhandarya", "Surxondaryo viloyati", ["Surxondaryo Region", "Surkhandarya Region"]),
    ("jizzakh", "Jizzax viloyati", ["Jizzax Region", "Jizzakh Region"]),
    ("syrdarya", "Sirdaryo viloyati", ["Sirdaryo Region", "Syrdarya Region"]),
    ("khorezm", "Xorazm viloyati", ["Xorazm Region", "Khorezm Region"]),
    ("karakalpakstan", "Qoraqalpog'iston Respublikasi",
     ["Karakalpakstan", "Qoraqalpog'iston Respublikasi"]),
]


def _round(geom, nd=4):
    def r(x):
        if isinstance(x, list):
            return [r(i) for i in x]
        return round(x, nd)
    return {"type": geom["type"], "coordinates": r(geom["coordinates"])}


def _fetch(queries):
    for q in queries:
        resp = requests.get(NOMINATIM, params={
            "q": q, "format": "json", "polygon_geojson": 1, "polygon_threshold": 0.003,
            "limit": 5, "countrycodes": "uz",
        }, headers=HEADERS, timeout=40)
        resp.raise_for_status()
        time.sleep(1.1)  # Nominatim: 1 so'rov/soniya
        for it in resp.json():
            g = it.get("geojson") or {}
            if it.get("osm_type") == "relation" and g.get("type") in ("Polygon", "MultiPolygon"):
                return it, _round(g)
    return None, None


class Command(BaseCommand):
    help = "Viloyat chegaralarini OSM dan olib zones/provinces.json ga yozadi"

    def handle(self, *args, **opts):
        out = []
        for slug, name, queries in PROVINCES:
            it, geom = _fetch(queries)
            if not geom:
                self.stderr.write(self.style.ERROR(f"{name}: topilmadi"))
                continue
            out.append({"slug": slug, "name": name, "osm_id": it.get("osm_id"),
                        "geometry": geom})
            self.stdout.write(f"{name}: {it.get('display_name')} ({it.get('addresstype')})")
        path = ZONES_DIR / "provinces.json"
        path.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        self.stdout.write(self.style.SUCCESS(f"{len(out)} ta viloyat -> {path}"))
