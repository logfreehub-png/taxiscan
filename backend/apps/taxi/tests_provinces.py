from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework.test import APITestCase

from apps.taxi.models import Province
from apps.taxi.provinces import province_at

FERGANA = (40.384, 71.784)
TASHKENT = (41.3111, 69.2797)


class ProvinceLookupTests(APITestCase):
    def setUp(self):
        cache.clear()

    def test_lookup(self):
        self.assertEqual(province_at(*TASHKENT)[0], "tashkent_city")
        self.assertEqual(province_at(41.469, 69.582)[0], "tashkent")  # Chirchiq
        self.assertEqual(province_at(*FERGANA)[0], "fergana")
        self.assertEqual(province_at(42.46, 59.61)[0], "karakalpakstan")  # Nukus
        self.assertIsNone(province_at(43.24, 76.89))  # Olmaota

    def test_seeded_open(self):
        self.assertEqual(Province.objects.count(), 14)
        self.assertFalse(Province.objects.filter(is_open=False).exists())

    def test_closed_province_blocks(self):
        r = self.client.get("/api/v1/taxi/service-area/", {"lat": FERGANA[0], "lng": FERGANA[1]})
        self.assertTrue(r.json()["available"])

        Province.objects.filter(slug="fergana").update(is_open=False)
        cache.clear()
        r = self.client.get("/api/v1/taxi/service-area/", {"lat": FERGANA[0], "lng": FERGANA[1]})
        body = r.json()
        self.assertFalse(body["available"])
        self.assertEqual(body["province"]["slug"], "fergana")
        self.assertIn("Tez kunlarda", body["message"])

        r = self.client.post("/api/v1/taxi/quick-local/", {"lat": FERGANA[0], "lng": FERGANA[1]},
                             format="json")
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["code"], "region_closed")
        r = self.client.post("/api/v1/taxi/estimate/", {
            "start_lat": FERGANA[0], "start_lng": FERGANA[1],
            "end_lat": 40.39, "end_lng": 71.79}, format="json")
        self.assertEqual(r.status_code, 403)

        # Boshqa viloyat ta'sirlanmaydi
        r = self.client.get("/api/v1/taxi/service-area/", {"lat": TASHKENT[0], "lng": TASHKENT[1]})
        self.assertTrue(r.json()["available"])

    def test_admin_toggle(self):
        User = get_user_model()
        admin = User.objects.create_user(username="t_admin", phone="+998900000001", password="x-test-pass-1",
                                         role="admin")
        self.client.force_authenticate(admin)
        r = self.client.get("/api/v1/admin/provinces/")
        self.assertEqual(len(r.json()["results"]), 14)
        r = self.client.patch("/api/v1/admin/provinces/fergana/", {"is_open": False}, format="json")
        self.assertEqual(r.status_code, 200)
        self.assertFalse(r.json()["is_open"])
        # save() keshni tozalaydi — darhol kuchga kiradi
        self.client.force_authenticate(None)
        r = self.client.get("/api/v1/taxi/service-area/", {"lat": FERGANA[0], "lng": FERGANA[1]})
        self.assertFalse(r.json()["available"])

    def test_non_admin_forbidden(self):
        User = get_user_model()
        u = User.objects.create_user(username="t_user", phone="+998900000002", password="x-test-pass-2")
        self.client.force_authenticate(u)
        r = self.client.patch("/api/v1/admin/provinces/fergana/", {"is_open": False}, format="json")
        self.assertEqual(r.status_code, 403)


class CoverageZonesProvinceTests(APITestCase):
    """Yopiq viloyat shaharlari xizmat hududidan chiqadi (xaritada qizil bo'ladi)."""

    def setUp(self):
        from apps.taxi.models import TaxiService
        from apps.taxi.zones import load_zone
        cache.clear()
        TaxiService.objects.update_or_create(code="wb_test", defaults={
            "name": "WB test", "brand": "WB", "is_active": True,
            "coverage_area": load_zone("wb_taxi"),
        })

    def _cities(self):
        r = self.client.get("/api/v1/taxi/coverage-zones/")
        z = [x for x in r.json()["results"] if x["brand"] == "WB"][0]
        self.assertEqual(len(z["polygons"]), len(z["cities"]))
        return z["cities"]

    def test_closed_province_turns_red(self):
        before = self._cities()
        self.assertIn("Farg'ona", before)
        Province.objects.filter(slug="fergana").update(is_open=False)
        cache.clear()
        after = self._cities()
        self.assertNotIn("Farg'ona", after)
        self.assertEqual(len(after), len(before) - 1)
        # Qayta ochilsa — yana oq zona
        Province.objects.filter(slug="fergana").update(is_open=True)
        cache.clear()
        self.assertEqual(self._cities(), before)

    def test_tashkent_region_keeps_city(self):
        Province.objects.filter(slug="tashkent").update(is_open=False)
        cache.clear()
        cities = self._cities()
        # Chirchiq (viloyat) yopiladi, Toshkent shahri ochiq qoladi
        self.assertEqual(cities.count("Toshkent"), 1)
