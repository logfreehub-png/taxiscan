"""Qabul qilingan eng chekka nuqtalardan qarama-qarshi juftlar ro'yxati (pairs.csv).

Ishlatish: python make_pairs.py <shahar_papka> [<papka2> ...] > pairs.csv
Har yo'nalishdagi eng uzoq qabul qilingan 'to' nuqta olinadi; yo'nalish farqi 7..9 (16 dan).
"""
import csv
import math
import sys

pts = {}
for d in sys.argv[1:]:
    for r in csv.DictReader(open(f"{d}/views.csv", encoding="utf-8-sig")):
        fl, fg = float(r["from_lat"]), float(r["from_lng"])
        tl, tg = float(r["to_lat"]), float(r["to_lng"])
        ang = math.atan2((tg - fg) * math.cos(math.radians(fl)), tl - fl)
        k = round(ang / (math.pi / 8)) % 16
        dist = math.hypot(tl - fl, (tg - fg) * math.cos(math.radians(fl)))
        if k not in pts or dist > pts[k][2]:
            pts[k] = (tl, tg, dist)

print("from_lat,from_lng,to_lat,to_lng")
keys = sorted(pts)
for i in keys:
    for j in keys:
        diff = (j - i) % 16
        if i < j and 7 <= min(diff, 16 - diff) <= 9:
            print(f"{pts[i][0]:.5f},{pts[i][1]:.5f},{pts[j][0]:.5f},{pts[j][1]:.5f}")
