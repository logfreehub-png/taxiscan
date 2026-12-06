"""Real taksi narxi (Yandex Go, WB Taxi) — telefon servisidan (deploy/yandex_probe/server.py).

aggregate_estimates() buni OSRM bilan parallel chaqiradi. Servis o'chiq, band
yoki sekin bo'lsa None qaytadi va o'sha brend narxi formula bilan hisoblanadi.
"""
import hashlib
import logging
import time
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
# WB deeplinki `dst1=lat,lon&dst2=...` ni qabul qiladi; Yandex va Uklon'da deeplink
# A→B, qolgan nuqtalar ilova ichida («Add stop» / «Add drop-off point») qo'shiladi.
STOPS_PROVIDERS = {"wb", "yandex", "uklon"}


def deeplink_with_stops(template: str, stops) -> str:
    """Ilovani ochish havolasiga oraliq nuqtalarni (A → B → C) qo'shadi.

    WB: `wb-taxi://ride?from=A&to=C&dst1=B` — ilova "2 addresses" bilan ochiladi
    (probe'da tekshirilgan). Yandex `route` va Uklon `geo:` deeplinklarida oraliq
    nuqta parametri yo'q (ilova kodidan tekshirilgan) — ular o'zgarmaydi.
    """
    if not template or not stops:
        return template
    if template.startswith("wb-taxi://"):
        pts = [(s["lat"], s["lng"]) if isinstance(s, dict) else tuple(s) for s in stops]
        return template + "".join(
            f"&dst{i}={lat:.6f},{lng:.6f}" for i, (lat, lng) in enumerate(pts, start=1))
    return template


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
    _forget_if_new_request(key)
    hit = cache.get(key)
    if hit == "fail":
        return None
    if hit:
        return hit  # ML arxiviga probed_at bo'yicha bir marta yoziladi
    return _fetch_and_cache(key, start_lat, start_lng, end_lat, end_lng, provider, stops)


def _memory_seconds() -> int:
    """Admin paneldagi "Real narxni eslab qolish" (SiteSetting), 15 s keshlanadi."""
    val = cache.get("ylive:memory_seconds")
    if val is None:
        try:
            from .models import SiteSetting
            val = int(SiteSetting.get_solo().live_price_memory_seconds)
        except Exception:  # baza tayyor bo'lmasa (migratsiya) — eslab qolinmaydi
            val = 0
        cache.set("ylive:memory_seconds", val, 15)
    return val


def _forget_if_new_request(key) -> None:
    """Narx QAYTA so'ralganda eski narxni unutadi — telefonga yangi so'rov ketadi.

    Ekran ochiq turganda ilova /taxi/estimate/ ni har 15 s (real narx kutilayotganda
    har 3 s) yuboradi — bu shu qidiruvning davomi, olingan narx ishlatiladi (fonda
    YANDEX_LIVE_REFRESH_SECONDS dan keyin yangilanadi). Oxirgi so'rovdan
    YANDEX_LIVE_SESSION_GAP dan ko'p vaqt o'tgan bo'lsa — foydalanuvchi narxni qayta
    so'rayapti: admin belgilagan muddatdan (live_price_memory_seconds) eski narx va
    oldingi xato o'chiriladi.
    ESKI: real narx 10 daqiqa (YANDEX_LIVE_REUSE_SECONDS) eslab qolinardi — qayta
    so'ralganda ham eski narx qaytardi.
    """
    now = time.time()
    last = cache.get(key + ":seen")
    cache.set(key + ":seen", now, settings.YANDEX_LIVE_REUSE_SECONDS)
    if last is not None and now - float(last) <= settings.YANDEX_LIVE_SESSION_GAP:
        return
    hit = cache.get(key)
    if not hit:
        return
    if hit == "fail" or now - float(hit.get("_cached_at") or 0) > _memory_seconds():
        cache.delete(key)


def _quote_key(searcher_key, start_lat, start_lng, end_lat, end_lng, provider,
               stops=None) -> str:
    pts = [start_lat, start_lng, end_lat, end_lng]
    for lat, lng in (stops or []):
        pts += [lat, lng]
    route = ",".join(f"{x:.4f}" for x in pts)
    return "ylive:" + hashlib.sha1(
        f"{provider}|{searcher_key or ''}|{route}".encode()).hexdigest()


def _fetch_and_cache(key, start_lat, start_lng, end_lat, end_lng, provider, stops=None,
                     keep_old=False):
    quote = fetch_quote(start_lat, start_lng, end_lat, end_lng, provider, stops)
    if quote:
        quote["_cached_at"] = time.time()
        cache.set(key, quote, settings.YANDEX_LIVE_REUSE_SECONDS)
    elif not keep_old:
        cache.set(key, "fail", settings.YANDEX_LIVE_FAIL_SECONDS)
    # keep_old: fon yangilanishi muvaffaqiyatsiz — eski (lekin real) narx qoladi
    return quote


# Progressiv rejim: telefon so'rovi fonda ketadi, HTTP javob uni kutmaydi.
# Telefon bitta — navbatni probe servisining o'zi tutadi, bu yerda faqat parallel
# HTTP ulanishlar soni cheklanadi.
_bg_pool = ThreadPoolExecutor(max_workers=6, thread_name_prefix="live-quote")


def _bg_fetch(key, start_lat, start_lng, end_lat, end_lng, provider, stops=None,
              keep_old=False):
    quote = None
    try:
        quote = _fetch_and_cache(key, start_lat, start_lng, end_lat, end_lng, provider, stops,
                                 keep_old)
    except Exception:
        logger.exception("Live %s fon so'rovi yiqildi", provider)
        if not keep_old:
            cache.set(key, "fail", settings.YANDEX_LIVE_FAIL_SECONDS)
    finally:
        if keep_old and not quote and cache.get(key) is not None:
            # Yangilash o'xshamadi — eski narx qoladi, keyingi urinish FAIL_SECONDS dan keyin
            cache.set(key + ":run", 1, settings.YANDEX_LIVE_FAIL_SECONDS)
        else:
            if keep_old and not quote:
                # Eski narx shu orada unutilgan (narx qayta so'raldi) — "xato" deb
                # belgilaymiz, aks holda mijoz FAIL_SECONDS davomida loading'da qolardi
                cache.set(key, "fail", settings.YANDEX_LIVE_FAIL_SECONDS)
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
    _forget_if_new_request(key)
    hit = cache.get(key)
    if hit == "fail":
        return None, "failed"
    http_timeout = (settings.UKLON_LIVE_HTTP_TIMEOUT if provider == "uklon"
                    else settings.YANDEX_LIVE_HTTP_TIMEOUT)
    if hit:
        # Narx bor, lekin YANDEX_LIVE_REFRESH_SECONDS dan eski — foydalanuvchiga
        # shu narx ko'rsatib turiladi, fonda yangisi o'lchanadi (ekran bo'sh qolmaydi,
        # narx esa 10 daqiqa qotib turmaydi).
        age = time.time() - float(hit.get("_cached_at") or 0)
        if age > settings.YANDEX_LIVE_REFRESH_SECONDS and cache.add(
                key + ":run", 1, int(http_timeout) + 30):
            _bg_pool.submit(_bg_fetch, key, start_lat, start_lng, end_lat, end_lng, provider,
                            stops, True)
        return hit, "ready"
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
