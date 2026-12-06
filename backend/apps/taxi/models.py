from django.db import models
from django.conf import settings


class TaxiService(models.Model):
    """Taxi xizmati — Yandex Go, Yango, MyTaxi, Uzum Taxi, ON Taxi va h.k."""

    code = models.SlugField("Kod", max_length=50, unique=True)
    name = models.CharField("Nomi", max_length=100)
    brand = models.CharField("Brend", max_length=50, blank=True, db_index=True,
                             help_text="Yandex Go, Yango, MyTaxi, Uzum Taxi, ON Taxi")
    tier = models.CharField("Tarif darajasi", max_length=20, blank=True,
                             choices=[("econom", "Ekonom/Start"), ("comfort", "Comfort"),
                                      ("comfort_plus", "Comfort+"), ("business", "Business"),
                                      ("delivery", "Dostavka")], default="econom")
    logo = models.ImageField("Logo", upload_to="taxi_logos/", null=True, blank=True)
    color = models.CharField("Brend rang", max_length=7, default="#FFCC00")
    website = models.URLField("Veb sayt", blank=True)
    deeplink_template = models.CharField(
        "Deep-link shabloni",
        max_length=500,
        blank=True,
        help_text="Masalan: yandextaxi://route?start-lat={start_lat}&start-lon={start_lng}",
    )

    base_fare_uzs = models.PositiveIntegerField("Bazaviy narx (so'm)", default=6000)
    per_km_uzs = models.PositiveIntegerField("Har 1 km uchun (so'm)", default=2200)
    per_minute_uzs = models.PositiveIntegerField("Har 1 daqiqa uchun (so'm)", default=400)
    minimum_fare_uzs = models.PositiveIntegerField("Minimum narx (so'm)", default=10000)
    surge_multiplier = models.FloatField("Surge ko'paytuvchi", default=1.0)

    # Xizmat hududi — ba'zi xizmatlar (masalan WB Taxi) faqat shahar ichida ishlaydi.
    # Bo'sh bo'lsa cheklov yo'q. Format:
    #   {"label": "Toshkent shahri", "min_lat": 41.16, "max_lat": 41.42,
    #    "min_lng": 69.10, "max_lng": 69.47}
    # Aniq chegara uchun ixtiyoriy poligonlar ([lng, lat] ringlar, GeoJSON tartibi):
    #   "polygons": [...]   — xizmat hududi (bbox o'rniga shu tekshiriladi)
    #   "polygon_meta": [{"name": "Buxoro", "tiers": ["econom", "comfort"]}, ...]
    #                       — har poligon (shahar) nomi va undagi tariflar, polygons tartibida
    #   "exclusions": [...] — hudud ichidagi ishlamaydigan zonalar (masalan Chorsu)
    coverage_area = models.JSONField(
        "Xizmat hududi (bbox)", null=True, blank=True,
        help_text='Masalan: {"label": "Toshkent shahri", "min_lat": 41.16, '
                  '"max_lat": 41.42, "min_lng": 69.10, "max_lng": 69.47}. '
                  "Bo'sh bo'lsa — butun respublika bo'ylab ishlaydi.",
    )

    is_active = models.BooleanField("Faol", default=True)
    sort_order = models.IntegerField("Tartib", default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Taxi xizmati"
        verbose_name_plural = "Taxi xizmatlari"
        ordering = ["sort_order", "name"]

    def __str__(self):
        return self.name

    def covers_point(self, lat, lng) -> bool:
        """Nuqtada shu xizmat (shu tarif bilan) ishlaydimi. Hudud kiritilmagan bo'lsa — True."""
        return self.covers_area(lat, lng) and self.tier_available_at(lat, lng)

    def covers_area(self, lat, lng) -> bool:
        """Nuqta xizmat hududi ichidami (tarifdan qat'i nazar)."""
        c = self.coverage_area
        if not c:
            return True
        try:
            if not (c["min_lat"] <= lat <= c["max_lat"]
                    and c["min_lng"] <= lng <= c["max_lng"]):
                return False
            if c.get("polygons") and self._polygon_index(lat, lng) is None:
                return False
            return not any(_point_in_ring(lng, lat, r) for r in c.get("exclusions") or [])
        except (KeyError, TypeError, ValueError, IndexError):
            return True  # noto'g'ri to'ldirilgan bo'lsa xizmatni yashirmaymiz

    def tier_available_at(self, lat, lng) -> bool:
        """Shu tarif nuqta joylashgan shaharda bormi (masalan WB Buxoroda faqat Start/Comfort)."""
        meta = self._meta_at(lat, lng)
        tiers = meta.get("tiers") if meta else None
        return not tiers or not self.tier or self.tier in tiers

    def same_city(self, lat1, lng1, lat2, lng2) -> bool:
        """Ikki nuqta bitta shahar hududidami (WB shaharlararo yurmaydi: Toshkent→Farg'ona yo'q).
        Shahar ma'lumoti (polygon_meta.city) bo'lmasa — cheklov yo'q."""
        a, b = self._meta_at(lat1, lng1), self._meta_at(lat2, lng2)
        if not a or not b or not a.get("city") or not b.get("city"):
            return True
        return a["city"] == b["city"]

    def area_name_at(self, lat, lng) -> str:
        """Nuqta joylashgan hudud (shahar) nomi; bo'lmasa — umumiy yorliq."""
        meta = self._meta_at(lat, lng)
        return (meta or {}).get("name") or (self.coverage_area or {}).get("label") or ""

    def _polygon_index(self, lat, lng):
        for i, ring in enumerate((self.coverage_area or {}).get("polygons") or []):
            if _point_in_ring(lng, lat, ring):
                return i
        return None

    def _meta_at(self, lat, lng):
        try:
            i = self._polygon_index(lat, lng)
            meta = (self.coverage_area or {}).get("polygon_meta") or []
            return meta[i] if i is not None and i < len(meta) else None
        except (TypeError, ValueError, IndexError):
            return None


def _point_in_ring(x, y, ring) -> bool:
    """Ray casting: (x=lng, y=lat) nuqta [lng, lat] ring ichidami."""
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / (y2 - y1) + x1:
            inside = not inside
    return inside


class Region(models.Model):
    """Shahar tumani — masalan Toshkentdagi Yunusobod, Chilonzor, Mirobod va h.k."""

    name = models.CharField("Nomi", max_length=100)
    city = models.CharField("Shahar", max_length=100, default="Tashkent")
    center_lat = models.FloatField("Markaz kenglik")
    center_lng = models.FloatField("Markaz uzunlik")
    radius_km = models.FloatField("Radius (km)", default=3.0)
    geometry = models.JSONField("GeoJSON polygon", null=True, blank=True,
                                 help_text="OSM dan olingan haqiqiy chegaralar")
    is_active = models.BooleanField("Faol", default=True)

    class Meta:
        verbose_name = "Tuman / Rayon"
        verbose_name_plural = "Tumanlar / Rayonlar"
        ordering = ["city", "name"]
        unique_together = [("name", "city")]

    def __str__(self):
        return f"{self.name} ({self.city})"


class PriceEstimate(models.Model):
    """Narx hisob-kitobi — har bir foydalanuvchi so'rovi natijasi saqlanadi."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name="price_estimates",
    )
    service = models.ForeignKey(
        TaxiService, on_delete=models.CASCADE, related_name="estimates"
    )

    start_lat = models.FloatField()
    start_lng = models.FloatField()
    end_lat = models.FloatField(null=True, blank=True)
    end_lng = models.FloatField(null=True, blank=True)
    start_address = models.CharField(max_length=255, blank=True)
    end_address = models.CharField(max_length=255, blank=True)

    distance_km = models.FloatField("Masofa (km)", default=0)
    duration_min = models.FloatField("Vaqt (daqiqa)", default=0)
    price_uzs = models.PositiveIntegerField("Narx (so'm)")
    surge = models.FloatField("Surge", default=1.0)

    # Bitta foydalanuvchi qidiruvi ~20 ta yozuv yaratadi (har brendga bittadan).
    # search_id ularni bitta qidiruvga bog'laydi — "nechta odam qidiryapti"
    # statistikasi yozuvlar sonini emas, UNIKAL qidiruvlarni sanashi uchun.
    # tick_stats/seed kabi sun'iy yozuvlarda NULL qoladi va qidiruv sanalmaydi.
    search_id = models.UUIDField(
        "Qidiruv ID", null=True, blank=True, db_index=True,
    )
    # Qidiruvchining barqaror kaliti: "u:<user_id>" yoki anonim uchun "ip:<ip>".
    # Talab statistikasi UNIKAL ODAMLARNI sanaydi — bitta odam 10 marta bossa
    # ham "1 kishi chaqiryapti" bo'lib qoladi (10 emas).
    searcher_key = models.CharField(
        "Qidiruvchi kaliti", max_length=64, null=True, blank=True, db_index=True,
    )
    region = models.ForeignKey(
        Region, on_delete=models.SET_NULL, null=True, blank=True
    )
    source = models.CharField(
        "Manba",
        max_length=20,
        choices=[
            ("formula", "Tarif formulasi"),
            ("api", "Real API"),
            ("scraped", "Scraping"),
            ("live", "Telefondan real narx"),
            ("live_est", "Real narx asosida taxmin"),
        ],
        default="formula",
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "Narx hisob-kitobi"
        verbose_name_plural = "Narx hisob-kitoblari"
        ordering = ["-created_at"]
        indexes = [
            models.Index(fields=["-created_at"]),
            models.Index(fields=["service", "-created_at"]),
            models.Index(fields=["region", "-created_at"]),
        ]

    def __str__(self):
        return f"{self.service.name}: {self.price_uzs:,} so'm"


class FavoriteRoute(models.Model):
    """Foydalanuvchining sevimli yo'nalishi (uy ↔ ish kabi)."""

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL,
        on_delete=models.CASCADE,
        related_name="favorite_routes",
    )
    title = models.CharField("Nom", max_length=100)
    start_address = models.CharField(max_length=255)
    start_lat = models.FloatField()
    start_lng = models.FloatField()
    end_address = models.CharField(max_length=255)
    end_lat = models.FloatField()
    end_lng = models.FloatField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        verbose_name = "Sevimli yo'nalish"
        verbose_name_plural = "Sevimli yo'nalishlar"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.user.phone}: {self.title}"


class DriverPanelSettings(models.Model):
    """Haydovchi paneli global sozlamalari (singleton, pk=1).

    demand_enabled — barcha haydovchilarga "talab" (Qayerda yo'lovchi ko'p)
    ma'lumotini ko'rsatish/ko'rsatmaslik. Faqat admin o'zgartiradi.
    """
    demand_enabled = models.BooleanField("Talab ma'lumoti yoqilgan", default=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Haydovchi paneli sozlamasi"
        verbose_name_plural = "Haydovchi paneli sozlamalari"

    def __str__(self):
        return f"Talab: {'yoqilgan' if self.demand_enabled else 'ochirilgan'}"

    @classmethod
    def get_solo(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj


class SiteSetting(models.Model):
    """Sayt global ko'rinish sozlamalari (singleton, pk=1) — admin boshqaradi.

    brand_color   — saytning asosiy (brend) rangi HEX (#RRGGBB), butun saytga qo'llanadi.
    default_theme — yangi (temasi tanlanmagan) foydalanuvchilar uchun standart rejim.
    """
    THEME_CHOICES = [("light", "Yorug'"), ("dark", "Qorong'i"), ("auto", "Avto")]

    brand_color = models.CharField(
        "Brend rangi (HEX)", max_length=7, default="#FFCC00",
        help_text="Masalan #FFCC00 — butun saytning asosiy rangi.",
    )
    default_theme = models.CharField(
        "Standart rejim", max_length=5, choices=THEME_CHOICES, default="auto",
        help_text="Foydalanuvchi o'zi tanlamaguncha ko'rinadigan kun/tun rejimi.",
    )
    # Majburiy yangilash: ilova versiyasi shundan past bo'lsa — yopib bo'lmaydigan
    # "Yangilash" oynasi chiqadi (Play Market'ga olib boradi). Bo'sh — tekshirilmaydi.
    android_min_version = models.CharField(
        "Android: minimal versiya (majburiy yangilash)", max_length=20, blank=True, default="",
        help_text="Masalan 2.1.0. Yangi versiya Play Market'da chiqqandan KEYIN yozing — "
                  "undan eski ilovalar yangilanmaguncha ishlamaydi. Bo'sh qoldirilsa tekshirilmaydi.",
    )
    ios_min_version = models.CharField(
        "iOS: minimal versiya (majburiy yangilash)", max_length=20, blank=True, default="",
    )
    update_message = models.CharField(
        "Yangilash oynasi matni", max_length=300, blank=True, default="",
        help_text="Bo'sh bo'lsa standart matn ko'rsatiladi.",
    )
    # Yandex/WB/Uklon real narxini (telefondan) qayta so'rovda qancha eslab qolish.
    # ESKI: 10 daqiqa (YANDEX_LIVE_REUSE_SECONDS) — foydalanuvchi narxni qayta so'rasa
    # eski narx qaytardi. 0 — har yangi so'rovda telefonga yangi so'rov ketadi.
    live_price_memory_seconds = models.PositiveIntegerField(
        "Real narxni eslab qolish (soniya)", default=0,
        help_text="Foydalanuvchi narxni qayta so'raganda shundan eski narx berilmaydi — "
                  "yangisi o'lchanadi. 0 = har safar yangi narx.",
    )
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Sayt ko'rinishi"
        verbose_name_plural = "Sayt ko'rinishi"

    def __str__(self):
        return "Sayt ko'rinishi sozlamalari"

    def save(self, *args, **kwargs):
        self.pk = 1  # singleton — doim bitta yozuv
        super().save(*args, **kwargs)

    @classmethod
    def get_solo(cls):
        obj, _ = cls.objects.get_or_create(pk=1)
        return obj


class Province(models.Model):
    """Viloyat (va Toshkent shahri, Qoraqalpog'iston) — admin xizmatni yopib/ochadi.

    Yopiq viloyatda TaxiScan ishlamaydi: foydalanuvchi joylashuvi shu viloyatda
    bo'lsa ilova "tez kunlarda qo'shiladi" ekranini ko'rsatadi, narx API'lari
    region_closed qaytaradi. Chegara poligonlari zones/provinces.json da (slug bo'yicha).
    """
    slug = models.SlugField("Kod", max_length=40, unique=True)
    name = models.CharField("Nomi", max_length=100)
    is_open = models.BooleanField("Ochiq (ilova ishlaydi)", default=True)
    sort_order = models.PositiveSmallIntegerField("Tartib", default=0)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        verbose_name = "Viloyat (xizmat hududi)"
        verbose_name_plural = "Viloyatlar (xizmat hududi)"
        ordering = ["sort_order", "name"]

    def __str__(self):
        return f"{self.name} ({'ochiq' if self.is_open else 'yopiq'})"

    def save(self, *args, **kwargs):
        super().save(*args, **kwargs)
        from .provinces import invalidate_status
        invalidate_status()


class SearchHistory(models.Model):
    """Foydalanuvchining har bir qidiruvi (admin panelda tarix sifatida ko'rinadi).

    kind="route" — A nuqtadan B (va oraliq) nuqtaga narx qidirgan.
    kind="local" — turgan joyida ("Joyda") narxlarni ko'rgan.
    """
    KIND_CHOICES = [("route", "Marshrut"), ("local", "Turgan joyda")]

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="search_history"
    )
    kind = models.CharField(max_length=10, choices=KIND_CHOICES, default="route")
    start_lat = models.FloatField()
    start_lng = models.FloatField()
    start_address = models.CharField(max_length=255, blank=True)
    end_lat = models.FloatField(null=True, blank=True)
    end_lng = models.FloatField(null=True, blank=True)
    end_address = models.CharField(max_length=255, blank=True)
    stops = models.JSONField(default=list, blank=True)
    distance_km = models.FloatField(null=True, blank=True)
    duration_min = models.FloatField(null=True, blank=True)
    min_price_uzs = models.PositiveIntegerField(null=True, blank=True)
    max_price_uzs = models.PositiveIntegerField(null=True, blank=True)
    # Kartada chizish uchun yo'l geometriyasi: [[lng, lat], ...]
    route_coords = models.JSONField(default=list, blank=True)
    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "Qidiruv tarixi"
        verbose_name_plural = "Qidiruv tarixi"
        ordering = ["-created_at"]
        indexes = [models.Index(fields=["user", "-created_at"])]

    def __str__(self):
        return f"{self.user_id} {self.kind} {self.created_at:%Y-%m-%d %H:%M}"


class LiveYandexQuote(models.Model):
    """Telefondan olingan real narx (Yandex Go, WB Taxi) — FAQAT ML o'qitish uchun arxiv.

    Mijozlarga hech qachon qayta ko'rsatilmaydi va cleanup_old_estimates
    bu jadvalni tozalamaydi. Har bir yozuv = telefonda bitta haqiqiy o'lchov.
    """

    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.SET_NULL, null=True, blank=True,
        related_name="+",
    )
    provider = models.CharField(
        "Brend", max_length=16, default="yandex", db_index=True,
        help_text="yandex | wb — probe servisidagi provider nomi",
    )
    searcher_key = models.CharField(max_length=64, blank=True, db_index=True)
    search_id = models.UUIDField(null=True, blank=True, db_index=True)

    start_lat = models.FloatField()
    start_lng = models.FloatField()
    end_lat = models.FloatField()
    end_lng = models.FloatField()
    region = models.ForeignKey(Region, on_delete=models.SET_NULL, null=True, blank=True)

    # Yandex ilovasi ekranidan
    from_address = models.CharField(max_length=255, blank=True)
    to_address = models.CharField(max_length=255, blank=True)
    demand = models.CharField("Talab indeksi", max_length=64, blank=True)
    trip_min = models.PositiveIntegerField("Yandex yo'l vaqti (daq)", null=True, blank=True)
    arrival = models.CharField("Yetib borish soati", max_length=8, blank=True)
    tariffs = models.JSONField(
        default=list,
        help_text='[{"tariff": "Start", "price": 22000, "pickup_min": 3}, ...]',
    )
    probe_seconds = models.FloatField(null=True, blank=True)
    probed_at = models.DateTimeField(null=True, blank=True, db_index=True)

    # Shu payt bizning hisob-kitob (model kalibrlash uchun)
    osrm_distance_km = models.FloatField(null=True, blank=True)
    osrm_duration_min = models.FloatField(null=True, blank=True)
    formula_prices = models.JSONField(default=dict, blank=True, help_text='{"econom": 21000, ...}')
    weather = models.JSONField(default=dict, blank=True)

    created_at = models.DateTimeField(auto_now_add=True, db_index=True)

    class Meta:
        verbose_name = "Yandex real narx (ML)"
        verbose_name_plural = "Yandex real narxlar (ML)"
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.created_at:%Y-%m-%d %H:%M} {self.from_address} → {self.to_address}"
