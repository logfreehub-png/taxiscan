from django.db import migrations

from apps.taxi.zones import load_zone

# WB Taxi tariflari shahar bo'yicha farq qiladi: Toshkentda hammasi, Samarqandda
# Start/Comfort/Comfort+, Buxoro va vodiyda (Namangan, Farg'ona, Andijon) faqat
# Start/Comfort. zones/wb_taxi.json ga polygon_meta qo'shildi; bazani yangilaymiz.


def reload_wb_zone(apps, schema_editor):
    TaxiService = apps.get_model("taxi", "TaxiService")
    TaxiService.objects.filter(code__startswith="wb_taxi__").update(
        coverage_area=load_zone("wb_taxi"))


class Migration(migrations.Migration):

    dependencies = [
        ("taxi", "0015_wb_taxi_fergana_valley"),
    ]

    operations = [
        migrations.RunPython(reload_wb_zone, migrations.RunPython.noop),
    ]
