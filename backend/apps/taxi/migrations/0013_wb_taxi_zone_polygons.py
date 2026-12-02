from django.db import migrations

from apps.taxi.zones import load_zone

# WB Taxi xizmat hududi: oddiy bbox o'rniga ilovadagi qizil zonaning aniq
# poligonlari (Toshkent + Chirchiq yo'lagi) va ichidagi ishlamaydigan zonalar (Chorsu).
OLD_BBOX = {
    "label": "Toshkent shahri",
    "min_lat": 41.16, "max_lat": 41.42,
    "min_lng": 69.10, "max_lng": 69.47,
}


def set_wb_polygons(apps, schema_editor):
    TaxiService = apps.get_model("taxi", "TaxiService")
    TaxiService.objects.filter(code__startswith="wb_taxi__").update(
        coverage_area=load_zone("wb_taxi"))


def unset_wb_polygons(apps, schema_editor):
    TaxiService = apps.get_model("taxi", "TaxiService")
    TaxiService.objects.filter(code__startswith="wb_taxi__").update(coverage_area=OLD_BBOX)


class Migration(migrations.Migration):

    dependencies = [
        ("taxi", "0012_uklon_deeplink"),
    ]

    operations = [
        migrations.RunPython(set_wb_polygons, unset_wb_polygons),
    ]
