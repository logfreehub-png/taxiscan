import { useEffect, useState } from "react";
import { apiGet } from "@/lib/api/client";
import type { MapRestrictedZone } from "@/components/MapWebView";

interface CoverageZoneDto {
  brand: string;
  color: string;
  label: string;
  polygons: [number, number][][]; // [lng, lat]
  exclusions: [number, number][][];
}

const toLatLng = (ring: [number, number][]) =>
  ring.map(([lng, lat]) => [lat, lng] as [number, number]);

// Bir marta yuklanadi — zonalar kamdan-kam o'zgaradi
let cache: MapRestrictedZone[] | null = null;
let pending: Promise<MapRestrictedZone[]> | null = null;

function loadZones(): Promise<MapRestrictedZone[]> {
  if (cache) return Promise.resolve(cache);
  if (!pending) {
    pending = apiGet<{ results: CoverageZoneDto[]; country?: [number, number][][] }>("/taxi/coverage-zones/", { auth: false })
      .then((r) => {
        const country = (r.country || []).map(toLatLng);
        cache = (r.results || []).map((z) => ({
          brand: z.brand,
          label: z.label,
          areas: z.polygons.map(toLatLng),
          exclusions: z.exclusions.map(toLatLng),
          country,
        }));
        return cache;
      })
      .catch(() => {
        pending = null; // keyingi safar qayta urinib ko'radi
        return [];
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
 */
export function snapToServiceArea(
  zones: MapRestrictedZone[],
  lat: number,
  lng: number
): { lat: number; lng: number } | null {
  if (isInServiceArea(zones, lat, lng)) return null;
  const rings = zones.flatMap((z) => [
    ...z.areas.filter((r) => !inRing(lat, lng, r)),
    ...z.exclusions.filter((r) => inRing(lat, lng, r)),
  ]);
  const cands = rings.map((r) => nearestOnRing(lat, lng, r)).sort((a, b) => a.km - b.km);
  for (const c of cands) {
    if (c.km > MAX_SNAP_KM) break;
    // Chegaradan biroz ichkariga: asl nuqtadan chegara tomon yo'nalishni davom ettiramiz
    const dLat = c.lat - lat, dLng = c.lng - lng;
    const n = Math.hypot(dLat, dLng * Math.cos((lat * Math.PI) / 180)) || 1;
    for (const m of [0.04, 0.1, 0.25]) {
      const step = m / 111.32 / n;
      const p = { lat: c.lat + dLat * step, lng: c.lng + dLng * step };
      if (isInServiceArea(zones, p.lat, p.lng)) return p;
    }
  }
  return null;
}

/** Xizmat hududi poligonli brendlar (WB Taxi) — xaritada qizil zona uchun. */
export function useCoverageZones(): MapRestrictedZone[] {
  const [zones, setZones] = useState<MapRestrictedZone[]>(cache || []);
  useEffect(() => {
    let alive = true;
    loadZones().then((z) => alive && setZones(z));
    return () => {
      alive = false;
    };
  }, []);
  return zones;
}
