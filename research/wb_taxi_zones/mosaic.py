"""Ko'p WB marshrut ko'rinishlaridan shahar xizmat hududini yig'ish (ovoz berish to'ri).

Ishlatish: python mosaic.py <scratch> <shahar> <markaz_lat> <markaz_lng> <papka1> [papka2 ...]
Har papkada views.csv (file,from_lat,from_lng,to_lat,to_lng) va PNG lar bo'ladi.
Har ko'rinish o'z ikki markeri (pickup = from, manzil = to) bo'yicha kalibrlanadi.
Chiqish: <scratch>/<shahar>_zone.json, <shahar>_grid.png, <shahar>_check.png
"""
import csv
import json
import math
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage
from scipy.signal import fftconvolve

BASE, CITY = sys.argv[1], sys.argv[2]
CLAT, CLNG = float(sys.argv[3]), float(sys.argv[4])
DIRS = sys.argv[5:]
S = 1200 / 905
SHEET_Y = int(985 * S)        # pastki panel boshlanishi
DLAT, DLNG = 0.0003, 0.0004   # to'r katagi (~33x34 m)
HALF = 0.40                   # markazdan +-0.40 gradus
NY, NX = int(2 * HALF / DLAT), int(2 * HALF / DLNG)
LAT0, LNG0 = CLAT - HALF, CLNG - HALF


def merc(lat):
    return math.degrees(math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


def imerc_arr(m):
    return np.degrees(2 * np.arctan(np.exp(np.radians(m))) - np.pi / 2)


def annulus_center(mask, r_in, r_out, r_core):
    """mask ichida halqa shakliga eng mos joy markazi (x, y) va skor."""
    yy, xx = np.mgrid[-r_out:r_out + 1, -r_out:r_out + 1]
    rr = np.hypot(xx, yy)
    ring = ((rr >= r_in) & (rr <= r_out)).astype(float)
    core = (rr <= r_core).astype(float)
    k = ring / ring.sum() - core / core.sum()
    sc = fftconvolve(mask.astype(float), k[::-1, ::-1], mode="same")
    y, x = np.unravel_index(np.argmax(sc), sc.shape)
    # subpiksel: halqa piksellari markazi
    y0, x0 = max(0, y - r_out), max(0, x - r_out)
    win = mask[y0:y + r_out + 1, x0:x + r_out + 1]
    ys, xs = np.nonzero(win)
    return np.array([x0 + xs.mean(), y0 + ys.mean()]), sc[y, x]


def calibrate(p1, ll1, p2, ll2):
    A, b = [], []
    for (px, py), (lat, lng) in ((p1, ll1), (p2, ll2)):
        A.append([lng, 1, 0]); b.append(px)
        A.append([-merc(lat), 0, 1]); b.append(py)
    A, b = np.array(A), np.array(b)
    sol, *_ = np.linalg.lstsq(A, b, rcond=None)
    return sol, np.abs(A @ sol - b).max()


red_cnt = np.zeros((NY, NX))
all_cnt = np.zeros((NY, NX))
used = []

for d in DIRS:
    for row in csv.DictReader(open(f"{BASE}/{d}/views.csv", encoding="utf-8-sig")):
        img = np.asarray(Image.open(f"{BASE}/{d}/{row['file']}").convert("RGB")).astype(int)
        R, G, B = img[..., 0], img[..., 1], img[..., 2]
        H, W = R.shape
        map_area = np.zeros((H, W), bool)
        map_area[150:SHEET_Y, :] = True

        purple = (R > 120) & (B > 200) & (G < 90) & map_area
        grayring = ((abs(R - 139) < 14) & (abs(G - 141) < 14) & (abs(B - 149) < 14)
                    & ((B - R) > 3) & map_area)
        p_pick, s1 = annulus_center(purple, 14, 28, 9)
        p_dest, s2 = annulus_center(grayring, 13, 25, 8)
        if s2 < 0.3:
            # Ba'zan manzil markeri oq doira bo'lib chiziladi — marshrut chizig'idan
            # qalinroq yorug' dog'ni qidiramiz (disk ichida yorug' piksellar ulushi)
            bright = (np.minimum(np.minimum(R, G), B) > 190) & map_area
            yy1, xx1 = np.mgrid[:H, :W]
            bright &= np.hypot(xx1 - p_pick[0], yy1 - p_pick[1]) > 60  # pickupning oq markazi emas
            yy0, xx0 = np.mgrid[-12:13, -12:13]
            disk = (np.hypot(xx0, yy0) <= 12).astype(float)
            sc = fftconvolve(bright.astype(float), disk / disk.sum(), mode="same")
            sc[~map_area] = 0
            y_, x_ = np.unravel_index(np.argmax(sc), sc.shape)
            if sc[y_, x_] > 0.9:
                win = bright[y_ - 22:y_ + 23, x_ - 22:x_ + 23]
                ys_, xs_ = np.nonzero(ndimage.binary_opening(win, iterations=4))
                p_dest, s2 = np.array([x_ - 22 + xs_.mean(), y_ - 22 + ys_.mean()]), 1.0
        (k, x0, y0), res = calibrate(p_pick, (float(row["from_lat"]), float(row["from_lng"])),
                                     p_dest, (float(row["to_lat"]), float(row["to_lng"])))
        m_px = 111320 * math.cos(math.radians(CLAT)) / k if k > 0 else 1e9
        sep = np.hypot(*(p_pick - p_dest))
        if res * m_px > 50 or s1 < 0.3 or s2 < 0.3 or sep < 150 or not 2 < m_px < 80:
            print(f"{d}/{row['file']}: TASHLANDI (qoldiq {res:.1f}px = {res * m_px:.0f} m, skor {s1:.2f}/{s2:.2f})")
            continue

        # Noma'lum (UI) piksellar
        unknown = ~map_area
        unknown |= ndimage.binary_dilation((np.minimum(np.minimum(R, G), B) > 180)
                                           & ((np.maximum(np.maximum(R, G), B)
                                               - np.minimum(np.minimum(R, G), B)) < 25),
                                           iterations=8)  # marshrut chizig'i, oq yozuvlar
        yy, xx = np.mgrid[:H, :W]
        # Popuplar ("Pickup 5 min", "On the way"): bir xil (32,32,36) rangli katta to'rtburchaklar
        pop = (abs(R - 32) <= 3) & (abs(G - 32) <= 3) & (abs(B - 36) <= 3)
        pop = ndimage.binary_fill_holes(ndimage.binary_closing(pop, iterations=6))
        lab_p, n_p = ndimage.label(pop)
        sizes = ndimage.sum(pop, lab_p, range(1, n_p + 1))
        pop = np.isin(lab_p, [i + 1 for i, s_ in enumerate(sizes) if s_ > 15000])
        unknown |= ndimage.binary_dilation(pop, iterations=8)
        for (cx, cy) in (p_pick, p_dest):  # markerlarning o'zi
            unknown |= np.hypot(xx - cx, yy - cy) < 45
        for (cx, cy, r) in ((88, 176, 55), (816, 893, 55)):  # orqaga / joylashuv tugmalari
            unknown |= np.hypot(xx - cx * S, yy - cy * S) < r * S
        unknown |= (xx > 715 * S) & (yy < 220 * S)  # yuqori o'ng nishon

        red = (R - B > 25) & (R > 55)
        known = ~unknown
        # Har katakka ~4+ namuna tushadigan qadam (keng ko'rinishlarda har piksel)
        step = max(1, int(33 / m_px / 2))
        ys, xs = np.nonzero(known[::step, ::step])
        ys, xs = ys * step, xs * step
        lat = imerc_arr((y0 - ys) / k)
        lng = (xs - x0) / k
        gy = ((lat - LAT0) / DLAT).astype(int)
        gx = ((lng - LNG0) / DLNG).astype(int)
        ok = (gy >= 0) & (gy < NY) & (gx >= 0) & (gx < NX)
        gy, gx = gy[ok], gx[ok]
        np.add.at(all_cnt, (gy, gx), 1)
        np.add.at(red_cnt, (gy, gx), red[ys[ok], xs[ok]])
        used.append((d, row["file"], k, x0, y0))
        print(f"{d}/{row['file']}: ok  {m_px:.1f} m/px, qoldiq {res * m_px:.0f} m")

print("ishlatilgan ko'rinishlar:", len(used))
known = all_cnt >= 2
inside = known & (red_cnt / np.maximum(all_cnt, 1) < 0.5)
inside = ndimage.binary_opening(ndimage.binary_closing(inside), iterations=1)

# Markazga bog'langan va yetarli katta qismlar
lab, n = ndimage.label(inside, structure=np.ones((3, 3)))
cell_km2 = DLAT * 110.57 * DLNG * 111.32 * math.cos(math.radians(CLAT))
areas = []
for i in range(1, n + 1):
    comp = lab == i
    a = comp.sum() * cell_km2
    if a >= 1.0:
        areas.append(comp)
        print(f"hudud: {a:.1f} km2")


def trace(mask):
    m = np.pad(mask, 1)
    ys, xs = np.nonzero(m)
    i = np.lexsort((xs, ys))[0]
    start = (ys[i], xs[i])
    nb = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)]
    pts, cur, dd = [start], start, 6
    while True:
        for j in range(8):
            q = (dd + j) % 8
            ny, nx = cur[0] + nb[q][0], cur[1] + nb[q][1]
            if m[ny, nx]:
                cur, dd = (ny, nx), (q + 5) % 8
                break
        if cur == start:
            break
        pts.append(cur)
    return np.array([(x - 1, y - 1) for y, x in pts], float)


def simplify(pts, eps):
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    ab = b - a
    nrm = np.hypot(*ab) or 1.0
    dist = np.abs(ab[0] * (pts[:, 1] - a[1]) - ab[1] * (pts[:, 0] - a[0])) / nrm
    i = int(np.argmax(dist))
    if dist[i] > eps:
        return np.vstack([simplify(pts[:i + 1], eps)[:-1], simplify(pts[i:], eps)])
    return np.array([a, b])


def to_ring(mask):
    r = trace(mask)
    far = int(np.argmax(np.hypot(*(r - r[0]).T)))
    r = np.vstack([simplify(r[:far + 1], 0.8)[:-1], simplify(np.vstack([r[far:], r[:1]]), 0.8)[:-1]])
    ring = [[round(LNG0 + (x + 0.5) * DLNG, 6), round(LAT0 + (y + 0.5) * DLAT, 6)] for x, y in r]
    return ring + [ring[0]]


polygons, exclusions, gaps = [], [], 0
for comp in areas:
    filled = ndimage.binary_fill_holes(comp)
    polygons.append(to_ring(filled))
    holes, nh = ndimage.label(filled & ~comp)
    for i in range(1, nh + 1):
        h = holes == i
        # Kuzatilmagan (UI ostida qolgan) bo'shliq — ichki zona emas; teshikning
        # ko'p qismi haqiqatan qizil ko'ringan bo'lsagina olinadi
        seen_red = (h & known & ~inside).sum()
        if seen_red < 0.6 * h.sum():
            continue
        if h.sum() * cell_km2 >= 0.05:
            exclusions.append(to_ring(h))
            print(f"ichki qizil zona: {h.sum() * cell_km2:.2f} km2")
    # chegara yonida kuzatilmagan kataklar — qamrov bo'shliqlari
    ring_zone = ndimage.binary_dilation(filled, iterations=2) & ~filled
    gaps += int((ring_zone & ~known).sum())

edge_cells = sum(int((ndimage.binary_dilation(ndimage.binary_fill_holes(c), iterations=2)
                      & ~ndimage.binary_fill_holes(c)).sum()) for c in areas)
print(f"chegara atrofida kuzatilmagan kataklar: {gaps} / {edge_cells}")

allp = [p for r in polygons for p in r]
out = {"label": CITY, "polygons": polygons, "exclusions": exclusions,
       "min_lat": min(p[1] for p in allp), "max_lat": max(p[1] for p in allp),
       "min_lng": min(p[0] for p in allp), "max_lng": max(p[0] for p in allp)}
json.dump(out, open(f"{BASE}/{CITY}_zone.json", "w", encoding="utf-8"), ensure_ascii=False)

# Ko'rgazmali to'r: yashil — ichki, qizil — tashqi, qora — kuzatilmagan
vis = np.zeros((NY, NX, 3), np.uint8)
vis[known & ~inside] = (150, 40, 25)
vis[inside] = (40, 140, 60)
Image.fromarray(vis[::-1]).save(f"{BASE}/{CITY}_grid.png")

# Tekshiruv: natijani eng keng ko'rinish ustiga chizish
d, f, k, x0, y0 = min(used, key=lambda u: u[2])
ov = Image.open(f"{BASE}/{d}/{f}").convert("RGB")
dr = ImageDraw.Draw(ov)
for ring in polygons + exclusions:
    dr.line([(k * lng + x0, -k * merc(lat) + y0) for lng, lat in ring], fill=(0, 255, 0), width=3)
ov.save(f"{BASE}/{CITY}_check.png")
print("saqlandi", CITY, len(polygons), "poligon,", len(exclusions), "ichki zona")
