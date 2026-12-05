"""Viloyat bo'yicha xizmat hududi: nuqta qaysi viloyatda va u ochiqmi.

Chegaralar zones/provinces.json dan (fetch_provinces buyrug'i yaratadi) bir marta
o'qiladi; ochiq/yopiq holati Province jadvalidan, qisqa muddat keshlanadi.
"""
from functools import lru_cache

from django.core.cache import cache

from .zones import load_zone

STATUS_KEY = "taxi:province_status:v1"
STATUS_TTL = 30  # soniya — boshqa jarayonlar (gunicorn worker'lar) ham tez yangilanadi


def closed_message(name: str) -> str:
    return (f"TaxiScan hozircha {name} hududida ishlamaydi. "
            "Tez kunlarda qo'shiladi!")


@lru_cache(maxsize=1)
def _shapes():
    """[(slug, name, [polygon, ...], bbox)] — Toshkent shahri birinchi (viloyat ichida anklav)."""
    out = []
    for p in load_zone("provinces"):
        g = p["geometry"]
        polys = [g["coordinates"]] if g["type"] == "Polygon" else g["coordinates"]
        xs = [pt[0] for poly in polys for pt in poly[0]]
        ys = [pt[1] for poly in polys for pt in poly[0]]
        out.append((p["slug"], p["name"], polys, (min(xs), min(ys), max(xs), max(ys))))
    return out


def _in_ring(x, y, ring) -> bool:
    inside = False
    j = len(ring) - 1
    for i in range(len(ring)):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / ((yj - yi) or 1e-12) + xi:
            inside = not inside
        j = i
    return inside


def _in_polygon(x, y, poly) -> bool:
    # poly[0] — tashqi chegara, qolganlari — teshiklar (masalan Toshkent shahri)
    return _in_ring(x, y, poly[0]) and not any(_in_ring(x, y, h) for h in poly[1:])


def province_at(lat: float, lng: float):
    """(slug, name) yoki None (O'zbekistondan tashqarida / chegara aniqlanmadi)."""
    for slug, name, polys, (x0, y0, x1, y1) in _shapes():
        if not (x0 <= lng <= x1 and y0 <= lat <= y1):
            continue
        if any(_in_polygon(lng, lat, poly) for poly in polys):
            return slug, name
    return None


def _status() -> dict:
    st = cache.get(STATUS_KEY)
    if st is None:
        from .models import Province
        st = {p.slug: (p.is_open, p.name) for p in Province.objects.all()}
        cache.set(STATUS_KEY, st, STATUS_TTL)
    return st


def invalidate_status() -> None:
    cache.delete(STATUS_KEY)


def service_area(lat, lng) -> dict:
    """{"available": bool, "province": {"slug","name"} | None, "message": str}.

    Viloyat aniqlanmasa (chet el, chegara tashqarisi) yoki jadvalda yo'q bo'lsa —
    ochiq hisoblanadi: noma'lum joyda ilovani bloklamaymiz.
    """
    try:
        lat, lng = float(lat), float(lng)
    except (TypeError, ValueError):
        return {"available": True, "province": None, "message": ""}
    hit = province_at(lat, lng)
    if not hit:
        return {"available": True, "province": None, "message": ""}
    slug, name = hit
    is_open, db_name = _status().get(slug, (True, name))
    return {
        "available": bool(is_open),
        "province": {"slug": slug, "name": db_name},
        "message": "" if is_open else closed_message(db_name),
    }


def province_is_closed_at(lat: float, lng: float) -> bool:
    hit = province_at(lat, lng)
    return bool(hit) and not _status().get(hit[0], (True, ""))[0]


def closed_response_payload(lat, lng):
    """Yopiq viloyat bo'lsa API javobi uchun dict, aks holda None."""
    area = service_area(lat, lng)
    if area["available"]:
        return None
    return {"code": "region_closed", "detail": area["message"], "province": area["province"]}
