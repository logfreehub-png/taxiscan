from django.db import migrations

from apps.taxi.zones import load_zone

# WB Taxi Farg'ona vodiysida ham ishlaydi — zones/wb_taxi.json ga Namangan,
# Farg'ona va Andijon poligonlari qo'shildi; bazadagi WB tariflarini yangilaymiz.


def reload_wb_zone(apps, schema_editor):
    TaxiService = apps.get_model("taxi", "TaxiService")
    TaxiService.objects.filter(code__startswith="wb_taxi__").update(
        coverage_area=load_zone("wb_taxi"))


class Migration(migrations.Migration):

    dependencies = [
        ("taxi", "0014_wb_taxi_samarkand_bukhara"),
    ]

    operations = [
        migrations.RunPython(reload_wb_zone, migrations.RunPython.noop),
    ]
