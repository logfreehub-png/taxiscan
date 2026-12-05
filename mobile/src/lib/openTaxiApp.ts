import { Alert, Linking, Platform } from "react-native";
import * as IntentLauncher from "expo-intent-launcher";
import type { ServiceInfo } from "@/lib/api/types";

export type LatLng = { lat: number; lng: number; label?: string };
/** Oraliq manzil (A → B → C dagi B) — nomi foydalanuvchiga ko'rsatish uchun */
export type StopPoint = LatLng & { label?: string };

// Bizdagi tarif kodi -> Yandex'ning ichki tarif (level) slug'i
const YANDEX_LEVEL: Record<string, string> = {
  econom: "econom",
  comfort: "business",
  comfort_plus: "comfortplus",
  business: "vip",
};

interface BrandConfig {
  name: string;
  deeplinks: (s: LatLng, e: LatLng | null, tier?: string, stops?: StopPoint[]) => string[];
  /** Deeplink oraliq manzillarni qabul qiladimi (WB: dst1=, dst2=...) */
  supportsStops?: boolean;
  /** Android: birinchi deeplink shu activity'ga aniq intent bilan yuboriladi (Uklon) */
  androidIntent?: { pkg: string; activity: string };
  androidPackages: string[];
  iosAppId?: string;
  website?: string;
}

/** Uklon "rideRequest" havolasi: A (pickup) va B (dropoff) koordinata + manzil nomi bilan */
function uklonRideUrl(s: LatLng, e: LatLng): string {
  const pt = (p: LatLng) => `${p.lat.toFixed(6)}`;
  const ln = (p: LatLng) => `${p.lng.toFixed(6)}`;
  const addr = (p: LatLng) => encodeURIComponent(p.label || `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`);
  return (
    `https://uklon.com.ua/ul?action=rideRequest` +
    `&pickup[latitude]=${pt(s)}&pickup[longitude]=${ln(s)}&pickup[address]=${addr(s)}` +
    `&dropoff[latitude]=${pt(e)}&dropoff[longitude]=${ln(e)}&dropoff[address]=${addr(e)}`
  );
}

const BRANDS: Record<string, BrandConfig> = {
  yandex_go: {
    name: "Yandex Go",
    deeplinks: (s, e, tier) => {
      const lvl = tier ? YANDEX_LEVEL[tier] : undefined;
      const q =
        `start-lat=${s.lat}&start-lon=${s.lng}` +
        (e ? `&end-lat=${e.lat}&end-lon=${e.lng}` : "") +
        (lvl ? `&level=${lvl}` : "");
      return [
        `yandextaxi://route?${q}`,
        `yandexgo://route?${q}`,
        `yandextaxi://`,
        `yandexgo://`,
      ];
    },
    androidPackages: ["ru.yandex.taxi", "com.yandex.taxi", "ru.yandex.go"],
    iosAppId: "472650686",
    website: "https://taxi.yandex.uz",
  },
  fasten: {
    name: "Fasten",
    deeplinks: (s, e) => {
      const q =
        `start-lat=${s.lat}&start-lon=${s.lng}` +
        (e ? `&end-lat=${e.lat}&end-lon=${e.lng}` : "");
      return [
        `fasten://route?${q}`,
        `fastentashkent://route?${q}`,
        `fasten://`,
        `fastentashkent://`,
        `fasten-rider://`,
      ];
    },
    androidPackages: ["com.fasten.tashkent", "com.fasten.rider", "ru.yandex.fasten"],
    iosAppId: "1558231268",
    website: "https://fasten.com/uz_uz",
  },
  uklon: {
    name: "Uklon",
    // Uklon (ua.com.uklontaxi) A va B ni faqat "rideRequest" havolasi orqali qabul qiladi
    // (ilova kodidan topilgan, telefonda tekshirilgan):
    //   https://uklon.com.ua/ul?action=rideRequest&pickup[latitude]=..&pickup[longitude]=..
    //     &pickup[address]=..&dropoff[latitude]=..&dropoff[longitude]=..&dropoff[address]=..
    // ESKI: uklon:// / uklonpassenger:// (bunday sxema yo'q, ilova ochilmasdi), keyin
    // geo:LAT,LON (faqat B; A doim telefon GPS'idan olinardi).
    // Android'da tasdiqlangan app-link bo'lsa ham intent aniq activity'ga yuboriladi —
    // brauzer ochilib qolmasligi uchun (androidIntent).
    androidIntent: { pkg: "ua.com.uklontaxi", activity: "ua.com.uklontaxi.screen.start.StartActivity" },
    deeplinks: (s, e) => (e ? [uklonRideUrl(s, e)] : []).concat([`uklonapp://`]),
    androidPackages: ["ua.com.uklontaxi", "ua.com.uklon"],
    iosAppId: "509015707",
    website: "https://uklon.uz",
  },
  mytaxi: {
    name: "MyTaxi",
    deeplinks: (s, e) => {
      const q =
        `start_lat=${s.lat}&start_lng=${s.lng}` +
        (e ? `&end_lat=${e.lat}&end_lng=${e.lng}` : "");
      const q2 =
        `start-lat=${s.lat}&start-lon=${s.lng}` +
        (e ? `&end-lat=${e.lat}&end-lon=${e.lng}` : "");
      return [
        `mytaxi://route?${q}`,
        `mytaxi://order?${q}`,
        `mytaxi://route?${q2}`,
        `mytaxi://`,
      ];
    },
    androidPackages: ["com.uznewmax.mytaxi", "uz.mytaxi.client", "net.mytaxi.passenger"],
    iosAppId: "865012817",
    website: "https://mytaxi.uz",
  },
  wb_taxi: {
    name: "WB Taxi",
    supportsStops: true,
    deeplinks: (s, e, _tier, stops) => {
      const q =
        `start_lat=${s.lat}&start_lng=${s.lng}` +
        (e ? `&end_lat=${e.lat}&end_lng=${e.lng}` : "");
      // WB ilovasining haqiqiy formati: from=lat,lon&to=lat,lon&dst1=lat,lon (oraliq)
      const ride = e
        ? `wb-taxi://ride?from=${s.lat},${s.lng}&to=${e.lat},${e.lng}` +
          (stops || []).map((p, i) => `&dst${i + 1}=${p.lat},${p.lng}`).join("")
        : "";
      return [
        ...(ride ? [ride] : []),
        `wbtaxi://route?${q}`,
        `wbtaxi://`,
        `wb-taxi://`,
        `wildberries-taxi://`,
      ];
    },
    androidPackages: ["uz.wildberries.taxi.client", "ru.wildberries.client"],
    website: "https://wbtaxi.uz",
  },
};

const ALIASES: Record<string, string> = {
  yandex: "yandex_go",
  yandexgo: "yandex_go",
  yandex_go: "yandex_go",
  uklon: "uklon",
  fast: "fasten",
  fasten: "fasten",
  wb: "wb_taxi",
  wbtaxi: "wb_taxi",
  wb_taxi: "wb_taxi",
  mytaxi: "mytaxi",
  my_taxi: "mytaxi",
};

function brandKey(code: string): string {
  const clean = (code || "").split("__")[0].toLowerCase().replace(/[^a-z_]/g, "");
  return ALIASES[clean] || clean;
}

/**
 * Havolani to'g'ridan-to'g'ri ochish.
 * Android 11+ da canOpenURL tekshirmasdan to'g'ridan-to'g'ri openURL chaqiriladi.
 * Chunki canOpenURL <queries> yo'qligi sababli o'rnatilgan ilovalarga ham false qaytaradi.
 */
/**
 * Android: VIEW intentini aniq activity'ga yuborish (tanlash oynasi / brauzersiz).
 * expo-intent-launcher paketni faqat className bilan birga qo'llaydi. startActivityAsync
 * ilova yopilguncha kutadi — shuning uchun faqat darhol xato (o'rnatilmagan) tekshiriladi.
 */
async function tryExplicitIntent(target: { pkg: string; activity: string }, url: string): Promise<boolean> {
  if (Platform.OS !== "android") return false;
  const started = IntentLauncher.startActivityAsync("android.intent.action.VIEW", {
    data: url,
    packageName: target.pkg,
    className: target.activity,
  }).then(
    () => true,
    () => false
  );
  return Promise.race([started, new Promise<boolean>((r) => setTimeout(() => r(true), 1200))]);
}

async function tryDirectOpen(url: string): Promise<boolean> {
  if (!url) return false;
  try {
    await Linking.openURL(url);
    return true;
  } catch {
    return false;
  }
}

export async function openTaxiApp(
  service: ServiceInfo,
  start: LatLng,
  end: LatLng | null,
  stops: StopPoint[] = []
): Promise<void> {
  const key = brandKey(service.code || service.brand || service.name);
  await openTaxiAppByCode(key, start, end, service.deeplink_template, (service as any).tier, stops);
}

/** Oraliq manzilni deeplink orqali uzata olmaydigan ilova uchun ogohlantirish.
 *  Foydalanuvchi "Ochish" ni bossa true. */
function confirmManualStops(brandName: string, stops: StopPoint[]): Promise<boolean> {
  const names = stops
    .map((p, i) => `${String.fromCharCode(66 + i)}: ${p.label || `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`}`)
    .join("\n");
  return new Promise((resolve) =>
    Alert.alert(
      `${brandName}: oraliq manzil`,
      `${brandName} ilovasi faqat oxirgi manzil bilan ochiladi. Oraliq manzilni ilovada ` +
        `«+» (bekat qo'shish) tugmasi orqali qo'shing:\n\n${names}`,
      [
        { text: "Bekor qilish", style: "cancel", onPress: () => resolve(false) },
        { text: "Ochish", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) }
    )
  );
}

export async function openTaxiAppByCode(
  code: string,
  start: LatLng,
  end: LatLng | null,
  customTemplate?: string,
  tier?: string,
  stops: StopPoint[] = []
): Promise<void> {
  const key = brandKey(code);
  const meta = BRANDS[key];
  if (!meta) return;
  const brandName = meta.name || code;

  // Yandex / Uklon deeplinkida oraliq nuqta parametri yo'q (ilova kodidan tekshirilgan) —
  // foydalanuvchiga B manzilni ilovada qo'shishni eslatamiz
  if (stops.length > 0 && end && !meta.supportsStops) {
    if (!(await confirmManualStops(brandName, stops))) return;
  }

  const candidateUrls: string[] = [];

  // 1) Agar backend custom shablon bergan bo'lsa va u faqat shu brendga tegishli bo'lsa
  if (customTemplate && !/^https?:/i.test(customTemplate)) {
    let filled = customTemplate
      .replace("{start_lat}", String(start.lat))
      .replace("{start_lng}", String(start.lng));
    if (end) {
      filled = filled
        .replace("{end_lat}", String(end.lat))
        .replace("{end_lng}", String(end.lng));
    }
    // Eski backend shablonida oraliq nuqtalar bo'lmasa — WB uchun o'zimiz qo'shamiz
    if (meta.supportsStops && stops.length > 0 && filled.startsWith("wb-taxi://") && !filled.includes("dst1=")) {
      filled += stops.map((p, i) => `&dst${i + 1}=${p.lat},${p.lng}`).join("");
    }
    if (!filled.includes("{end_")) {
      candidateUrls.push(filled);
    }
  }

  // 2) Faqat va faqat shu brendga tegishli deeplinklar
  if (meta.deeplinks) {
    candidateUrls.push(...meta.deeplinks(start, end, tier, stops));
  }

  // 3) Android: birinchi havola aniq activity'ga (Uklon) — eng ishonchli yo'l
  if (meta.androidIntent && candidateUrls[0] && (await tryExplicitIntent(meta.androidIntent, candidateUrls[0]))) {
    return;
  }

  // 4) Har bir deeplinkni to'g'ridan-to'g'ri ochishga harakat qilamiz.
  // Android'da https havola (Uklon) aniq intent bilan ochilmagan bo'lsa ilova yo'q —
  // uni brauzerda ochmaymiz, pastdagi "yuklab olish" taklifi chiqadi
  for (const url of candidateUrls) {
    if (Platform.OS === "android" && meta.androidIntent && /^https?:/i.test(url)) continue;
    const success = await tryDirectOpen(url);
    if (success) {
      return;
    }
  }

  // 4) Agar ilova o'rnatilmagan bo'lsa (barcha deeplinklar xato bergan bo'lsa) — Play Market / App Store taklifi
  const pkg = meta.androidPackages[0];
  Alert.alert(
    `${brandName} ilovasi`,
    `Telefoningizda ${brandName} ilovasi topilmadi. Play Marketdan yuklab olasizmi?`,
    [
      { text: "Yo'q", style: "cancel" },
      {
        text: "Yuklab olish",
        onPress: () => {
          if (Platform.OS === "android") {
            // Oldin market:// ilova do'konini ochadi, bo'lmasa veb-havola
            Linking.openURL(`market://details?id=${pkg}`).catch(() => {
              Linking.openURL(`https://play.google.com/store/apps/details?id=${pkg}`).catch(() => {});
            });
          } else {
            const storeUrl = `https://apps.apple.com/app/id${meta.iosAppId || ""}`;
            Linking.openURL(storeUrl).catch(() => {});
          }
        },
      },
    ]
  );
}

/* =========================================================================
   HAYDOVCHILAR UCHUN ILOVALAR (DRIVER APPS)
   - Yandex -> Yandex Pro
   - Fasten -> Yandex Pro (O'zbekistonda Fasten haydovchilari Yandex Pro orqali ishlaydi)
   - Uklon  -> Uklon Driver
   - MyTaxi -> MyTaxi Driver
   - WB     -> WB Flot (Wildberries Fleet)
========================================================================= */

interface DriverBrandConfig {
  name: string;
  deeplinks: (s?: LatLng | null) => string[];
  androidPackages: string[];
  iosAppId?: string;
  playStoreUrl?: string;
}

const DRIVER_BRANDS: Record<string, DriverBrandConfig> = {
  yandex_go: {
    name: "Yandex Pro",
    deeplinks: () => [
      "taximeter://",
      "yandextaximeter://",
      "yandexpro://",
      "intent:#Intent;package=ru.yandex.taximeter;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
      "intent:#Intent;package=com.yandex.taximeter;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
    ],
    androidPackages: ["ru.yandex.taximeter", "com.yandex.taximeter"],
    iosAppId: "1482813587",
    playStoreUrl: "https://play.google.com/store/apps/details?id=ru.yandex.taximeter",
  },
  fasten: {
    name: "Yandex Pro", // Fasten haydovchilari O'zbekistonda Yandex Pro orqali buyurtma olishadi
    deeplinks: () => [
      "taximeter://",
      "yandextaximeter://",
      "yandexpro://",
      "intent:#Intent;package=ru.yandex.taximeter;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
      "intent:#Intent;package=com.yandex.taximeter;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
    ],
    androidPackages: ["ru.yandex.taximeter", "com.yandex.taximeter"],
    iosAppId: "1482813587",
    playStoreUrl: "https://play.google.com/store/apps/details?id=ru.yandex.taximeter",
  },
  uklon: {
    name: "Uklon Driver",
    deeplinks: () => [
      "uklondriver://",
      "uklon-driver://",
      "uklon://driver",
      "intent:#Intent;package=ua.com.uklon.driver;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
    ],
    androidPackages: ["ua.com.uklon.driver"],
    iosAppId: "956873539",
    playStoreUrl: "https://play.google.com/store/apps/details?id=ua.com.uklon.driver",
  },
  mytaxi: {
    name: "MyTaxi Driver",
    deeplinks: () => [
      "mytaxidriver://",
      "mytaxi-driver://",
      "mytaxi://driver",
      "intent:#Intent;package=com.uznewmax.mytaxidriver;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
      "intent:#Intent;package=uz.mytaxi.driver;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
    ],
    androidPackages: ["com.uznewmax.mytaxidriver", "uz.mytaxi.driver"],
    iosAppId: "951478726",
    playStoreUrl: "https://play.google.com/store/apps/details?id=com.uznewmax.mytaxidriver",
  },
  wb_taxi: {
    name: "WB Flot",
    deeplinks: () => [
      "wbflot://",
      "wbfleet://",
      "wb-flot://",
      "wbtaxidriver://",
      "intent:#Intent;package=uz.wildberries.taxi.driver;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
      "intent:#Intent;package=ru.wildberries.taxi.driver;action=android.intent.action.MAIN;category=android.intent.category.LAUNCHER;end",
    ],
    androidPackages: ["uz.wildberries.taxi.driver", "ru.wildberries.taxi.driver"],
    playStoreUrl: "https://play.google.com/store/apps/details?id=uz.wildberries.taxi.driver",
  },
};

/**
 * Haydovchilar uchun mos dasturni (Yandex Pro, Uklon Driver, MyTaxi Driver, WB Flot) ochish
 */
export async function openDriverTaxiApp(
  service: ServiceInfo,
  loc?: LatLng | null
): Promise<void> {
  const key = brandKey(service.code || service.brand || service.name);
  await openDriverTaxiAppByCode(key, loc);
}

export async function openDriverTaxiAppByCode(
  code: string,
  loc?: LatLng | null
): Promise<void> {
  const key = brandKey(code);
  const meta = DRIVER_BRANDS[key];
  if (!meta) return;
  const brandName = meta.name || code;

  const candidateUrls = meta.deeplinks(loc);

  // 1) Har bir deeplinkni ochishga urinib ko'ramiz
  for (const url of candidateUrls) {
    const success = await tryDirectOpen(url);
    if (success) {
      return;
    }
  }

  // 2) Agar ilova o'rnatilmagan bo'lsa — Play Market / App Store taklifi
  const pkg = meta.androidPackages[0];
  Alert.alert(
    `${brandName} ilovasi`,
    `Telefoningizda haydovchilar uchun ${brandName} ilovasi topilmadi. Play Marketdan yuklab olasizmi?`,
    [
      { text: "Yo'q", style: "cancel" },
      {
        text: "Yuklab olish",
        onPress: () => {
          if (Platform.OS === "android") {
            Linking.openURL(`market://details?id=${pkg}`).catch(() => {
              Linking.openURL(meta.playStoreUrl || `https://play.google.com/store/apps/details?id=${pkg}`).catch(() => {});
            });
          } else if (meta.iosAppId) {
            Linking.openURL(`https://apps.apple.com/app/id${meta.iosAppId}`).catch(() => {});
          }
        },
      },
    ]
  );
}
