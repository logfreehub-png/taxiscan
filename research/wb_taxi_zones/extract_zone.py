"""WB Taxi xizmat hududi (qizil zona teshigi) chegarasini screenshotlardan ajratib olish.

Kirish (scratchpad papkasida):
  dl5.png  - deeplink from=41.47,69.58 to=41.225,69.18 (ikki marker bilan kalibrlash)
  wb2.png  - marshrutsiz toza ko'rinish (chegara shu yerdan olinadi)
  dl3.png, dl4.png - shahar ichidagi kichik zonalar uchun yaqin ko'rinishlar
Chiqish: wb_zones.geojson, overlay_wb2.png, small_*.png
"""
import json
import math
import sys

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage

BASE = sys.argv[1]
S = 1200 / 905  # ko'rsatilgan -> asl piksel


def merc(lat):
    return math.degrees(math.log(math.tan(math.pi / 4 + math.radians(lat) / 2)))


def imerc(m):
    return math.degrees(2 * math.atan(math.exp(math.radians(m))) - math.pi / 2)


def load(name):
    return np.asarray(Image.open(f"{BASE}/{name}.png").convert("RGB")).astype(int)


def center(img, cx, cy, r, pred):
    x0, y0 = int(cx * S - r), int(cy * S - r)
    ys, xs = np.nonzero(pred(img[y0:y0 + 2 * r, x0:x0 + 2 * r]))
    return np.array([x0 + xs.mean(), y0 + ys.mean()])


purple = lambda w: (w[..., 0] > 120) & (w[..., 2] > 200) & (w[..., 1] < 90)
gray_ring = lambda w: (abs(w[..., 0] - w[..., 1]) < 12) & (abs(w[..., 1] - w[..., 2]) < 12) & (w[..., 0] > 120)
white = lambda w: w.min(axis=2) > 225
pink = lambda w: (w[..., 0] > 200) & (w[..., 1] > 140) & (w[..., 1] < 200) & (w[..., 2] > 120) & (w[..., 2] < 190)


class Calib:
    """Web Mercator: px = k*lng + x0, py = -k*merc(lat) + y0."""

    def __init__(self, pts):
        A, b = [], []
        for (px, py), (lat, lng) in pts:
            A.append([lng, 1, 0]); b.append(px)
            A.append([-merc(lat), 0, 1]); b.append(py)
        A, b = np.array(A), np.array(b)
        (self.k, self.x0, self.y0), *_ = np.linalg.lstsq(A, b, rcond=None)
        self.res = A @ np.array([self.k, self.x0, self.y0]) - b
        self.m_per_px = 111320 * math.cos(math.radians(41.3)) / self.k

    def to_ll(self, px, py):
        return imerc((self.y0 - py) / self.k), (px - self.x0) / self.k


def similarity(src, dst):
    """dst = s*src + t (aylanishsiz), eng kichik kvadratlar."""
    src, dst = np.array(src, float), np.array(dst, float)
    A = np.zeros((2 * len(src), 3)); b = dst.reshape(-1)
    A[0::2, 0] = src[:, 0]; A[0::2, 1] = 1
    A[1::2, 0] = src[:, 1]; A[1::2, 2] = 1
    (s, tx, ty), *_ = np.linalg.lstsq(A, b, rcond=None)
    res = (A @ np.array([s, tx, ty]) - b).reshape(-1, 2)
    return (s, tx, ty), res


def trace(mask):
    """Moore-neighbour kontur kuzatish -> tartiblangan (x, y) chegaraviy piksellar."""
    m = np.pad(mask, 1)
    ys, xs = np.nonzero(m)
    i = np.lexsort((xs, ys))[0]
    start = (ys[i], xs[i])
    nb = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)]
    pts, cur, d = [start], start, 6
    while True:
        for j in range(8):
            dd = (d + j) % 8
            ny, nx = cur[0] + nb[dd][0], cur[1] + nb[dd][1]
            if m[ny, nx]:
                cur, d = (ny, nx), (dd + 5) % 8
                break
        if cur == start:
            break
        pts.append(cur)
    return np.array([(x - 1, y - 1) for y, x in pts], float)


def simplify(pts, eps):
    """Douglas-Peucker."""
    if len(pts) < 3:
        return pts
    a, b = pts[0], pts[-1]
    ab = b - a
    n = np.hypot(*ab) or 1.0
    d = np.abs(ab[0] * (pts[:, 1] - a[1]) - ab[1] * (pts[:, 0] - a[0])) / n
    i = int(np.argmax(d))
    if d[i] > eps:
        return np.vstack([simplify(pts[:i + 1], eps)[:-1], simplify(pts[i:], eps)])
    return np.array([a, b])


def simplify_ring(ring, eps):
    """Yopiq halqa: boshidan eng uzoq nuqtada ikkiga bo'lib, har birini soddalashtirish."""
    far = int(np.argmax(np.hypot(*(ring - ring[0]).T)))
    a = simplify(ring[:far + 1], eps)
    b = simplify(np.vstack([ring[far:], ring[:1]]), eps)
    return np.vstack([a[:-1], b[:-1]])


def ring_to_ll(ring_px, to_ll):
    ring = simplify_ring(ring_px, 0.8)
    out = [list(map(lambda v: round(v, 6), to_ll(x, y)))[::-1] for x, y in ring]
    if out[0] != out[-1]:
        out.append(out[0])
    return out  # GeoJSON: [lng, lat]


features = []

# --- 1) dl5 kalibrlash ---------------------------------------------------------
dl5 = load("dl5")
cal = Calib([
    (center(dl5, 741, 307, 22, purple), (41.4700, 69.5800)),
    (center(dl5, 159, 784, 26, gray_ring), (41.2250, 69.1800)),
])
print(f"dl5: {cal.m_per_px:.1f} m/px, marker qoldiq px={cal.res.round(2)}")

# --- 2) wb2 -> dl5 (umumiy shaharcha nuqtalari) ----------------------------------
wb2 = load("wb2")
pairs = [
    ((358, 833, white), (164, 305, white)),    # Saryagash
    ((533, 955, white), (431, 489, white)),    # markaz-shimol nuqtasi
    ((627, 936, white), (575, 459, white)),    # Kibray
    ((820, 1069, pink), (867, 663, pink)),     # Parkent
]
src = [center(wb2, a[0], a[1], 14, a[2]) for a, _ in pairs]
dst = [center(dl5, b[0], b[1], 14, b[2]) for _, b in pairs]
(s, tx, ty), res = similarity(src, dst)
print(f"wb2->dl5: s={s:.4f}, qoldiq px={np.abs(res).max():.2f}")
wb_to_ll = lambda x, y: cal.to_ll(s * x + tx, s * y + ty)
print(f"wb2 aniqligi ~{cal.m_per_px * s:.0f} m/px")

# --- 3) wb2 dan xizmat hududi ----------------------------------------------------
R, G, B = wb2[..., 0], wb2[..., 1], wb2[..., 2]
red = (R - B > 25) & (R > 55)
# UI: joylashuv tugmasi (qizil zona ustida turgan qora doira) — qizil deb hisoblaymiz
yy, xx = np.mgrid[:red.shape[0], :red.shape[1]]
red |= np.hypot(xx - 816 * S, yy - 1366 * S) < 52 * S
hole = ndimage.binary_opening(~red, iterations=1)
lab, n = ndimage.label(hole)
H, W = hole.shape
zones = []
for i in range(1, n + 1):
    comp = lab == i
    ys, xs = np.nonzero(comp)
    if len(xs) < 800:
        continue
    if ys.min() == 0 or xs.min() == 0 or ys.max() == H - 1 or xs.max() == W - 1:
        continue  # ekran chetiga tegadigan (Qozog'iston, panel) — tashqi
    comp = ndimage.binary_fill_holes(comp)
    comp = ndimage.binary_dilation(comp)  # chiziq qalinligining yarmi
    zones.append(comp)
    ring = ring_to_ll(trace(comp), wb_to_ll)
    lat_c, lng_c = wb_to_ll(xs.mean(), ys.mean())
    print(f"hudud {len(zones)}: {len(xs)} px, markaz {lat_c:.4f},{lng_c:.4f}, {len(ring)} nuqta")
    features.append({"type": "Feature",
                     "properties": {"kind": "service_area", "source": "wb2", "px": int(len(xs))},
                     "geometry": {"type": "Polygon", "coordinates": [ring]}})

ov = Image.open(f"{BASE}/wb2.png").convert("RGB")
dr = ImageDraw.Draw(ov)
for z in zones:
    edge = z & ~ndimage.binary_erosion(z)
    for y, x in zip(*np.nonzero(edge)):
        dr.point((x, y), fill=(0, 255, 0))
ov.save(f"{BASE}/overlay_wb2.png")

# Tekshiruv: topilgan koordinatalarni dl5 ga (boshqa ko'rinish, o'z kalibrlashi) qayta proyeksiya
ov5 = Image.open(f"{BASE}/dl5.png").convert("RGB")
dr5 = ImageDraw.Draw(ov5)
for f in features:
    pts = [(cal.k * lng + cal.x0, -cal.k * merc(lat) + cal.y0) for lng, lat in f["geometry"]["coordinates"][0]]
    dr5.line(pts, fill=(0, 255, 0), width=2)
ov5.save(f"{BASE}/overlay_dl5.png")

# --- 4) Shahar ichidagi kichik qizil zonalar (dl3, dl4) ---------------------------
views = {
    "dl3": [((165, 298), purple, (41.3600, 69.2200)), ((740, 790), gray_ring, (41.2700, 69.3600))],
    "dl4": [((701, 252), purple, (41.3400, 69.3300)), ((201, 797), gray_ring, (41.2500, 69.2200))],
}
for name, marks in views.items():
    img = load(name)
    c = Calib([(center(img, x, y, 26, p), ll) for (x, y), p, ll in marks])
    R, G, B = img[..., 0], img[..., 1], img[..., 2]
    orange = (R - B > 60) & (R > 120)
    # faqat ekranning markaziy qismi (tashqi chegara va UI dan uzoq)
    roi = np.zeros_like(orange)
    roi[int(250 * S):int(700 * S), int(150 * S):int(650 * S)] = True
    lab, n = ndimage.label(ndimage.binary_closing(orange & roi, iterations=2))
    for i in range(1, n + 1):
        comp = ndimage.binary_fill_holes(lab == i)
        ys, xs = np.nonzero(comp)
        if len(xs) < 150:
            continue
        lat_c, lng_c = c.to_ll(xs.mean(), ys.mean())
        ring = ring_to_ll(trace(comp), c.to_ll)
        w_m = (xs.max() - xs.min()) * c.m_per_px
        h_m = (ys.max() - ys.min()) * c.m_per_px
        print(f"{name} kichik zona: markaz {lat_c:.5f},{lng_c:.5f}  ~{w_m:.0f}x{h_m:.0f} m  ({c.m_per_px:.1f} m/px)")
        features.append({"type": "Feature",
                          "properties": {"kind": "small_red_zone", "source": name,
                                         "center": [round(lng_c, 6), round(lat_c, 6)]},
                          "geometry": {"type": "Polygon", "coordinates": [ring]}})

with open(f"{BASE}/wb_zones.geojson", "w", encoding="utf-8") as f:
    json.dump({"type": "FeatureCollection", "features": features}, f, ensure_ascii=False, indent=1)
print("saqlandi:", len(features), "ta poligon")
