"""Real taksi narxi (Yandex Go, WB Taxi) — telefon servisidan (deploy/yandex_probe/server.py).

aggregate_estimates() buni OSRM bilan parallel chaqiradi. Servis o'chiq, band
yoki sekin bo'lsa None qaytadi va o'sha brend narxi formula bilan hisoblanadi.
"""
import hashlib
import logging
from concurrent.futures import ThreadPoolExecutor

import requests
from django.conf import settings
from django.core.cache import cache

logger = logging.getLogger(__name__)

# Probe servisi beradigan kanonik kod -> TaxiService.tier
TIER_BY_CODE = {
    "start": "econom",
    "comfort": "comfort",
    "comfort_plus": "comfort_plus",
    "business": "business",
}
# Zaxira: kod kelmasa, tarif nomi bo'yicha (ilova tili uz / en / ru bo'lishi mumkin)
TIER_BY_TARIFF = {
    "start": "econom", "старт": "econom", "ekonom": "econom", "econom": "econom",
    "komfort": "comfort", "comfort": "comfort", "комфорт": "comfort",
    "komfort+": "comfort_plus", "comfort+": "comfort_plus", "комфорт+": "comfort_plus",
    "biznes": "business", "business": "business", "бизнес": "business",
}

YANDEX_CODE_PREFIX = "yandex_go__"

# WB Taxi ekranidagi tariflar: Standard / Comfort / Comfort + / Electro.
# WB'da Business yo'q — eng yuqori klass Electro TaxiScan'dagi Business o'rnida.
WB_TIER_BY_CODE = {
    "standard": "econom",
    "comfort": "comfort",
    "comfort_plus": "comfort_plus",
    "electro": "business",
    "business": "business",
}

# Uklon ekranidagi tariflar: Layt -> Start, Standart -> Comfort,
# Komfort -> Comfort+, Biznes -> Business
UKLON_TIER_BY_CODE = {
    "layt": "econom",
    "standart": "comfort",
    "komfort": "comfort_plus",
    "business": "business",
}

# provider (probe servisidagi nomi) -> TaxiService.code prefiksi va tarif xaritasi
PROVIDERS = {
    "yandex": {"prefix": YANDEX_CODE_PREFIX, "tiers": TIER_BY_CODE, "names": TIER_BY_TARIFF},
    "wb": {"prefix": "wb_taxi__", "tiers": WB_TIER_BY_CODE, "names": {}},
    "uklon": {"prefix": "uklon__", "tiers": UKLON_TIER_BY_CODE, "names": {}},
}

# Oraliq to'xtashli marshrutni (A → B → C) telefonga yubora oladigan providerlar.
# WB deeplinki `dst1=lat,lon&dst2=...` ni qabul qiladi; Yandex'da deeplink A→B,
# qolgan nuqtalar ilovadagi «Add stop» orqali qo'shiladi. Uklon manzilni qo'lda yozadi.
STOPS_PROVIDERS = {"wb", "yandex"}


def is_enabled(provider: str = "yandex") -> bool:
    return bool(settings.YANDEX_LIVE_URL and settings.YANDEX_LIVE_KEY
                and provider in settings.YANDEX_LIVE_PROVIDERS)


def provider_of(service) -> str | None:
    """Real narxi telefondan olinadigan brend bo'lsa — provider nomi."""
    for name, meta in PROVIDERS.items():
        if service.code.startswith(meta["prefix"]):
            return name
    return None


def is_yandex_service(service) -> bool:
    return service.code.startswith(YANDEX_CODE_PREFIX)


def fetch_quote(start_lat, start_lng, end_lat, end_lng, provider="yandex",
                stops=None) -> dict | None:
    """Servisdan real narx. Xatoda None (sababi logga yoziladi)."""
    if not is_enabled(provider):
        return None
    try:
        resp = requests.post(
            f"{settings.YANDEX_LIVE_URL}/v1/quote",
            json={
                "provider": provider,
                "start_lat": start_lat, "start_lng": start_lng,
                "end_lat": end_lat, "end_lng": end_lng,
                # Oraliq to'xtashlar (A -> B -> C): [[lat, lng], ...]
                **({"stops": [list(p) for p in stops]} if stops else {}),
            },
            headers={"X-Api-Key": settings.YANDEX_LIVE_KEY},
            # Telefon bitta: WB so'rovi Yandex tugashini navbatda kutadi
            timeout=(5, settings.UKLON_LIVE_HTTP_TIMEOUT if provider == "uklon"
                     else settings.YANDEX_LIVE_HTTP_TIMEOUT),
        )
        data = resp.json()
    except (requests.RequestException, ValueError) as exc:
        logger.warning("Live %s servisi javob bermadi: %s", provider, exc)
        return None
    if resp.status_code != 200 or not data.get("ok"):
        logger.warning("Live %s xato %s: %s %s", provider, resp.status_code,
                       data.get("error"), data.get("message"))
        return None
    if stops and len(data.get("stops") or []) != len(stops):
        # Eski probe servisi `stops` ni e'tiborsiz qoldirib A→C narxini qaytaradi —
        # bunday javob to'xtashli marshrut narxi sifatida ishlatilmaydi
        logger.warning("Live %s servisi oraliq to'xtashlarni qaytarmadi (eski versiya?)", provider)
        return None
    return data


def get_quote(searcher_key, start_lat, start_lng, end_lat, end_lng,
              provider="yandex", stops=None) -> dict | None:
    """Telefonga bitta qidiruv uchun BIR MARTA murojaat qiladi.

    Mobil ilova har 15 soniyada /taxi/estimate/ ni qayta yuboradi. Shu
    foydalanuvchi + shu marshrut uchun olingan real narx YANDEX_LIVE_REUSE_SECONDS
    davomida qayta ishlatiladi — telefon har 15 soniyada band qilinmaydi.
    Muvaffaqiyatsiz urinish ham YANDEX_LIVE_FAIL_SECONDS ga eslab qolinadi
    (aks holda har yangilanishda telefon 30 s kutib qolardi).
    """
    if not is_enabled(provider):
        return None
    key = _quote_key(searcher_key, start_lat, start_lng, end_lat, end_lng, provider, stops)
    hit = cache.get(key)
    if hit == "fail":
        return None
    if hit:
        return hit  # ML arxiviga probed_at bo'yicha bir marta yoziladi
    return _fetch_and_cache(key, start_lat, start_lng, end_lat, end_lng, provider, stops)


def _quote_key(searcher_key, start_lat, start_lng, end_lat, end_lng, provider,
               stops=None) -> str:
    pts = [start_lat, start_lng, end_lat, end_lng]
    for lat, lng in (stops or []):
        pts += [lat, lng]
    route = ",".join(f"{x:.4f}" for x in pts)
    return "ylive:" + hashlib.sha1(
        f"{provider}|{searcher_key or ''}|{route}".encode()).hexdigest()


def _fetch_and_cache(key, start_lat, start_lng, end_lat, end_lng, provider, stops=None):
    quote = fetch_quote(start_lat, start_lng, end_lat, end_lng, provider, stops)
    if quote:
        cache.set(key, quote, settings.YANDEX_LIVE_REUSE_SECONDS)
    else:
        cache.set(key, "fail", settings.YANDEX_LIVE_FAIL_SECONDS)
    return quote


# Progressiv rejim: telefon so'rovi fonda ketadi, HTTP javob uni kutmaydi.
# Telefon bitta — navbatni probe servisining o'zi tutadi, bu yerda faqat parallel
# HTTP ulanishlar soni cheklanadi.
_bg_pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="live-quote")


def _bg_fetch(key, start_lat, start_lng, end_lat, end_lng, provider, stops=None):
    try:
        _fetch_and_cache(key, start_lat, start_lng, end_lat, end_lng, provider, stops)
    except Exception:
        logger.exception("Live %s fon so'rovi yiqildi", provider)
        cache.set(key, "fail", settings.YANDEX_LIVE_FAIL_SECONDS)
    finally:
        cache.delete(key + ":run")


def peek_or_start(searcher_key, start_lat, start_lng, end_lat, end_lng,
                  provider="yandex", stops=None) -> tuple[dict | None, str]:
    """Kutmasdan: tayyor real narx bo'lsa qaytaradi, bo'lmasa fonda so'rovni boshlaydi.

    Holat: "ready" (narx bor), "pending" (telefon hozir o'lchayapti),
    "failed" (oxirgi urinish muvaffaqiyatsiz — YANDEX_LIVE_FAIL_SECONDS dan keyin
    keyingi so'rovda qayta uriniladi), "disabled".
    Bir xil qidiruv uchun bir vaqtda faqat bitta fon so'rovi ketadi (":run" belgisi).
    """
    if not is_enabled(provider):
        return None, "disabled"
    key = _quote_key(searcher_key, start_lat, start_lng, end_lat, end_lng, provider, stops)
    hit = cache.get(key)
    if hit == "fail":
        return None, "failed"
    if hit:
        return hit, "ready"
    http_timeout = (settings.UKLON_LIVE_HTTP_TIMEOUT if provider == "uklon"
                    else settings.YANDEX_LIVE_HTTP_TIMEOUT)
    if cache.add(key + ":run", 1, int(http_timeout) + 30):
        _bg_pool.submit(_bg_fetch, key, start_lat, start_lng, end_lat, end_lng, provider, stops)
    return None, "pending"


def prices_by_tier(quote: dict, provider: str = "yandex") -> dict[str, int]:
    """{"econom": 22000, "comfort": 25000, ...} — tanilmagan tariflar tashlab ketiladi."""
    meta = PROVIDERS[provider]
    out = {}
    for t in quote.get("tariffs") or []:
        tier = (meta["tiers"].get(t.get("code") or "")
                or meta["names"].get(str(t.get("tariff", "")).strip().lower()))
        price = t.get("price")
        if tier and isinstance(price, int) and price > 0 and tier not in out:
            out[tier] = price
    return out


def final_tier_prices(live_prices: dict[str, int],
                      formula_prices: dict[str, int]) -> dict[str, tuple[int, str]]:
    """Yandex tariflari uchun yakuniy narx: {tier: (narx, source)}.

    * ekrandan o'qilgan tarif -> (real narx, "live")
    * o'qilmagan tarif -> formula × (real/formula o'rtacha nisbati), "live_est"
      — aks holda formuladagi Business real Start'dan arzon chiqib qolishi mumkin.
    Real narx umuman bo'lmasa — bo'sh dict (formula o'zgarmaydi).
    """
    if not live_prices:
        return {}
    ratios = sorted(
        live_prices[t] / formula_prices[t]
        for t in live_prices if formula_prices.get(t)
    )
    ratio = ratios[len(ratios) // 2] if ratios else None
    out = {}
    for tier, f_price in formula_prices.items():
        if tier in live_prices:
            out[tier] = (live_prices[tier], "live")
        elif ratio:
            out[tier] = (int(round(f_price * ratio / 100) * 100), "live_est")
    return out
