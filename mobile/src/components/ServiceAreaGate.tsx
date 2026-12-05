import React, { useCallback, useEffect, useRef, useState } from "react";
import { AppState, StyleSheet, Text, View } from "react-native";
import * as Location from "expo-location";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "@/theme";
import { useI18n } from "@/i18n";
import { Logo } from "@/components/ui/Header";
import { Button } from "@/components/ui/Button";
import { checkServiceArea, useServiceArea } from "@/lib/serviceArea";

/**
 * Admin yopgan viloyatda ilova ishlamaydi: joylashuv shu viloyatda bo'lsa
 * butun ilova o'rniga "tez kunlarda qo'shiladi" ekrani ko'rsatiladi.
 *
 * Ruxsat so'ralmaydi (uni bosh ekran so'raydi) — faqat berilgan bo'lsa tekshiriladi;
 * ilova oldinga chiqqanda (AppState) qayta tekshiriladi.
 */
export function ServiceAreaGate({ children }: { children: React.ReactNode }) {
  const closed = useServiceArea((s) => s.closed);
  const [checking, setChecking] = useState(false);
  const busy = useRef(false);

  const check = useCallback(async (fresh: boolean) => {
    if (busy.current) return;
    busy.current = true;
    setChecking(true);
    try {
      const perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== "granted") return;
      let pos = fresh ? null : await Location.getLastKnownPositionAsync({ maxAge: 10 * 60_000 });
      if (!pos) {
        pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }).catch(
          () => null
        );
      }
      if (pos) await checkServiceArea(pos.coords.latitude, pos.coords.longitude);
    } catch {
      /* tarmoq/GPS xatosi — holat o'zgarmaydi */
    } finally {
      busy.current = false;
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    check(false);
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") check(false);
    });
    return () => sub.remove();
  }, [check]);

  if (!closed) return <>{children}</>;
  return <ClosedAreaScreen onRecheck={() => check(true)} checking={checking} />;
}

function ClosedAreaScreen({ onRecheck, checking }: { onRecheck: () => void; checking: boolean }) {
  const { colors } = useTheme();
  const { t } = useI18n();
  const insets = useSafeAreaInsets();
  const closed = useServiceArea((s) => s.closed);
  const name = closed?.province?.name;

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: colors.bg, paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 },
      ]}
    >
      <Logo size={36} />
      <View style={styles.center}>
        <View style={[styles.iconWrap, { backgroundColor: colors.brand }]}>
          <Ionicons name="time-outline" size={44} color="#0F1216" />
        </View>
        <Text style={[styles.title, { color: colors.ink }]}>{t("area.closedTitle")}</Text>
        <Text style={[styles.text, { color: colors.inkSoft }]}>
          {name ? t("area.closedText", { name }) : t("area.closedGeneric")}
        </Text>
        <Text style={[styles.hint, { color: colors.inkMuted }]}>{t("area.hint")}</Text>
      </View>
      <Button
        title={t("area.recheck")}
        onPress={onRecheck}
        loading={checking}
        variant="outline"
        icon={<Ionicons name="refresh" size={18} color={colors.ink} />}
        style={{ alignSelf: "stretch" }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: "center", paddingHorizontal: 28 },
  center: { flex: 1, alignItems: "center", justifyContent: "center", gap: 14 },
  iconWrap: { width: 96, height: 96, borderRadius: 48, alignItems: "center", justifyContent: "center", marginBottom: 6 },
  title: { fontSize: 28, fontWeight: "900", textAlign: "center" },
  text: { fontSize: 17, lineHeight: 24, textAlign: "center", fontWeight: "600" },
  hint: { fontSize: 14, textAlign: "center" },
});
