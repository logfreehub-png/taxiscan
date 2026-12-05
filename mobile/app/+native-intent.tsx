import { parseLocationUri, useGeoIntentStore } from "@/lib/geoIntent";

/**
 * Tashqaridan kelgan havolani expo-router sahifa yo'li sifatida ochishdan OLDIN ushlaydi.
 *
 * Telegram (va boshqa ilovalar) lokatsiyani "geo:41.3,69.2?q=41.3,69.2" yoki
 * "https://maps.google.com/maps?daddr=..." qilib ochadi. ESKI: router bu manzilni
 * sahifa deb qidirib "Unmatched Route" ekranini ko'rsatardi — lokatsiya B nuqtaga
 * tushmasdi. Endi lokatsiya saqlanadi va bosh sahifa ochiladi; PassengerHome uni
 * B nuqta qilib qo'yadi.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const loc = parseLocationUri(path) ?? parseLocationUri(asGeoUri(path));
    if (loc) {
      useGeoIntentStore.getState().setPendingDestination(loc);
      return "/";
    }
  } catch {
    /* tanilmagan havola — odatdagidek */
  }
  return path;
}

/**
 * Router "geo:" sxemasini ba'zan ilova sxemasiga almashtirib beradi:
 * "taxiscan://41.3264,69.2342?q=..." yoki "/41.3264,69.2342?q=...".
 * Bunday yo'lni yana "geo:..." ko'rinishiga qaytaramiz.
 */
function asGeoUri(path: string): string {
  const COORD = /^[+-]?\d+(\.\d+)?\s*,\s*[+-]?\d+(\.\d+)?/;
  let rest = path.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  if (!COORD.test(rest)) {
    // "exp://host:8081/--/41.3,69.2" yoki "/--/41.3,69.2" — host va "--/" tashlanadi
    rest = (path === rest ? rest : rest.replace(/^[^/]*/, "")).replace(/^\/+(?:--\/)?/, "");
  }
  return COORD.test(rest) ? `geo:${rest}` : "";
}
