import { useEffect, useState } from "react";
import { AppState } from "react-native";
import { apiGet } from "@/lib/api/client";
import type { MapRestrictedZone } from "@/components/MapWebView";

interface CoverageZoneDto {
  brand: string;
  color: string;
  label: string;
  polygons: [number, number][][]; // [lng, lat]
  cities?: string[]; // har poligonning shahri, polygons tartibida
  exclusions: [number, number][][];
}

const toLatLng = (ring: [number, number][]) =>
  ring.map(([lng, lat]) => [lat, lng] as [number, number]);

// Zonalar keshlanadi, lekin admin viloyatni yopsa/ochsa (yopiq viloyat shaharlari
// qizil zonaga qo'shiladi) yangilanishi kerak — TTL o'tgach qayta yuklanadi
const TTL_MS = 2 * 60_000;
let cache: MapRestrictedZone[] | null = null;
let cachedAt = 0;
let pending: Promise<MapRestrictedZone[]> | null = null;

function loadZones(): Promise<MapRestrictedZone[]> {
  if (cache && Date.now() - cachedAt < TTL_MS) return Promise.resolve(cache);
  if (!pending) {
    pending = apiGet<{ results: CoverageZoneDto[]; country?: [number, number][][] }>("/taxi/coverage-zones/", { auth: false })
      .then((r) => {
        const country = (r.country || []).map(toLatLng);
        cache = (r.results || []).map((z) => ({
          brand: z.brand,
          label: z.label,
          areas: z.polygons.map(toLatLng),
          cities: z.cities || [],
          exclusions: z.exclusions.map(toLatLng),
          country,
        }));
        cachedAt = Date.now();
        pending = null;
        return cache;
      })
      .catch(() => {
        pending = null; // keyingi safar qayta urinib ko'radi
        return cache || [];
      });
  }
  return pending;
}

type Ring = [number, number][]; // [lat, lng]

function inRing(lat: number, lng: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i];
    const [yj, xj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Nuqta qizil zonadan tashqaridami (xizmat hududi ichida). Zonalar yuklanmagan bo'lsa — true. */
export function isInServiceArea(zones: MapRestrictedZone[], lat: number, lng: number): boolean {
  if (!zones.length) return true;
  return zones.some(
    (z) => z.areas.some((r) => inRing(lat, lng, r)) && !z.exclusions.some((r) => inRing(lat, lng, r))
  );
}

/**
 * Nuqta joylashgan shahar (WB hududi bo'yicha); qizil zonada bo'lsa — null.
 * Marshrut faqat bitta shahar ichida bo'ladi: A va B ning shahri bir xil bo'lishi kerak.
 */
export function cityAt(zones: MapRestrictedZone[], lat: number, lng: number): string | null {
  for (const z of zones) {
    if (z.exclusions.some((r) => inRing(lat, lng, r))) return null;
    const i = z.areas.findIndex((r) => inRing(lat, lng, r));
    if (i >= 0) return (z.cities && z.cities[i]) || z.label || "";
  }
  return null;
}

/**
 * Nuqta qaysi shahar chegarasi ichida — shahar ichidagi qizil zonalarni (Chorsu kabi)
 * hisobga olmasdan. Shahar tashqarisida bo'lsa — null.
 */
export function cityAround(zones: MapRestrictedZone[], lat: number, lng: number): string | null {
  for (const z of zones) {
    const i = z.areas.findIndex((r) => inRing(lat, lng, r));
    if (i >= 0) return (z.cities && z.cities[i]) || z.label || "";
  }
  return null;
}

/** A va B bir shahardami (zonalar yuklanmagan bo'lsa — cheklov yo'q). */
export function sameCity(
  zones: MapRestrictedZone[],
  a: { lat: number; lng: number },
  b: { lat: number; lng: number }
): boolean {
  if (!zones.length) return true;
  return cityAt(zones, a.lat, a.lng) === cityAt(zones, b.lat, b.lng);
}

/** Ring chegarasidagi eng yaqin nuqta (lokal tekis proyeksiyada), masofa km da. */
function nearestOnRing(lat: number, lng: number, ring: Ring) {
  const kx = Math.cos((lat * Math.PI) / 180);
  let best = { lat: ring[0][0], lng: ring[0][1], d2: Infinity };
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const ax = ring[j][1] * kx, ay = ring[j][0];
    const bx = ring[i][1] * kx, by = ring[i][0];
    const px = lng * kx, py = lat;
    const dx = bx - ax, dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-12;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
    const cx = ax + t * dx, cy = ay + t * dy;
    const d2 = (px - cx) ** 2 + (py - cy) ** 2;
    if (d2 < best.d2) best = { lat: cy, lng: cx / kx, d2 };
  }
  return { lat: best.lat, lng: best.lng, km: Math.sqrt(best.d2) * 111.32 };
}

/** Qizil zonadan qaytarishning eng katta masofasi — undan uzoqda (boshqa shaharda) tegmaymiz. */
const MAX_SNAP_KM = 20;

/**
 * Nuqta qizil zonada bo'lsa — eng yaqin ruxsat etilgan nuqtani qaytaradi (chegaradan
 * ~40 m ichkarida). Ruxsat etilgan joyda bo'lsa yoki yaqin hudud yo'q bo'lsa — null.
 *
 * city berilsa (masalan B uchun — A ning shahri), faqat shu shahar ichiga qaytariladi va
 * masofa cheklovi yo'q: boshqa viloyatga manzil qo'yib bo'lmaydi.
 */
export function snapToServiceArea(
  zones: MapRestrictedZone[],
  lat: number,
  lng: number,
  city?: string | null
): { lat: number; lng: number } | null {
  const ok = (p: { lat: number; lng: number }) =>
    city ? cityAt(zones, p.lat, p.lng) === city : isInServiceArea(zones, p.lat, p.lng);
  if (!zones.length || ok({ lat, lng })) return null;
  const rings = zones.flatMap((z) => [
    ...z.areas.filter((r, i) => !inRing(lat, lng, r) && (!city || (z.cities || [])[i] === city)),
    ...z.exclusions.filter((r) => inRing(lat, lng, r)),
  ]);
  const cands = rings.map((r) => nearestOnRing(lat, lng, r)).sort((a, b) => a.km - b.km);
  for (const c of cands) {
    if (!city && c.km > MAX_SNAP_KM) break;
    // Chegaradan biroz ichkariga: asl nuqtadan chegara tomon yo'nalishni davom ettiramiz
    const dLat = c.lat - lat, dLng = c.lng - lng;
    const n = Math.hypot(dLat, dLng * Math.cos((lat * Math.PI) / 180)) || 1;
    for (const m of [0.04, 0.1, 0.25]) {
      const step = m / 111.32 / n;
      const p = { lat: c.lat + dLat * step, lng: c.lng + dLng * step };
      if (ok(p)) return p;
    }
  }
  return null;
}

/** Xizmat hududi poligonli brendlar (WB Taxi) — xaritada qizil zona uchun. */
export function useCoverageZones(): MapRestrictedZone[] {
  const [zones, setZones] = useState<MapRestrictedZone[]>(cache || []);
  useEffect(() => {
    let alive = true;
    const refresh = () => loadZones().then((z) => alive && setZones(z));
    refresh();
    // Ilova oldinga chiqqanda va vaqti-vaqti bilan — admin o'zgarishi xaritaga tushsin
    const sub = AppState.addEventListener("change", (st) => st === "active" && refresh());
    const timer = setInterval(refresh, TTL_MS);
    return () => {
      alive = false;
      sub.remove();
      clearInterval(timer);
    };
  }, []);
  return zones;
}
