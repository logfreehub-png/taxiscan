import React, { useEffect, useRef, useState } from "react";
import { View, Text, StyleSheet, Modal, Pressable, ActivityIndicator } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme, radius } from "@/theme";
import { shadow } from "@/theme/shadow";
import { Button } from "@/components/ui/Button";
import { MapWebView, type MapMarker, type MapWebViewHandle } from "@/components/MapWebView";
import { reverseGeocode, shortenLabel } from "@/lib/api/geocoding";
import { apiPost } from "@/lib/api/client";
import { useCoverageZones, snapToServiceArea, cityAt } from "@/lib/coverageZones";
import type { AddressValue } from "@/components/AddressInput";
import type { Tier } from "@/lib/api/types";

interface Preview {
  duration_min: number | null;
  min_price_uzs: number | null;
  geometry?: { coordinates: [number, number][] } | null;
}

/**
 * Borish manzilini xaritada o'zgartirish — Yandex'dagi "Destination · Tap to change" kabi:
 * markazda pin, surish paytida u ko'tariladi; to'xtaganda pin ustida yo'l vaqti (narx ko'rsatilmaydi);
 * pastda manzil va "Tayyor". B faqat A shahri ichida
 * (restrictCity), qizil zonaga tushsa chetiga qaytariladi.
 */
export function DestinationEditor({
  visible,
  kind = "end",
  start,
  initial,
  tier,
  restrictCity,
  onConfirm,
  onClose,
}: {
  visible: boolean;
  /** "end" — B tahrirlanadi (start = A); "start" — A tahrirlanadi (start = qo'zg'almas B) */
  kind?: "start" | "end";
  start: AddressValue | null;
  initial: AddressValue | null;
  tier: Tier;
  restrictCity?: string | null;
  onConfirm: (v: AddressValue) => void;
  onClose: () => void;
}) {
  const { colors, isDark } = useTheme();
  const insets = useSafeAreaInsets();
  const mapRef = useRef<MapWebViewHandle>(null);
  const zones = useCoverageZones();

  const [center, setCenter] = useState(initial ? { lat: initial.lat, lng: initial.lng } : null);
  const [label, setLabel] = useState(initial?.label || "");
  const [moving, setMoving] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const reqId = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Har ochilishda boshlang'ich holat
  useEffect(() => {
    if (!visible) return;
    setCenter(initial ? { lat: initial.lat, lng: initial.lng } : null);
    setLabel(initial?.label || "");
    setPreview(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const isStart = kind === "start";
  const handleCenter = (lat: number, lng: number) => {
    // A shahridan chiqsa yoki qizil zonaga tushsa — chetiga qaytariladi (keyin qayta chaqiriladi)
    const fix = restrictCity === null ? null : snapToServiceArea(zones, lat, lng, restrictCity);
    if (fix) {
      mapRef.current?.recenter(fix.lat, fix.lng);
      return;
    }
    setMoving(false);
    setCenter({ lat, lng });
    setLoadingPreview(true);
    const id = ++reqId.current;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      // Manzil nomi va yo'l vaqti/narx parallel — eskirgan javoblar tashlanadi
      const [geo, pv] = await Promise.all([
        reverseGeocode(lat, lng).catch(() => null),
        start
          ? apiPost<Preview>("/taxi/route-preview/", isStart
              ? { start_lat: lat, start_lng: lng, end_lat: start.lat, end_lng: start.lng, tier }
              : { start_lat: start.lat, start_lng: start.lng, end_lat: lat, end_lng: lng, tier },
            ).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (id !== reqId.current) return;
      setLabel(shortenLabel(geo?.label || "") || `${lat.toFixed(4)}, ${lng.toFixed(4)}`);
      setPreview(pv);
      setLoadingPreview(false);
      const coords = pv?.geometry?.coordinates?.map(([x, y]) => [y, x] as [number, number]);
      mapRef.current?.setPreviewRoute(coords && coords.length > 1 ? coords : null);
    }, 350);
  };

  const confirm = () => {
    if (!center) return;
    onConfirm({ label: label || `${center.lat.toFixed(4)}, ${center.lng.toFixed(4)}`, ...center });
  };

  const busy = moving || loadingPreview;
  const city = center ? cityAt(zones, center.lat, center.lng) : null;
  // Qo'zg'almas boshqa nuqta: B tahrirlansa — A, A tahrirlansa — B
  const startMarker: MapMarker[] = start
    ? [{ lat: start.lat, lng: start.lng, label: isStart ? "B" : "A", type: isStart ? "end" : "start" }]
    : [];
  const mapCenter = initial ? { lat: initial.lat, lng: initial.lng } : start;

  return (
    <Modal visible={visible} animationType="fade" onRequestClose={onClose} statusBarTranslucent>
      <View style={[styles.flex, { backgroundColor: colors.bg }]}>
        <View style={styles.flex}>
          <MapWebView
            ref={mapRef}
            mode="picker"
            isDark={isDark}
            center={mapCenter}
            zoom={16}
            markers={startMarker}
            restricted={zones}
            hideCenterPin
            onMoveStart={() => setMoving(true)}
            onCenterChange={handleCenter}
            style={styles.flex}
          />

          {/* "Xaritani suring" */}
          <View style={[styles.hintWrap, { top: insets.top + 14, pointerEvents: "none" } as any]}>
            <Text style={[styles.hint, { color: colors.ink, textShadowColor: colors.bg }]}>
              Xaritani suring
            </Text>
          </View>

          {/* Markazdagi pin va uning ustidagi yo'l vaqti / narx pufakchasi */}
          <View style={[styles.pinWrap, { pointerEvents: "none" } as any]}>
            <View
              style={[
                styles.bubble,
                { backgroundColor: colors.card, transform: [{ translateY: moving ? -12 : 0 }] },
              ]}
            >
              <View style={[styles.bubbleIc, { backgroundColor: colors.brand }]}>
                {busy ? (
                  <ActivityIndicator size="small" color="#0F1216" />
                ) : (
                  <Ionicons name={isStart ? "person" : "flag"} size={18} color="#0F1216" />
                )}
              </View>
              {!busy && preview?.duration_min != null ? (
                <Text style={[styles.bubbleP, { color: colors.ink }]}>
                  {Math.round(preview.duration_min)} daq yo'l
                </Text>
              ) : null}
            </View>
            <View style={[styles.stem, { backgroundColor: colors.ink, transform: [{ translateY: moving ? -12 : 0 }] }]} />
            <View style={[styles.dot, { backgroundColor: colors.ink, opacity: moving ? 0.35 : 1 }]} />
          </View>

          {/* Orqaga — o'zgartirishni bekor qiladi */}
          <Pressable
            onPress={onClose}
            hitSlop={10}
            style={[styles.back, { backgroundColor: colors.card }]}
          >
            <Ionicons name="arrow-back" size={24} color={colors.ink} />
          </Pressable>
        </View>

        {/* Pastki panel */}
        <View style={[styles.sheet, { backgroundColor: colors.card, paddingBottom: insets.bottom + 14 }]}>
          <Text style={[styles.sheetTitle, { color: colors.ink }]}>{isStart ? "Qayerdan" : "Borish manzili"}</Text>
          <View style={styles.row}>
            <Ionicons name={isStart ? "ellipse" : "flag"} size={isStart ? 16 : 22} color={isStart ? "#FFCC00" : colors.ink} />
            <View style={styles.flex}>
              <Text style={[styles.addr, { color: colors.ink }]} numberOfLines={1}>
                {busy && !label ? "Aniqlanmoqda…" : label || "Xaritani harakatlantiring"}
              </Text>
              {city ? <Text style={[styles.city, { color: colors.inkMuted }]}>{city}</Text> : null}
            </View>
          </View>
          <Button title="Tayyor" onPress={confirm} disabled={!center || moving} />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  hintWrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  hint: { fontSize: 16, fontWeight: "800", textShadowRadius: 6 },
  // Pin uchi xarita markazida: konteyner pastki cheti — markaz
  pinWrap: {
    position: "absolute", left: 0, right: 0, top: 0, bottom: "50%",
    alignItems: "center", justifyContent: "flex-end",
  },
  bubble: {
    flexDirection: "row", alignItems: "center", gap: 10,
    paddingVertical: 7, paddingLeft: 7, paddingRight: 14, borderRadius: 18,
    ...shadow({ color: "#000", opacity: 0.25, radius: 10, offsetY: 4 }),
    elevation: 6,
  },
  bubbleIc: { width: 36, height: 36, borderRadius: 12, alignItems: "center", justifyContent: "center" },
  bubbleT: { fontSize: 13, fontWeight: "600" },
  bubbleP: { fontSize: 16, fontWeight: "900" },
  stem: { width: 3, height: 26, borderRadius: 2 },
  dot: { width: 8, height: 8, borderRadius: 4, marginBottom: -4 },
  back: {
    position: "absolute", left: 16, bottom: 16, width: 52, height: 52, borderRadius: 26,
    alignItems: "center", justifyContent: "center",
    ...shadow({ color: "#000", opacity: 0.2, radius: 8, offsetY: 2 }),
    elevation: 4,
  },
  sheet: {
    borderTopLeftRadius: radius.lg, borderTopRightRadius: radius.lg,
    paddingHorizontal: 20, paddingTop: 20, gap: 14, marginTop: -16,
  },
  sheetTitle: { fontSize: 22, fontWeight: "900" },
  row: { flexDirection: "row", alignItems: "center", gap: 14 },
  addr: { fontSize: 17, fontWeight: "700" },
  city: { fontSize: 13, marginTop: 2 },
});
