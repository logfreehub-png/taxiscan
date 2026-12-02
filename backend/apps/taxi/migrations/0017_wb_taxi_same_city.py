from django.db import migrations

from apps.taxi.zones import load_zone

# WB Taxi shaharlararo yurmaydi (Toshkent → Farg'ona yo'q): zones/wb_taxi.json dagi
# polygon_meta ga "city" qo'shildi (Chirchiq yo'lagi — Toshkent bilan bitta shahar).


def reload_wb_zone(apps, schema_editor):
    TaxiService = apps.get_model("taxi", "TaxiService")
    TaxiService.objects.filter(code__startswith="wb_taxi__").update(
        coverage_area=load_zone("wb_taxi"))


class Migration(migrations.Migration):

    dependencies = [
        ("taxi", "0016_wb_taxi_city_tiers"),
    ]

    operations = [
        migrations.RunPython(reload_wb_zone, migrations.RunPython.noop),
    ]
