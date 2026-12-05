import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  View,
  Text,
  StyleSheet,
  Pressable,
  ScrollView,
  ActivityIndicator,
  Dimensions,
  Platform,
  Image,
} from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { checkServiceArea } from "@/lib/serviceArea";
import * as Location from "expo-location";
import { useTheme } from "@/theme";
import { shadow } from "@/theme/shadow";
import { useAuth } from "@/store/auth";
import { MapWebView, type MapMarker, type MapRoute, type MapWebViewHandle } from "@/components/MapWebView";
import { AddressInput, type AddressValue } from "@/components/AddressInput";
import { MapPicker } from "@/components/MapPicker";
import { DestinationEditor } from "@/components/DestinationEditor";
import { addRecentAddress } from "@/lib/recentAddresses";
import { AppDrawer } from "@/components/AppDrawer";
import { MapNotifButton } from "@/components/MapNotifButton";
import { ServiceLogo } from "@/components/ui/ServiceLogo";
import { apiPost, isAbortError } from "@/lib/api/client";
import { reverseGeocode } from "@/lib/api/geocoding";
import { formatNum } from "@/lib/format";
import { openTaxiApp } from "@/lib/openTaxiApp";
import type { EstimateResponse, ServiceInfo, Tier } from "@/lib/api/types";
import { useIsPremium, canSearchToday, markSearchUsed, isFreeVisibleIndex } from "@/lib/subscription";
import { PaywallSheet } from "@/components/PaywallSheet";
import { useI18n } from "@/i18n";
import { useGeoIntentStore } from "@/lib/geoIntent";
import { useCoverageZones, snapToServiceArea, cityAt, cityAround, sameCity, isInServiceArea } from "@/lib/coverageZones";
import { showAlert } from "@/components/ui/AppAlert";
import { FadeIn, PulseOnChange, RateRowsSkeleton } from "@/components/ui/motion";
import { BrandSplashOverlay } from "@/components/BrandSplash";

// Yo'lovchi kartasidagi qisqa kod -> backend brend kodi (deeplink to'g'ri ilovaga borsin)
const BRAND_CODE: Record<string, string> = {
  yandex: "yandex_go",
  uklon: "uklon",
  wb: "wb_taxi",
  fasten: "fast",
  mytaxi: "mytaxi",
};

const { width: SCREEN_WIDTH } = Dimensions.get("window");

/** /taxi/estimate/ — server Yandex/WB telefon o'lchovini ~55 s gacha kutadi, zaxira bilan. */
const ESTIMATE_TIMEOUT_MS = 90_000;

interface QuickRateItem {
  code: string;
  name: string;
  price: number;
  iconBg: string;
  badgeText?: string;
  ionIcon?: keyof typeof Ionicons.glyphMap;
  /** Real narx hali kelmagan (telefon o'lchayapti) — narx o'rnida loading */
  pending?: boolean;
  /** Brend bu yo'nalishda ishlamaydi (xizmat hududidan tashqari) */
  unavailable?: boolean;
}

/** Real narxi telefondan olinadigan brendlar: kartadagi kod -> backend provider nomi */
const LIVE_PROVIDER: Record<string, string> = { yandex: "yandex", wb: "wb", uklon: "uklon" };
/** Real narx kutilayotganda serverni qayta so'rash oralig'i */
const PENDING_POLL_MS = 1500;

/** Real narx shu muddatdan ortiq kelmasa — kutish to'xtatilib, borlari ko'rsatiladi */
const LIVE_WAIT_MAX_MS = 120_000;

/** Kamida bitta B (C, D...) manzil tanlanganmi */
function hasValidDestination(list: { lat: number; lng: number }[]): boolean {
  return list.some((d) => d.lat !== 0 && d.lng !== 0);
}

/** Narxi aniqlanmagan (null) brendlarni kartadan olib tashlaydi */
function withPrices(items: (Omit<QuickRateItem, "price"> & { price: number | null })[]): QuickRateItem[] {
  return items.filter((i): i is QuickRateItem => i.price !== null);
}

export function PassengerHome() {
  const { colors, isDark, setMode } = useTheme();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const user = useAuth((s) => s.user);
  const isPremium = useIsPremium();
  const { t } = useI18n();
  const mapRef = useRef<MapWebViewHandle>(null);
  const coverageZones = useCoverageZones();

  const TARIFS_LIST = useMemo(
    () => [
      { key: "econom" as Tier, label: t("passenger.tierStart") },
      { key: "comfort" as Tier, label: t("passenger.tierComfort") },
      { key: "comfort_plus" as Tier, label: t("passenger.tierComfortPlus") },
      { key: "business" as Tier, label: t("passenger.tierBusiness") },
    ],
    [t]
  );

  // Paywall (obuna taklifi) holati
  const [paywall, setPaywall] = useState(false);
  // Oxirgi hisoblangan yo'nalish (bepul kunlik limit faqat yangi yo'nalishni sanaydi)
  const searchedRouteKey = useRef<string | null>(null);
  const [paywallInfo, setPaywallInfo] = useState<{ title?: string; message?: string }>({});
  const openPaywall = (title?: string, message?: string) => {
    setPaywallInfo({ title, message });
    setPaywall(true);
  };

  // Manzillar (A doimo saqlanadi)
  const [start, setStart] = useState<AddressValue | null>({
    label: "Turgan joyingiz",
    lat: 41.311,
    lng: 69.279,
  });

  const [destinations, setDestinations] = useState<AddressValue[]>([
    { label: "", lat: 0, lng: 0 },
  ]);

  // Telegram yoki tashqi ilovalardan ulashilgan lokatsiya
  const pendingDestination = useGeoIntentStore((s) => s.pendingDestination);
  const clearPendingDestination = useGeoIntentStore((s) => s.clearPendingDestination);

  const [activePickerIndex, setActivePickerIndex] = useState<number | "start">(0);
  const [userLocation, setUserLocation] = useState<{ lat: number; lng: number } | null>(null);

  // Narxlar, Hisob-kitob holati, Tanlangan Yo'l (1-yo'l, 2-yo'l...) va Aktiv Tarif ("econom" = Start)
  const [data, setData] = useState<EstimateResponse | null>(null);
  const [tier, setTier] = useState<Tier>("econom");
  const [selectedRouteIndex, setSelectedRouteIndex] = useState<number>(0);
  const [loading, setLoading] = useState(false);
  const [calculated, setCalculated] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // 15 soniyalik avtomatik narx yangilanishi va orqaga hisoblash taymeri
  // Avtomatik yangilanishgacha qolgan soniya — ekranda ko'rsatilmaydi, shuning uchun
  // state emas ref: har soniyada butun ekranni qayta chizdirmaydi
  const secondsLeftRef = useRef(15);
  const setSecondsLeft = (v: number) => {
    secondsLeftRef.current = v;
  };
  const [refreshingRates, setRefreshingRates] = useState(false);

  // Boshlang'ich narxlar — DOIMO ARZONDAN QIMMATGA TARTIBLANGAN (ASCENDING).
  // ESKI: serverdan kelguncha (yoki kelmasa) o'ylab topilgan 10 000–15 000 so'm ko'rsatilardi.
  // Endi faqat serverdan kelgan real narx; kelguncha skeleton turadi.
  const [quickRates, setQuickRates] = useState<QuickRateItem[]>([]);
  const [ratesLoaded, setRatesLoaded] = useState(false);
  // Marshrut narxlari: Yandex/WB/Uklon real narxi kutilmoqda — karta to'liq loading
  const [waitingLive, setWaitingLive] = useState(false);
  const liveWaitStarted = useRef<number | null>(null);
  // Joriy yo'nalish uchun to'liq narxlar bir marta ko'rsatilganmi
  const routeRatesShown = useRef(false);

  // Narx so'rovlari tartibi: eng oxirgi so'rov javobigina ekranga yoziladi,
  // eskisi bekor qilinadi (kech kelgan eski javob yangisining ustiga yozilmasin)
  const estimateSeq = useRef(0);
  const estimateCtrl = useRef<AbortController | null>(null);
  const estimateInFlight = useRef(false);
  const beginEstimate = () => {
    estimateCtrl.current?.abort();
    const ctrl = new AbortController();
    estimateCtrl.current = ctrl;
    estimateInFlight.current = true;
    return { seq: ++estimateSeq.current, signal: ctrl.signal };
  };
  const isLatestEstimate = (seq: number) => seq === estimateSeq.current;
  // Manzil o'zgardi — narx AVTOMATIK hisoblanmaydi. Eski marshrut natijasi va
  // ketayotgan so'rov bekor qilinadi, "Narxlarni taqqoslash" tugmasi chiqadi.
  // Narx faqat shu tugma bosilganda so'raladi (telefonlar keraksiz band bo'lmaydi).
  const invalidateRoute = (newStart?: { lat: number; lng: number } | null) => {
    estimateCtrl.current?.abort();
    estimateSeq.current += 1;
    estimateInFlight.current = false;
    if (pendingPollTimer.current) clearTimeout(pendingPollTimer.current);
    pendingPollTimer.current = null;
    setLoading(false);
    setError(null);
    setCalculated(false);
    setWaitingLive(false);
    routeRatesShown.current = false;
    setData(null); // eski marshrut narxi tarif almashganda qaytib chiqmasin
    // Kartada eski marshrut narxi qolmasin — joriy A bo'yicha boshlang'ich tariflar
    const a = newStart ?? stateRef.current.start;
    if (a && a.lat !== 0 && a.lng !== 0) {
      fetchQuickLocalRates(a.lat, a.lng);
    }
  };
  const endEstimate = (seq: number) => {
    if (isLatestEstimate(seq)) estimateInFlight.current = false;
  };

  // Modallar
  const [menuOpen, setMenuOpen] = useState(false);
  const [pickerModalOpen, setPickerModalOpen] = useState(false);
  // Ikonka bosilganda to'g'ridan-to'g'ri xaritadan tanlash oynasi
  const [mapPickerOpen, setMapPickerOpen] = useState(false);
  const [mapPickerKey, setMapPickerKey] = useState(0);

  // Ilova ochilganda turgan joy aniqlanguncha loading ekrani ko'rsatiladi
  const [locating, setLocating] = useState(true);
  const [bottomCardHeight, setBottomCardHeight] = useState(0);

  // GPS orqali joylashuvni aniqlash
  const locateUser = async (initial = false) => {
    try {
      const perm = await Location.requestForegroundPermissionsAsync();
      if (perm.status === "granted") {
        let pos = await Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.High,
        }).catch(() => null);

        if (!pos) {
          pos = await Location.getLastKnownPositionAsync({});
        }

        if (pos) {
          // Admin yopgan viloyatda bo'lsa — ServiceAreaGate "tez kunlarda" ekranini ochadi
          checkServiceArea(pos.coords.latitude, pos.coords.longitude);
          // GPS qizil zonada bo'lsa — A nuqta eng yaqin ishlaydigan joyga qo'yiladi
          // (foydalanuvchi nuqtasi esa haqiqiy joyida ko'rinadi)
          const fix = snapToServiceArea(coverageZones, pos.coords.latitude, pos.coords.longitude);
          const lat = fix ? fix.lat : pos.coords.latitude;
          const lng = fix ? fix.lng : pos.coords.longitude;
          const geo = await reverseGeocode(lat, lng).catch(() => null);

          const currentPos = {
            label: geo?.label || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
            lat,
            lng,
          };
          setStart(currentPos);
          setUserLocation({ lat: pos.coords.latitude, lng: pos.coords.longitude });

          mapRef.current?.recenter(lat, lng, 16);
          await fetchQuickLocalRates(lat, lng);

          // B nuqta allaqachon bo'lsa ham narx avtomatik hisoblanmaydi —
          // foydalanuvchi "Narxlarni taqqoslash" ni bosadi
        }
      }
    } catch {
      /* ignore */
    } finally {
      if (initial) setLocating(false);
    }
  };

  useEffect(() => {
    locateUser(true);
  }, []);

  // Quick Local Rates yuklash ("Joyda" narxlari — ARZONDAN QIMMATGA TARTIBLANGAN)
  const fetchQuickLocalRates = async (lat: number, lng: number) => {
    const r = await apiPost<EstimateResponse>("/taxi/quick-local/", {
      lat,
      lng,
      sample_distance_km: 5,
    }).catch(() => null);

    // Tarmoq xatosi — oldingi real narxlar o'zgarmay qoladi
    if (!r) {
      setRatesLoaded(true);
      return;
    }

    // Faqat serverdan kelgan real narx. Narxi kelmagan brend kartaga chiqmaydi
    // (ESKI: 10 000–15 000 so'mlik o'ylab topilgan narx qo'yilardi)
    // "Boshlang'ich tariflar" — har brendning Start (econom) narxi. ESKI: kodida brend nomi
    // bor birinchi natija olinardi — tartib o'zgarsa Comfort/Business narxi chiqib qolardi
    const getPrice = (pattern: string): number | null => {
      const mine = (r.results || []).filter((x) => x.service.code.toLowerCase().includes(pattern));
      const item = mine.find((x) => x.service.tier === "econom") || null;
      return item?.price_uzs ? item.price_uzs : null;
    };

    const rawItems = withPrices([
      { code: "yandex", name: "Yandex", price: getPrice("yandex"), iconBg: "#FFCC00", ionIcon: "car" },
      { code: "uklon", name: "Uklon", price: getPrice("uklon"), iconBg: "#1A1F26", ionIcon: "navigate" },
      { code: "wb", name: "WB", price: getPrice("wb"), iconBg: "#E6007E", badgeText: "WB" },
      { code: "fasten", name: "Fasten", price: getPrice("fast"), iconBg: "#E53935", badgeText: "F" },
      { code: "mytaxi", name: "MyTaxi", price: getPrice("mytaxi"), iconBg: "#10B981", badgeText: "MT" },
    ]);

    rawItems.sort((a, b) => a.price - b.price);
    setQuickRates(rawItems);
    setRatesLoaded(true);
  };

  // Xarita markazi o'zgarganda A nuqta manzilini yangilash (Yandex kabi — darhol, tasdiqsiz)
  const quickRatesTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onMapCenterChange = async (lat: number, lng: number) => {
    // Pin qizil zonaga tushsa — xaritani foydalanuvchi GPS'i turgan joyga qaytaramiz
    // (GPS yo'q bo'lsa — eng yaqin ishlaydigan joyga); qaytgandan keyin bu funksiya
    // yangi (to'g'ri) markaz bilan qayta chaqiriladi
    if (!isInServiceArea(coverageZones, lat, lng)) {
      const fix = homePoint() ?? snapToServiceArea(coverageZones, lat, lng);
      if (fix) mapRef.current?.recenter(fix.lat, fix.lng);
      return; // qizil zonadagi nuqta A bo'lmaydi
    }
    // "Boshlang'ich tariflar" ham yangi joy bo'yicha yangilanadi
    if (quickRatesTimer.current) clearTimeout(quickRatesTimer.current);
    quickRatesTimer.current = setTimeout(() => fetchQuickLocalRates(lat, lng), 500);
    try {
      const geo = await reverseGeocode(lat, lng).catch(() => null);
      if (geo) {
        setStart({
          label: geo.label || `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
          lat,
          lng,
        });
      }
    } catch {
      /* ignore */
    }
  };

  // Manzil qo'shish (+ tugmasi) — bepul foydalanuvchi faqat A va B nuqta qo'ya oladi
  const addDestinationStop = () => {
    if (!isPremium) {
      openPaywall(
        "Qo'shimcha manzil qulflangan",
        "Bepul rejimda faqat A va B nuqta mavjud. Bir nechta manzil (C, D...) qo'shish obuna bilan ishlaydi."
      );
      return;
    }
    setDestinations((prev) => [...prev, { label: "", lat: 0, lng: 0 }]);
  };

  // Manzilni o'chirish / Tozalash (X tugmasi)
  const removeDestinationStop = (index: number) => {
    if (destinations.length === 1) {
      setDestinations([{ label: "", lat: 0, lng: 0 }]);
      setCalculated(false);
      setWaitingLive(false);
      routeRatesShown.current = false;
      if (start) fetchQuickLocalRates(start.lat, start.lng);
      return;
    }
    const updated = destinations.filter((_, i) => i !== index);
    setDestinations(updated);
    if (calculated) invalidateRoute();
  };

  // "Narxni bilish" tugmasi bosilganda marshrut bo'yicha narxni hisoblash (A -> B -> C -> D...)
  const calculateRoutePrices = async (
    targetTier: Tier = tier,
    currentDest = destinations,
    currentStart = start
  ) => {
    const validDest = currentDest.filter((d) => d.lat !== 0 && d.lng !== 0);
    if (!currentStart || validDest.length === 0) {
      setActivePickerIndex(0);
      setPickerModalOpen(true);
      return;
    }

    const finalEnd = validDest[validDest.length - 1];
    const stops = validDest.slice(0, validDest.length - 1).map((d) => ({
      lat: d.lat,
      lng: d.lng,
      address: d.label,
    }));

    // Bepul foydalanuvchi: kuniga FREE_DAILY_SEARCHES ta YANGI yo'nalish.
    // Shu yo'nalishni qayta hisoblash (tarif almashtirish, yangilash) hisoblanmaydi.
    const routeKey = [currentStart, ...validDest]
      .map((p) => `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`)
      .join("|");
    const isNewSearch = routeKey !== searchedRouteKey.current;
    if (isNewSearch && !(await canSearchToday())) {
      openPaywall(t("passenger.searchLimit"), t("paywall.message"));
      return;
    }

    // Yangi hisoblash oldingi (hisoblash yoki 15 s yangilanish) so'rovni bekor qiladi
    const { seq, signal } = beginEstimate();
    // Yangi yo'nalish — barcha real narxlar kelguncha karta yana loading bo'ladi
    routeRatesShown.current = false;
    liveWaitStarted.current = null;
    setLoading(true);
    setError(null);
    try {
      const res = await apiPost<EstimateResponse>(
        "/taxi/estimate/",
        {
          start_lat: currentStart.lat,
          start_lng: currentStart.lng,
          end_lat: finalEnd.lat,
          end_lng: finalEnd.lng,
          start_address: currentStart.label,
          end_address: finalEnd.label,
          stops: stops.length > 0 ? stops : undefined,
          // Real narxlar kutilmaydi — server darhol javob beradi, kelmaganlari pending_live da
          progressive: true,
        },
        // Eski (progressive bilmaydigan) server Yandex/WB o'lchovini ~55 s gacha kutadi
        { timeoutMs: ESTIMATE_TIMEOUT_MS, signal }
      );
      if (!isLatestEstimate(seq)) return; // shu orada yangi so'rov boshlangan
      setData(res);
      setCalculated(true);
      setSelectedRouteIndex(0);
      setSecondsLeft(15);
      updateCardRatesFromData(res, targetTier, 0);
      schedulePendingPoll(res);
      if (isNewSearch) {
        searchedRouteKey.current = routeKey;
        markSearchUsed();
      }
    } catch (err: any) {
      if (isAbortError(err) || !isLatestEstimate(seq)) return;
      setError(err?.data?.detail || t("passenger.priceError"));
    } finally {
      endEstimate(seq);
      if (isLatestEstimate(seq)) setLoading(false);
    }
  };

  // Viloyatlararo yo'nalish yo'q (WB kabi): A va B bitta shaharda bo'lishi shart
  const cityName = (p: { lat: number; lng: number }) =>
    cityAt(coverageZones, p.lat, p.lng) || "xizmat hududi";
  const warnOtherCity = (a: { lat: number; lng: number }) =>
    showAlert({
      variant: "warning",
      title: "Boshqa viloyat",
      message: `Manzil faqat ${cityName(a)} ichida bo'lishi mumkin. Viloyatlararo yo'nalish mavjud emas.`,
      buttons: [{ text: "Tushunarli" }],
    });
  const isValidPoint = (d: AddressValue) => d.lat !== 0 && d.lng !== 0;
  // Qizil zonaga tushgan A qaytariladigan joy: GPS (o'zi qizil zonada bo'lsa — eng yaqin oq joy)
  const homePoint = (): { lat: number; lng: number } | null => {
    if (!userLocation) return null;
    if (isInServiceArea(coverageZones, userLocation.lat, userLocation.lng)) return userLocation;
    return snapToServiceArea(coverageZones, userLocation.lat, userLocation.lng);
  };
  // Shahar ichidagi qizil zonaga (masalan Chorsu bozori) tushgan manzil rad etilmaydi —
  // zona yonidagi eng yaqin ruxsat etilgan joyga suriladi, nomi saqlanadi
  const nudgeOutOfRedZone = (v: AddressValue): AddressValue => {
    if (!isValidPoint(v) || cityAt(coverageZones, v.lat, v.lng)) return v;
    const city = cityAround(coverageZones, v.lat, v.lng);
    if (!city) return v; // shahar tashqarisi — o'zgarmaydi (keyin tekshiruv hal qiladi)
    const fix = snapToServiceArea(coverageZones, v.lat, v.lng, city);
    return fix ? { ...v, lat: fix.lat, lng: fix.lng } : v;
  };
  // B/C tanlash xaritalari uchun: A turgan shahar (pin shu shahardan chiqmaydi)
  const destinationCityLimit =
    activePickerIndex !== "start" && start && isValidPoint(start)
      ? cityAt(coverageZones, start.lat, start.lng)
      : undefined;

  // Modal ichida manzil tasdiqlanganda darhol narxlarni qayta hisoblash
  const handleConfirmAddress = (picked: AddressValue | null) => {
    if (!picked) {
      setPickerModalOpen(false);
      return;
    }
    const selectedVal = nudgeOutOfRedZone(picked);

    // Qidiruvdan qizil zonadagi A tanlansa — qabul qilinmaydi, xarita GPS joyiga qaytadi
    if (activePickerIndex === "start" && !isInServiceArea(coverageZones, selectedVal.lat, selectedVal.lng)) {
      const home = homePoint();
      if (home) mapRef.current?.recenter(home.lat, home.lng);
      setPickerModalOpen(false);
      return;
    }

    // Manzil tanlanadi, lekin narx faqat "Narxlarni taqqoslash" bosilganda so'raladi
    if (activePickerIndex === "start") {
      setStart(selectedVal);
      // A boshqa viloyatga o'tdi — eski B'lar endi yaroqsiz (useEffect tozalaydi), hisoblamaymiz
      if (destinations.some((d) => isValidPoint(d) && !sameCity(coverageZones, selectedVal, d))) {
        setPickerModalOpen(false);
        return;
      }
      invalidateRoute(selectedVal);
    } else {
      if (start && isValidPoint(start) && !sameCity(coverageZones, start, selectedVal)) {
        warnOtherCity(start);
        return;
      }
      const updated = [...destinations];
      updated[Number(activePickerIndex)] = selectedVal;
      setDestinations(updated);
      invalidateRoute();
    }
    setPickerModalOpen(false);
  };

  // Xaritadan tanlashda manzil real vaqtda qo'llanadi (Yandex kabi, tasdiqsiz).
  // Narx har surishda emas — oyna yopilganda bir marta qayta hisoblanadi.
  const pickerChanged = useRef(false);
  const applyPickedAddress = (v: AddressValue) => {
    const cur = activePickerIndex === "start" ? start : destinations[Number(activePickerIndex)];
    if (cur && Math.abs(cur.lat - v.lat) < 1e-5 && Math.abs(cur.lng - v.lng) < 1e-5) return;
    // B boshqa viloyatda (A qizil zonada bo'lib, pin qaytarilmagan holat) — qabul qilinmaydi
    if (activePickerIndex !== "start" && start && isValidPoint(start) && !sameCity(coverageZones, start, v)) return;
    pickerChanged.current = true;
    if (activePickerIndex === "start") {
      setStart(v);
    } else {
      setDestinations((prev) => {
        const next = [...prev];
        next[Number(activePickerIndex)] = v;
        return next;
      });
    }
  };

  // Marshrut xaritasidagi A / B pufakchalari — Yandex kabi xaritada nuqtani o'zgartirish.
  // "start" — A, raqam — o'sha manzil indeksi.
  const [editTarget, setEditTarget] = useState<"start" | number | null>(null);
  const firstDestIndex = destinations.findIndex((d) => isValidPoint(d));
  const openPointEditor = (target: "start" | number) => {
    if (target === "start") {
      if (start && isValidPoint(start) && firstDestIndex >= 0) setEditTarget("start");
    } else if (isValidPoint(destinations[target])) {
      setEditTarget(target);
    }
  };
  // Tahrirlanayotgan nuqtaning qo'zg'almas qo'shnisi (yo'l vaqti shundan hisoblanadi):
  // A uchun — birinchi manzil, manzil uchun — undan oldingi nuqta (A yoki oldingi manzil)
  const editAnchor = (target: "start" | number): AddressValue | null => {
    if (target === "start") return firstDestIndex >= 0 ? destinations[firstDestIndex] : null;
    for (let i = target - 1; i >= 0; i--) if (isValidPoint(destinations[i])) return destinations[i];
    return start;
  };

  // A yoki B ikonkasi bosilganda "Lokatsiyadan tanlash" xaritasini darhol ochish
  const openMapPickerFor = (index: number | "start") => {
    pickerChanged.current = false;
    setActivePickerIndex(index);
    setMapPickerKey((k) => k + 1);
    setMapPickerOpen(true);
  };

  // TARIF (Start/Comfort/Comfort+/Biznes) VA MASOFA (A->B->C...) BO'YICHA DYNAMIC NARXLARNI HISOB-KITOB QILISH
  const updateCardRatesFromData = (
    res: EstimateResponse,
    targetTier: Tier,
    routeIndex = selectedRouteIndex
  ) => {
    if (!res) return;

    // Tanlangan yo'l narxlari (muqobil yo'llarda narx farq qilishi mumkin)
    const routePrices = res.routes?.[routeIndex]?.prices;

    const matches = (code: string, name: string, brand: string | undefined, brandCode: string) =>
      code.toLowerCase().includes(brandCode) ||
      name.toLowerCase().includes(brandCode) ||
      (brand || "").toLowerCase().includes(brandCode);

    // Faqat serverdan kelgan, shu tarifga mos REAL narx. Topilmasa — brend kartaga chiqmaydi.
    // ESKI: boshqa tarif narxi × "ko'paytiruvchi" (1.38, 1.80...) yoki masofa formulasi
    // bilan narx o'ylab topilardi — foydalanuvchi soxta narxni haqiqiy deb ko'rardi.
    const getServicePrice = (brandCode: string): number | null => {
      const fromRoute = routePrices?.find(
        (p) => p.tier === targetTier && matches(p.service_code, p.name, p.brand, brandCode)
      );
      if (fromRoute && fromRoute.price_uzs > 0) return fromRoute.price_uzs;
      const exact = (res.results || []).find(
        (x) =>
          x.service.tier === targetTier &&
          matches(x.service.code, x.service.name, x.service.brand, brandCode)
      );
      return exact && exact.price_uzs > 0 ? exact.price_uzs : null;
    };

    const all: (Omit<QuickRateItem, "price"> & { price: number | null })[] = [
      { code: "yandex", name: "Yandex", price: getServicePrice("yandex"), iconBg: "#FFCC00", ionIcon: "car" },
      { code: "fasten", name: "Fasten", price: getServicePrice("fasten"), iconBg: "#E53935", badgeText: "F" },
      { code: "uklon", name: "Uklon", price: getServicePrice("uklon"), iconBg: "#1A1F26", ionIcon: "navigate" },
      { code: "wb", name: "WB", price: getServicePrice("wb"), iconBg: "#E6007E", badgeText: "WB" },
      { code: "mytaxi", name: "MyTaxi", price: getServicePrice("mytaxi"), iconBg: "#10B981", badgeText: "MT" },
    ];
    const rawItems = withPrices(all);

    // HAR DOIM ENG ARZONIDAN ENG QIMMATIGACHA TARTIBLASH (ASCENDING ORDER)
    rawItems.sort((a, b) => a.price - b.price);

    // Yandex / WB / Uklon real narxi hali kelmagan bo'lsa — hech bir agregator ko'rsatilmaydi,
    // butun karta loading bo'lib turadi; hammasi kelgach BIRDANIGA chiqadi.
    // ESKI: tayyorlari (Fasten, MyTaxi) darhol chiqib, qolganlari qatorda loading turardi.
    const pendingLive = (res.pending_live || []).filter((p) => Object.values(LIVE_PROVIDER).includes(p));
    if (pendingLive.length > 0) {
      // Shu yo'nalish narxlari allaqachon ko'rsatilgan (15 s yangilanishda server qayta
      // o'lchayapti) — karta loading'ga qaytmaydi, eski narxlar turadi
      if (routeRatesShown.current) return;
      if (liveWaitStarted.current === null) liveWaitStarted.current = Date.now();
      if (Date.now() - liveWaitStarted.current < LIVE_WAIT_MAX_MS) {
        setWaitingLive(true);
        return;
      }
    }
    // Shu yo'nalishda ishlamaydigan brend (masalan WB qizil zonada) ham ro'yxatda qoladi —
    // narx o'rnida "Bu yerda ishlamaydi", ro'yxat oxirida
    const unavailableBrands = (res.unavailable_services || []).map((u) => u.brand.toLowerCase());
    const BRAND_KEY: Record<string, string> = { fasten: "fast" };
    const unavailableItems: QuickRateItem[] = all
      .filter(
        (i) =>
          i.price === null &&
          unavailableBrands.some((b) => b.includes(BRAND_KEY[i.code] || i.code))
      )
      .map((i) => ({ ...i, price: 0, unavailable: true }));

    liveWaitStarted.current = null;
    routeRatesShown.current = true;
    setWaitingLive(false);
    setQuickRates([...rawItems, ...unavailableItems]);
  };

  // Real narx kutilayotgan bo'lsa — serverni qisqa oraliqda qayta so'raymiz
  const pendingPollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const schedulePendingPoll = (res: EstimateResponse | null) => {
    if (pendingPollTimer.current) clearTimeout(pendingPollTimer.current);
    pendingPollTimer.current = null;
    if (res?.pending_live && res.pending_live.length > 0) {
      pendingPollTimer.current = setTimeout(() => {
        pendingPollTimer.current = null;
        refreshLivePrices();
      }, PENDING_POLL_MS);
    }
  };
  useEffect(
    () => () => {
      if (pendingPollTimer.current) clearTimeout(pendingPollTimer.current);
    },
    []
  );

  // 15 soniyalik avtomatik yangilanish taymeri uchun eng so'nggi state qiymatlari
  const stateRef = useRef({
    calculated,
    tier,
    destinations,
    start,
    selectedRouteIndex,
  });

  useEffect(() => {
    stateRef.current = {
      calculated,
      tier,
      destinations,
      start,
      selectedRouteIndex,
    };
  }, [calculated, tier, destinations, start, selectedRouteIndex]);

  // Har 15 soniyada faqat REAL server narxlarini yangilash (hech qanday soxta/random narx yo'q)
  const refreshLivePrices = async () => {
    const {
      calculated: isCalc,
      destinations: curDests,
      start: curStart,
    } = stateRef.current;

    // Oldingi narx so'rovi hali tugamagan bo'lsa — yangisini yubormaymiz
    // (ESKI: server 55 s kutganda har 15 s da yangi so'rov qo'shilib, to'planib qolardi)
    if (estimateInFlight.current) return;

    setRefreshingRates(true);
    let seq = -1;

    try {
      // 1. Agar marshrut hisoblangan bo'lsa (A -> B): serverdan yangi real hisob-kitobni olish
      if (isCalc && curStart && curStart.lat !== 0) {
        const validDest = curDests.filter((d) => d.lat !== 0 && d.lng !== 0);
        if (validDest.length > 0) {
          const finalEnd = validDest[validDest.length - 1];
          const stops = validDest.slice(0, validDest.length - 1).map((d) => ({
            lat: d.lat,
            lng: d.lng,
            address: d.label,
          }));

          const est = beginEstimate();
          seq = est.seq;
          const res = await apiPost<EstimateResponse>(
            "/taxi/estimate/",
            {
              start_lat: curStart.lat,
              start_lng: curStart.lng,
              end_lat: finalEnd.lat,
              end_lng: finalEnd.lng,
              start_address: curStart.label,
              end_address: finalEnd.label,
              stops: stops.length > 0 ? stops : undefined,
              progressive: true,
            },
            { timeoutMs: ESTIMATE_TIMEOUT_MS, signal: est.signal }
          );
          // Shu orada foydalanuvchi yangi yo'nalish hisoblatgan bo'lsa — eski javob tashlanadi
          if (!isLatestEstimate(seq)) return;
          setData(res);
          // Tarif/yo'l javob kutilayotganda almashtirilgan bo'lishi mumkin — eng so'nggisini olamiz
          updateCardRatesFromData(res, stateRef.current.tier, stateRef.current.selectedRouteIndex);
          schedulePendingPoll(res);
          return;
        }
      }

      // 2. Agar marshrut hisoblanmagan bo'lsa ("Boshlang'ich tariflar"): joylashuv bo'yicha real bazaviy narxlarni olish
      if (curStart && curStart.lat !== 0 && curStart.lng !== 0) {
        await fetchQuickLocalRates(curStart.lat, curStart.lng);
      }
    } catch {
      // Server xatosi bo'lsa mavjud real narxlar o'zgarmasdan saqlanadi
    } finally {
      if (seq >= 0) endEstimate(seq);
      setRefreshingRates(false);
    }
  };

  // Har 1 soniyada orqaga hisoblab borish va har 15 soniyada yangilanish
  useEffect(() => {
    const timer = setInterval(() => {
      secondsLeftRef.current -= 1;
      if (secondsLeftRef.current <= 0) {
        secondsLeftRef.current = 15;
        refreshLivePrices();
      }
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  // A boshqa viloyatga o'tsa (xarita surildi, GPS, A qayta tanlandi) — eski shahardagi
  // B/C manzillar yaroqsiz: tozalanadi va marshrut hisobi to'xtatiladi
  useEffect(() => {
    if (!start || !isValidPoint(start) || !coverageZones.length) return;
    if (!destinations.some((d) => isValidPoint(d) && !sameCity(coverageZones, start, d))) return;
    setDestinations([{ label: "", lat: 0, lng: 0 }]);
    setCalculated(false);
    setWaitingLive(false);
    routeRatesShown.current = false;
    fetchQuickLocalRates(start.lat, start.lng);
    showAlert({
      variant: "info",
      title: "Manzil o'chirildi",
      message: `Qayerdan (A) ${cityName(start)} ga o'zgardi. Viloyatlararo yo'nalish mavjud emas — borish manzilini shu shahar ichidan tanlang.`,
      buttons: [{ text: "Tushunarli" }],
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [start, coverageZones]);

  // Telegram yoki boshqa ilovalardan (geo: yoki link) ulashilgan lokatsiya kelganda B nuqta sifatida o'rnatish.
  // Ilova lokatsiya bilan noldan ochilganda xizmat hududlari hali yuklanmagan bo'ladi:
  // ESKI: B darhol qo'yilardi, qizil zonadagi nuqta (masalan Chorsu) surilmasdi va
  // hududlar kelgach "boshqa viloyat" deb o'chirilardi. Endi hududlar kutiladi (≤4 s).
  const [geoZonesWaitOver, setGeoZonesWaitOver] = useState(false);
  useEffect(() => {
    if (!pendingDestination || coverageZones.length || geoZonesWaitOver) return;
    const t = setTimeout(() => setGeoZonesWaitOver(true), 4000);
    return () => clearTimeout(t);
  }, [pendingDestination, coverageZones.length, geoZonesWaitOver]);
  useEffect(() => {
    if (!pendingDestination) return;
    if (!coverageZones.length && !geoZonesWaitOver) return;
    const { label } = pendingDestination;
    // Shahar ichidagi qizil zonaga tushsa — yonidagi ruxsat etilgan joyga suriladi
    const { lat, lng } = nudgeOutOfRedZone({ label: label || "", ...pendingDestination });
    clearPendingDestination();

    // Ulashilgan lokatsiya boshqa viloyatda — qabul qilinmaydi (viloyatlararo yo'nalish yo'q)
    if (start && isValidPoint(start) && !sameCity(coverageZones, start, { lat, lng })) {
      warnOtherCity(start);
      return;
    }

    const fallbackLabel = label || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
    const newDest: AddressValue = { label: fallbackLabel, lat, lng };
    const nextDests = [newDest];
    setDestinations(nextDests);

    // Xaritani yangi B nuqtaga markazlashtiramiz
    mapRef.current?.recenter(lat, lng, 15);

    // Geocoding orqali haqiqiy ko'cha/bino nomini aniqlash
    reverseGeocode(lat, lng)
      .then((geo) => {
        if (geo?.label) {
          setDestinations([{ label: geo.label, lat, lng }]);
        }
      })
      .catch(() => { });

    // Narx avtomatik so'ralmaydi — "Narxlarni taqqoslash" tugmasi kutiladi
    invalidateRoute();
  }, [pendingDestination, start, tier, coverageZones.length, geoZonesWaitOver]);

  // Tarif o'zgarganda narxlarni yangilash (Start, Comfort, Comfort+, Biznes)
  const handleSelectTarif = (selectedTier: Tier) => {
    // Obunasiz foydalanuvchi faqat "Start" tarifidan foydalanadi
    if (!isPremium && selectedTier !== "econom") {
      openPaywall(
        "Tarif qulflangan",
        "Bepul rejimda faqat Start tarifi ochiq. Comfort, Comfort+ va Biznes obuna bilan ishlaydi."
      );
      return;
    }
    setTier(selectedTier);
    setSecondsLeft(15);
    if (data) {
      updateCardRatesFromData(data, selectedTier, selectedRouteIndex);
    }
  };

  // Yo'l almashtirilganda (1-yo'l, 2-yo'l...) narxlarni yangilash
  const handleSelectRoute = (idx: number) => {
    setSelectedRouteIndex(idx);
    if (data) {
      updateCardRatesFromData(data, tier, idx);
    }
  };

  // Kun / Tun rejimini almashtirish
  const toggleThemeMode = () => {
    setMode(isDark ? "light" : "dark");
  };

  // Taksi logotipiga bosilganda — o'sha brendning ILOVASINI to'g'ri ochish (A->B)
  const openBrandApp = (item: QuickRateItem) => {
    if (!start?.lat) return;
    const brandCode = BRAND_CODE[item.code] || item.code;
    // Aniq brend narxini backend natijalaridan topib, haqiqiy deeplink shablonini olamiz
    const match = data?.results?.find(
      (x) => x.service.tier === tier && x.service.code.toLowerCase().startsWith(brandCode)
    );
    const service: ServiceInfo = {
      id: match?.service.id ?? 0,
      code: match?.service.code || `${brandCode}__${tier}`,
      name: match?.service.name || item.name,
      brand: match?.service.brand || item.name,
      tier,
      color: match?.service.color || item.iconBg,
      logo: null,
      deeplink_template: match?.service.deeplink_template || "",
    };

    // label — Uklon havolasida A/B manzil nomi sifatida ko'rinadi
    const s = { lat: start.lat, lng: start.lng, label: start.label };
    const validDest = destinations.filter((d) => d.lat !== 0 && d.lng !== 0);
    const last = validDest[validDest.length - 1];
    const e = last ? { lat: last.lat, lng: last.lng, label: last.label } : null;
    // Oraliq manzillar (A → B → C dagi B): WB'ga deeplink orqali uzatiladi,
    // Yandex/Uklon uchun foydalanuvchiga ilovada qo'shish eslatiladi
    const stops = validDest.slice(0, -1).map((d) => ({ lat: d.lat, lng: d.lng, label: d.label }));
    openTaxiApp(service, s, e, stops);
  };

  // Kartada ko'rsatiladigan barcha nuqtalar (A, B, C...)
  // Narx so'ralmasdan oldin ham marshrut ko'rinadi: A va kamida bitta manzil tanlansa,
  // har bir oraliq (A→B, B→C...) yo'li /taxi/route-preview/ dan olinadi (telefon
  // probe'si chaqirilmaydi). ESKI: chiziq faqat "Narxlarni taqqoslash" dan keyin chiqardi.
  const [previewCoords, setPreviewCoords] = useState<[number, number][] | null>(null);
  const previewSeq = useRef(0);
  const previewKey = [start, ...destinations]
    .filter((p): p is AddressValue => !!p && isValidPoint(p))
    .map((p) => `${p.lat.toFixed(6)},${p.lng.toFixed(6)}`)
    .join("|");
  useEffect(() => {
    const seq = ++previewSeq.current;
    const pts = previewKey ? previewKey.split("|").map((x) => x.split(",").map(Number)) : [];
    if (calculated || !start || !isValidPoint(start) || pts.length < 2) {
      setPreviewCoords(null);
      return;
    }
    const straight = pts.map(([lat, lng]) => [lat, lng] as [number, number]);
    const t = setTimeout(async () => {
      try {
        const legs = await Promise.all(
          pts.slice(1).map(([lat, lng], i) =>
            apiPost<{ geometry?: { coordinates?: [number, number][] } }>(
              "/taxi/route-preview/",
              { start_lat: pts[i][0], start_lng: pts[i][1], end_lat: lat, end_lng: lng, tier },
              { auth: false, timeoutMs: 15_000 }
            )
          )
        );
        if (seq !== previewSeq.current) return;
        const coords = legs.flatMap((l) =>
          (l.geometry?.coordinates || []).map(([x, y]) => [y, x] as [number, number])
        );
        setPreviewCoords(coords.length > 1 ? coords : straight);
      } catch {
        // Yo'l topilmadi / tarmoq xatosi — nuqtalar to'g'ri chiziq bilan ulanadi
        if (seq === previewSeq.current) setPreviewCoords(straight);
      }
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calculated, previewKey]);
  // Xarita marshrut ko'rinishida (A marker, chiziq, "O'zgartirish" pufakchalari)
  const routeShown = calculated || !!previewCoords;

  const mapMarkers: MapMarker[] = useMemo(() => {
    const list: MapMarker[] = [];
    // Marshrut ko'rinmaguncha A — xarita markazidagi qo'zg'almas pin (Yandex kabi):
    // xarita surilsa A real vaqtda yangilanadi. Marker qilib chizilmaydi.
    if (routeShown && start && start.lat) {
      list.push({ lat: start.lat, lng: start.lng, label: "A", type: "start" });
    }
    destinations.forEach((d, i) => {
      if (d && d.lat !== 0) {
        list.push({
          lat: d.lat,
          lng: d.lng,
          label: String.fromCharCode(66 + i),
          type: i === destinations.length - 1 ? "end" : "stop",
        });
      }
    });
    return list;
  }, [routeShown, start, destinations]);

  // Backend OSRM dan qaytgan haqiqiy ko'cha geometriyasi yo'llari (1-yo'l, 2-yo'l...)
  const mapRoutes: MapRoute[] = useMemo(() => {
    if (!calculated || !data) {
      return previewCoords ? [{ id: 1, coords: previewCoords, color: "#FFCC00", selected: true }] : [];
    }
    // Bepul foydalanuvchi xaritada faqat 1 ta yo'lni ko'radi
    const rts = isPremium ? data.routes || [] : (data.routes || []).slice(0, 1);
    if (rts.length > 0) {
      return rts.map((r, i) => ({
        id: r.id ?? i + 1,
        coords: (r.geometry?.coordinates || []).map(([lng, lat]) => [lat, lng] as [number, number]),
        color: i === selectedRouteIndex ? "#FFCC00" : (isDark ? "#7C8491" : "#A0AEC0"),
        selected: i === selectedRouteIndex,
      }));
    }
    if (data.route?.geometry?.coordinates) {
      return [{
        id: 1,
        coords: data.route.geometry.coordinates.map(([lng, lat]) => [lat, lng] as [number, number]),
        color: "#FFCC00",
        selected: true,
      }];
    }
    return [];
  }, [data, calculated, previewCoords, selectedRouteIndex, isDark, isPremium]);

  const totalInputRows = 1 + destinations.length;
  const isScrollable = totalInputRows > 3;
  const activeTarifLabel = TARIFS_LIST.find((t) => t.key === tier)?.label || t("passenger.tierStart");

  // Yo'llar ro'yxati (1-yo'l, 2-yo'l...) — bepul foydalanuvchi faqat 1 ta yo'lni ko'radi
  const availableRoutesList = isPremium ? data?.routes || [] : (data?.routes || []).slice(0, 1);

  // LOKATSIYA GPS TUGMASINING BALANDLIGINI DINAMIK HISOB-KITOB QILISH
  const visibleInputRowsCount = Math.min(totalInputRows, 3);
  // Manzil tanlanmaguncha tariflar qatori yashirin (faqat "Taqqoslash" tugmasi) — 56px kamroq
  const bottomCardDynamicHeight = 110 + (visibleInputRowsCount * 54) + (calculated ? 95 : -56);
  const gpsBottomOffset = bottomCardHeight > 0
    ? bottomCardHeight + 12
    : (insets.bottom || 0) + bottomCardDynamicHeight + 16;

  // DYNAMIC KUN / TUN (LIGHT / DARK) THEME COLORS
  const cardBg = isDark ? "rgba(18, 22, 28, 0.96)" : "rgba(255, 255, 255, 0.96)";
  const cardBorder = isDark ? "rgba(255,255,255,0.14)" : "rgba(15, 18, 22, 0.12)";
  const textPrimary = isDark ? "#F3F5F7" : "#0F1216";
  const textMuted = isDark ? "#94A2B0" : "#5C6772";
  const inputBg = isDark ? "#14181E" : "#F2F4F7";

  return (
    <View style={[styles.container, { backgroundColor: colors.bg }]}>
      {/* 1. TO'LIQ EKRANLI KUN / TUN XARITA FONI */}
      <MapWebView
        ref={mapRef}
        mode={routeShown ? "route" : "picker"}
        isDark={isDark}
        center={start ? { lat: start.lat, lng: start.lng } : undefined}
        userLoc={userLocation}
        onCenterChange={onMapCenterChange}
        markers={mapMarkers}
        routes={mapRoutes}
        restricted={coverageZones}
        onEditPoint={routeShown ? openPointEditor : undefined}
        style={StyleSheet.absoluteFillObject}
      />

      {/* 2. TEPAGI HEADER VA O'NG BURCHAKDAGI TAXI NARXLARI KARTASI */}
      <View style={[styles.topHeader, { paddingTop: insets.top + 8, pointerEvents: "box-none" } as any]}>
        {/* Chap burchakda Hamburger Menu Tugmasi (Header ichida faqat Menu ikonkasi) */}
        {/* Chap ustun: hamburger + uning tagida xabarlar tugmasi */}
        <View>
          <Pressable
            onPress={() => setMenuOpen(true)}
            style={[styles.hamburgerBtn, { backgroundColor: cardBg, borderColor: cardBorder }]}
            hitSlop={12}
          >
            <Ionicons name="menu-sharp" size={26} color={textPrimary} />
          </Pressable>
          <MapNotifButton backgroundColor={cardBg} borderColor={cardBorder} iconColor={textPrimary} />
        </View>

        {/* O'ng burchakdagi Taksi Narxlari Kartasi */}
        <View style={styles.topRightCardWrap}>
          {/* Card Tepasidagi Nishon (Boshlang'ich tariflar / Tanlangan tarif). Narxlar har 15 s
              da o'zi yangilanadi — soniya hisoblagichi ko'rsatilmaydi; bosilsa darhol yangilanadi */}
          <Pressable
            onPress={() => {
              setSecondsLeft(15);
              refreshLivePrices();
            }}
            style={[styles.joydaBadgeHeader, { backgroundColor: isDark ? "#0A0D11" : "#FFFFFF" }]}
            hitSlop={8}
          >
            <View style={styles.badgeLine} />
            <Text style={styles.joydaBadgeText}>
              {calculated ? activeTarifLabel : t("passenger.initialRates")}
            </Text>
            <View style={styles.badgeLine} />
          </Pressable>

          {/* 5 Ta Taksi Xizmati Narxi (KUN/TUN THEME NATIVE ADAPTIVE) */}
          <View style={[styles.topRightCardBody, { backgroundColor: cardBg }]}>
            {/* Narx olishdagi xato (ESKI: setError bo'lardi, lekin hech qayerda ko'rinmasdi) */}
            {error && !loading ? (
              <Pressable onPress={() => calculateRoutePrices(tier)} style={styles.rateErrorRow} hitSlop={6}>
                <Ionicons name="alert-circle" size={14} color="#EF4444" />
                <Text style={styles.rateErrorTxt} numberOfLines={2}>{error}</Text>
                <Ionicons name="refresh" size={13} color="#FFCC00" />
              </Pressable>
            ) : null}
            {loading || !ratesLoaded || (calculated && waitingLive) ? (
              <RateRowsSkeleton rows={5} logoSize={26} />
            ) : quickRates.length === 0 ? (
              <Text style={[styles.rateEmptyTxt, { color: textPrimary }]}>{t("passenger.noPrices")}</Text>
            ) : (
              quickRates.map((item, idx) => {
                const locked =
                  !item.pending && !item.unavailable && !isPremium && !isFreeVisibleIndex(idx);
                return (
                  <FadeIn key={item.code} delay={idx * 60} from="right" distance={14}>
                  <Pressable
                    style={({ pressed }) => [styles.rateRow, pressed && { opacity: 0.55 }]}
                    disabled={item.unavailable}
                    onPress={() =>
                      locked
                        ? openPaywall(
                          t("paywall.title"),
                          t("paywall.message")
                        )
                        : openBrandApp(item)
                    }
                    hitSlop={6}
                  >
                    <View style={[styles.rateLeftGroup, locked && { opacity: 0.5 }]}>
                      <ServiceLogo
                        code={BRAND_CODE[item.code] || item.code}
                        uri={data?.results?.find((x) =>
                          x.service.code.toLowerCase().startsWith(BRAND_CODE[item.code] || item.code)
                        )?.service.logo}
                        size={26}
                      />
                      <Text style={[styles.serviceNameTxt, { color: textPrimary }]}>{item.name}</Text>
                    </View>
                    {item.unavailable ? (
                      <View style={styles.rateRightGroup}>
                        <Text style={[styles.unavailableTxt, { color: textMuted }]} numberOfLines={1}>
                          {t("passenger.notAvailableHere")}
                        </Text>
                      </View>
                    ) : item.pending ? (
                      // Real narx telefondan kelguncha — loading
                      <View style={styles.rateRightGroup}>
                        <ActivityIndicator size="small" color="#FFCC00" />
                      </View>
                    ) : locked ? (
                      <View style={styles.lockedPriceWrap}>
                        {/* Haqiqiy narx umuman chizilmaydi (avval xira holda ko'rinib turardi) */}
                        <Text style={[styles.ratePrice, { opacity: 0.15 }]} numberOfLines={1}>
                          ••• •••
                        </Text>
                        <View style={styles.lockedOverlay}>
                          <Ionicons name="lock-closed" size={11} color="#FFCC00" />
                          <Text style={styles.lockedTxt}>{t("nav.billing")}</Text>
                        </View>
                      </View>
                    ) : (
                      <View style={styles.rateRightGroup}>
                        <PulseOnChange value={item.price}>
                          <Text style={styles.ratePrice}>{formatNum(item.price, 0)} so'm</Text>
                        </PulseOnChange>
                        <Ionicons name="open-outline" size={12} color="#FFCC00" />
                      </View>
                    )}
                  </Pressable>
                  </FadeIn>
                );
              })
            )}
          </View>
        </View>
      </View>

      {/* 3. LOKATSIYA GPS TUGMASI (TOCHKALLAR QO'SHILGANDA DINAMIK TEPAGA SURILADI) */}
      <Pressable style={[styles.gpsLocateBtn, { bottom: gpsBottomOffset }]} onPress={() => locateUser()} hitSlop={10}>
        <Ionicons name="navigate-sharp" size={24} color="#0F1216" />
      </Pressable>

      {/* 4. PASTKI YO'NALISH KIRITISH, YO'LLAR VA TARIFLAR KARTASI */}
      <View
        onLayout={(e) => {
          const h = Math.round(e.nativeEvent.layout.height);
          setBottomCardHeight((prev) => (prev === h ? prev : h));
        }}
        style={[styles.bottomCardWrap, { paddingBottom: insets.bottom + 16, pointerEvents: "box-none" } as any]}
      >
        {/* Qayerdan (A) / Qayerga (B, C...) Input Card */}
        <View style={[styles.routeInputCard, { backgroundColor: cardBg, borderColor: cardBorder }]}>
          <ScrollView
            style={{ maxHeight: isScrollable ? 190 : undefined }}
            nestedScrollEnabled={true}
            showsVerticalScrollIndicator={isScrollable}
          >
            {/* Qayerdan (Point A) */}
            {/* Manzil qatorini (masalan "Toshkent") bosib o'zgartiriladi — Yandex kabi */}
            <Pressable
              style={styles.routeRow}
              onPress={() => {
                setActivePickerIndex("start");
                setPickerModalOpen(true);
              }}
            >
              <View style={styles.editIconBtn}>
                <View style={styles.yellowDotCircle} />
              </View>
              <View style={{ flex: 1, marginLeft: 10 }}>
                <Text style={[styles.routeLabel, { color: textMuted }]}>{t("passenger.from")} (A)</Text>
                <Text style={[styles.routeValue, { color: textPrimary }]} numberOfLines={1}>
                  {start?.label || t("passenger.yourLocation")}
                </Text>
              </View>
            </Pressable>

            {/* Nuqtalar Ro'yxati (B, C, D...) */}
            {destinations.map((dest, idx) => {
              const letter = String.fromCharCode(66 + idx);
              const isLast = idx === destinations.length - 1;
              const hasAddress = Boolean(dest.label && dest.label.trim() !== "");

              return (
                <View key={idx}>
                  <View style={[styles.verticalDashedLine, { borderColor: textMuted }]} />

                  <View style={styles.routeRow}>
                    {/* Ikonka yoki manzil matni bosilsa — manzilni o'zgartirish oynasi */}
                    <Pressable
                      style={{ flex: 1, flexDirection: "row", alignItems: "center" }}
                      onPress={() => {
                        setActivePickerIndex(idx);
                        setPickerModalOpen(true);
                      }}
                    >
                    <View style={styles.editIconBtn}>
                      <Ionicons name="location-sharp" size={20} color="#FFCC00" />
                    </View>
                    <View style={{ flex: 1, marginLeft: 10 }}>
                      <Text style={[styles.routeLabel, { color: textMuted }]}>
                        {t("passenger.to")} ({letter})
                      </Text>
                      <Text style={styles.routeValueHighlight} numberOfLines={1}>
                        {dest.label || t("passenger.chooseDestination")}
                      </Text>
                    </View>
                    </Pressable>

                    {/* FAQAT MANZIL KIRITILGANDAN KEGIN 'X' VA '+' TUGMALARI CHIQADI */}
                    {hasAddress ? (
                      <View style={styles.actionButtonsRow}>
                        {/* X (O'chirish / Tozalash) Tugmasi */}
                        <Pressable
                          style={styles.removeStopBtn}
                          onPress={() => removeDestinationStop(idx)}
                          hitSlop={10}
                        >
                          <Ionicons name="close" size={18} color="#F87171" />
                        </Pressable>

                        {/* + (Yangi nuqta qo'shish) Tugmasi — oxirgi ro'yxat kiritishda */}
                        {isLast ? (
                          <Pressable
                            style={styles.addStopBtn}
                            onPress={addDestinationStop}
                            hitSlop={10}
                          >
                            <Ionicons name="add" size={22} color="#0F1216" />
                          </Pressable>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                </View>
              );
            })}
          </ScrollView>
        </View>

        {/* BOSILGANDAN SO'NG: 1-YO'L, 2-YO'L TUGMALARI VA TARIFLAR */}
        {calculated ? (
          <FadeIn key="calc" style={{ gap: 8 }} distance={16}>
            {/* YO'LLARNI TANLASH QATORI (1-yo'l, 2-yo'l...) */}
            {availableRoutesList.length > 1 ? (
              <View style={styles.routeSelectRow}>
                {availableRoutesList.map((rItem, rIdx) => {
                  const isSel = selectedRouteIndex === rIdx;
                  return (
                    <Pressable
                      key={rIdx}
                      style={[
                        styles.routeTabBtn,
                        { backgroundColor: cardBg },
                        isSel && styles.routeTabBtnActive,
                      ]}
                      onPress={() => handleSelectRoute(rIdx)}
                    >
                      <Ionicons
                        name="git-network-outline"
                        size={14}
                        color={isSel ? "#0F1216" : "#FFCC00"}
                      />
                      <Text style={[styles.routeTabTxt, isSel && styles.routeTabTxtActive]}>
                        {rItem.label || t("passenger.routeOption", { n: rIdx + 1 })} ({rItem.distance_km} km)
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            ) : null}

            {/* TARIFLARNI TANLASH QATORI (Start, Comfort, Comfort+, Biznes) — obunasiz faqat Start ochiq */}
            <View style={styles.tarifRowContainer}>
              {TARIFS_LIST.map((tItem) => {
                const active = tier === tItem.key;
                const tierLocked = !isPremium && tItem.key !== "econom";
                return (
                  <Pressable
                    key={tItem.key}
                    style={[
                      styles.tarifPillBtn,
                      { backgroundColor: cardBg },
                      active && styles.tarifPillBtnActive,
                      tierLocked && { opacity: 0.6 },
                    ]}
                    onPress={() => handleSelectTarif(tItem.key)}
                  >
                    {tierLocked ? (
                      <Ionicons name="lock-closed" size={11} color="#FFCC00" style={{ marginRight: 3 }} />
                    ) : null}
                    <Text style={[styles.tarifPillTxt, active && styles.tarifPillTxtActive]}>
                      {tItem.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </FadeIn>
        ) : (
          <FadeIn key="compare" style={{ gap: 8 }} from="scale">

            {/* KATTA SARIQ "NARXLARNI TAQQOSLASH" TUGMASI */}
            <Pressable
              style={styles.actionButton}
              onPress={() => calculateRoutePrices(tier)}
              disabled={loading}
            >
              {loading ? (
                <ActivityIndicator color="#0F1216" size="small" />
              ) : (
                <Text style={styles.actionButtonText}>{t("passenger.compare")}</Text>
              )}
            </Pressable>
          </FadeIn>
        )}
      </View>

      {/* 5. HAMBURGER MENYUSI — TaxiScan logotipi + nomi tepada, umumiy AppDrawer */}
      <AppDrawer visible={menuOpen} onClose={() => setMenuOpen(false)} />

      {/* 0. KIRISHDA — TURGAN JOY ANIQLANGUNCHA LOADING EKRANI */}
      <BrandSplashOverlay visible={locating} subtitle={t("common.loading")} />


      {/* 6. MANZIL TANLASH — TO'LIQ EKRAN (qidiruv + xaritadan tanlash) */}
      <AddressInput
        hideField
        open={pickerModalOpen}
        onOpenChange={(v) => setPickerModalOpen(v)}
        label={
          activePickerIndex === "start"
            ? `${t("passenger.from")} (A)`
            : `${t("passenger.to")} (${String.fromCharCode(66 + Number(activePickerIndex))})`
        }
        value={activePickerIndex === "start" ? start : destinations[Number(activePickerIndex)] || null}
        onChange={(val) => handleConfirmAddress(val)}
        iconName={activePickerIndex === "start" ? "ellipse" : "location"}
        iconColor="#FFCC00"
        showLocate={activePickerIndex === "start"}
        restrictCity={destinationCityLimit}
      />

      {/* 6a. MARSHRUT XARITASIDA B PUFAKCHASI BOSILGANDA — Yandex kabi manzilni o'zgartirish */}
      {(() => {
        // Nuqta viloyatlararo bo'la olmaydi: manzillar A shahrida, A esa birinchi manzil shahrida qoladi.
        const editingStart = editTarget === "start";
        const anchor = editTarget === null ? null : editAnchor(editTarget);
        const cityRef = editingStart ? anchor : start;
        const anchorCity = cityRef && isValidPoint(cityRef) ? cityAt(coverageZones, cityRef.lat, cityRef.lng) : undefined;
        return (
          <DestinationEditor
            visible={editTarget !== null}
            kind={editingStart ? "start" : "end"}
            start={anchor}
            initial={editingStart ? start : typeof editTarget === "number" ? destinations[editTarget] || null : null}
            tier={tier}
            restrictCity={anchorCity}
            onClose={() => setEditTarget(null)}
            onConfirm={(v) => {
              const target = editTarget;
              setEditTarget(null);
              if (target === null) return;
              addRecentAddress(v);
              if (target === "start") {
                setStart(v);
                invalidateRoute(v);
              } else {
                const updated = [...destinations];
                updated[target] = v;
                setDestinations(updated);
                invalidateRoute();
              }
            }}
          />
        );
      })()}

      {/* 6b. IKONKA BOSILGANDA — TO'G'RIDAN-TO'G'RI XARITADAN TANLASH */}
      <MapPicker
        key={mapPickerKey}
        visible={mapPickerOpen}
        title={
          activePickerIndex === "start"
            ? `${t("passenger.from")} (A)`
            : `${t("passenger.to")} (${String.fromCharCode(66 + Number(activePickerIndex))})`
        }
        initial={activePickerIndex === "start" ? start : destinations[Number(activePickerIndex)] || null}
        onPick={applyPickedAddress}
        restrictCity={destinationCityLimit}
        homePoint={activePickerIndex === "start" ? homePoint() : null}
        onClose={() => {
          setMapPickerOpen(false);
          // Xaritada manzil o'zgargan bo'lsa — eski narx tozalanadi, tugma kutiladi
          if (pickerChanged.current) {
            invalidateRoute(activePickerIndex === "start" ? start : null);
          }
          pickerChanged.current = false;
        }}
        onConfirm={(v) => {
          setMapPickerOpen(false);
          pickerChanged.current = false;
          addRecentAddress(v);
          handleConfirmAddress(v);
        }}
      />

      {/* 7. PAYWALL — qulflangan funksiyalar uchun obuna taklifi */}
      <PaywallSheet
        visible={paywall}
        onClose={() => setPaywall(false)}
        title={paywallInfo.title || t("paywall.title")}
        message={paywallInfo.message || t("paywall.message")}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  mapIconBtn: { width: 24, alignItems: "center", justifyContent: "center" },
  // Manzil qatoridagi ikonka (A nuqtasi / B pini)
  editIconBtn: { width: 28, alignItems: "center", justifyContent: "center" },
  unavailableTxt: { fontSize: 12, fontWeight: "700" },

  /* Header */
  topHeader: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    zIndex: 30,
  },
  hamburgerBtn: {
    width: 44,
    height: 44,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
  },

  /* O'ng burchakdagi Narxlar Kartasi */
  topRightCardWrap: {
    alignItems: "center",
  },
  joydaBadgeHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginBottom: -10,
    zIndex: 10,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "#FFCC00",
  },
  badgeLine: {
    width: 8,
    height: 1,
    backgroundColor: "#FFCC00",
  },
  joydaBadgeText: {
    fontSize: 12,
    fontWeight: "900",
    color: "#FFCC00",
    letterSpacing: 0.3,
  },
  topRightCardBody: {
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 10,
    borderWidth: 1.5,
    borderColor: "#FFCC00",
    gap: 8,
    minWidth: 175,
    ...shadow({ color: "#000", opacity: 0.35, radius: 14 }),
    elevation: 8,
  },
  rateRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  rateLeftGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  rateRightGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  rateIcon: {
    width: 22,
    height: 22,
    borderRadius: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  serviceNameTxt: {
    fontSize: 13,
    fontWeight: "700",
  },
  ratePrice: {
    fontSize: 13,
    fontWeight: "900",
    color: "#FFCC00",
  },
  lockedPriceWrap: {
    minWidth: 62,
    alignItems: "center",
    justifyContent: "center",
  },
  lockedOverlay: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 3,
  },
  lockedTxt: {
    fontSize: 11,
    fontWeight: "900",
    color: "#FFCC00",
  },

  /* GPS Locate Button */
  gpsLocateBtn: {
    position: "absolute",
    right: 16,
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: "#FFCC00",
    alignItems: "center",
    justifyContent: "center",
    ...shadow({ color: "#000", opacity: 0.4, radius: 10 }),
    elevation: 8,
    zIndex: 35,
  },

  /* Narx kartasidagi xato va bo'sh holat */
  rateErrorRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingVertical: 4,
    maxWidth: 170,
  },
  rateErrorTxt: { flex: 1, fontSize: 10.5, fontWeight: "700", color: "#EF4444" },
  rateEmptyTxt: { fontSize: 11, fontWeight: "700", opacity: 0.7, paddingVertical: 6, maxWidth: 160 },

  /* Pastki Card va Tugmalar Wrapper */
  bottomCardWrap: {
    position: "absolute",
    left: 16,
    right: 16,
    bottom: 0,
    zIndex: 30,
    gap: 10,
  },

  /* Route Input Card */
  routeInputCard: {
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderWidth: 1,
    ...shadow({ color: "#000", opacity: 0.35, radius: 14 }),
    elevation: 8,
  },
  routeRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: 6,
  },
  yellowDotCircle: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: "#FFCC00",
    marginLeft: 3,
  },
  verticalDashedLine: {
    height: 16,
    width: 1,
    borderLeftWidth: 1.5,
    borderStyle: "dashed",
    marginLeft: 13,
    marginVertical: 2,
  },
  routeLabel: {
    fontSize: 11,
    fontWeight: "600",
  },
  routeValue: {
    fontSize: 15,
    fontWeight: "700",
    marginTop: 2,
  },
  routeValueHighlight: {
    fontSize: 15,
    fontWeight: "800",
    color: "#FFCC00",
    marginTop: 2,
  },

  /* Actions buttons container (X va +) */
  actionButtonsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginLeft: 8,
  },
  addStopBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: "#FFCC00",
    alignItems: "center",
    justifyContent: "center",
  },
  removeStopBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: "rgba(248, 113, 113, 0.15)",
    alignItems: "center",
    justifyContent: "center",
  },

  /* 1-yo'l, 2-yo'l Selector Bar */
  routeSelectRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  routeTabBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "rgba(255,204,0,0.4)",
  },
  routeTabBtnActive: {
    backgroundColor: "#FFCC00",
    borderColor: "#FFCC00",
  },
  routeTabTxt: {
    fontSize: 12,
    fontWeight: "800",
    color: "#FFCC00",
  },
  routeTabTxtActive: {
    color: "#0F1216",
  },

  /* Tarif Selector Buttons */
  tarifRowContainer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  tarifPillBtn: {
    flex: 1,
    flexDirection: "row",
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#262C34",
    alignItems: "center",
    justifyContent: "center",
  },
  tarifPillBtnActive: {
    borderColor: "#FFCC00",
    backgroundColor: "rgba(255,204,0,0.12)",
  },
  tarifPillTxt: {
    fontSize: 13,
    fontWeight: "700",
    color: "#7C8491",
  },
  tarifPillTxtActive: {
    color: "#FFCC00",
    fontWeight: "900",
  },

  /* Action Button ("Narxni bilish") */
  actionButton: {
    height: 54,
    borderRadius: 22,
    backgroundColor: "#FFCC00",
    alignItems: "center",
    justifyContent: "center",
    ...shadow({ color: "#FFCC00", opacity: 0.4, radius: 14 }),
    elevation: 8,
  },
  actionButtonText: {
    fontSize: 21,
    fontWeight: "900",
    color: "#0F1216",
    fontFamily: Platform.OS === "ios" ? "Snell Roundhand" : "serif",
    fontStyle: "italic",
    letterSpacing: 0.3,
  },

  /* Drawer */
  drawerOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.7)",
  },
  drawerSheet: {
    width: SCREEN_WIDTH * 0.82,
    height: "100%",
    paddingHorizontal: 20,
    borderTopRightRadius: 24,
    borderBottomRightRadius: 24,
  },
  drawerHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 16,
  },
  drawerUserRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  drawerAvatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: "#FFCC00",
    alignItems: "center",
    justifyContent: "center",
  },
  drawerAvatarTxt: {
    fontSize: 22,
    fontWeight: "900",
    color: "#0F1216",
  },
  drawerUserName: {
    fontSize: 17,
    fontWeight: "800",
  },
  drawerUserPhone: {
    fontSize: 12,
    marginTop: 2,
  },
  drawerDivider: {
    height: 1,
    backgroundColor: "rgba(255,255,255,0.1)",
    marginBottom: 20,
  },
  drawerMenuBtns: {
    gap: 12,
    flex: 1,
  },
  menuItemBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    padding: 16,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: "rgba(255,255,255,0.08)",
  },
  menuItemIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  menuItemTitle: {
    fontSize: 16,
    fontWeight: "800",
  },
  menuItemSub: {
    fontSize: 11,
    marginTop: 2,
  },
  drawerFooterText: {
    fontSize: 12,
    textAlign: "center",
    marginBottom: 24,
  },

  /* Modallar */
  modalOverlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "flex-end",
  },
  modalSheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    paddingHorizontal: 20,
  },
  modalHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: "900",
  },
  modalSubmitBtn: {
    height: 52,
    borderRadius: 16,
    backgroundColor: "#FFCC00",
    alignItems: "center",
    justifyContent: "center",
    marginTop: 8,
  },
  modalSubmitTxt: {
    fontSize: 16,
    fontWeight: "900",
    color: "#0F1216",
  },
  errorBox: {
    backgroundColor: "#2A1416",
    borderRadius: 12,
    padding: 12,
  },
  errorText: {
    color: "#F87171",
    fontSize: 13,
  },

  /* Kirishdagi loading ekrani */
  loadingOverlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 100,
    alignItems: "center",
    justifyContent: "center",
  },
  loadingTitle: { fontSize: 26, fontWeight: "900", marginTop: 14 },
  loadingSub: { fontSize: 14, fontWeight: "600", marginTop: 12 },
});
