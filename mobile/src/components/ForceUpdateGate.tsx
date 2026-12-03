import React, { useCallback, useEffect, useState } from "react";
import { AppState, Linking, Platform, StyleSheet, Text, View } from "react-native";
import Constants from "expo-constants";
import { Ionicons } from "@expo/vector-icons";
import { apiGet } from "@/lib/api/client";
import { AnimatedModal } from "@/components/ui/motion";
import { Button } from "@/components/ui/Button";
import { useTheme, radius } from "@/theme";
import { useI18n } from "@/i18n";

interface AppVersionInfo {
  min_version: string;
  message?: string;
  android_package?: string;
}

const DEFAULT_PACKAGE = "uz.taxiscan.app";

/** "2.10.1" > "2.9.0" — raqamli taqqoslash. a<b: -1, a=b: 0, a>b: 1 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** Ilovaning o'z versiyasi (app.json → expo.version, build ichiga yoziladi) */
export function currentAppVersion(): string {
  return Constants.expoConfig?.version || "0.0.0";
}

async function openStore(pkg: string) {
  if (Platform.OS === "android") {
    try {
      await Linking.openURL(`market://details?id=${pkg}`);
      return;
    } catch {
      /* Play Market ilovasi yo'q — brauzerda ochamiz */
    }
  }
  Linking.openURL(`https://play.google.com/store/apps/details?id=${pkg}`).catch(() => {});
}

/**
 * Majburiy yangilash. Admin (Django admin → "Sayt ko'rinishi") minimal versiyani
 * yozadi; ilova undan eski bo'lsa — yopib bo'lmaydigan oyna chiqadi va faqat
 * Play Market'ga olib boradi. Ilova ochilganda va har safar oldingi planga
 * qaytganda tekshiriladi. Server javob bermasa — ilova to'sib qo'yilmaydi.
 */
export function ForceUpdateGate() {
  const { colors } = useTheme();
  const { t } = useI18n();
  const [info, setInfo] = useState<AppVersionInfo | null>(null);

  const check = useCallback(async () => {
    if (Platform.OS === "web") return;
    try {
      const r = await apiGet<AppVersionInfo>(`/taxi/app-version/?platform=${Platform.OS}`, {
        auth: false,
        timeoutMs: 10_000,
      });
      const min = (r?.min_version || "").trim();
      setInfo(min && compareVersions(currentAppVersion(), min) < 0 ? r : null);
    } catch {
      /* tarmoq xatosi — oldingi holat saqlanadi */
    }
  }, []);

  useEffect(() => {
    check();
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") check();
    });
    return () => sub.remove();
  }, [check]);

  return (
    <AnimatedModal visible={!!info} onRequestClose={() => { /* yopib bo'lmaydi */ }} statusBarTranslucent>
      <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.line }]}>
        <View style={[styles.iconWrap, { backgroundColor: colors.brand }]}>
          <Ionicons name="cloud-download-outline" size={30} color="#0F1216" />
        </View>
        <Text style={[styles.title, { color: colors.ink }]}>{t("update.title")}</Text>
        <Text style={[styles.msg, { color: colors.inkMuted }]}>
          {info?.message?.trim() || t("update.message")}
        </Text>
        <Text style={[styles.ver, { color: colors.inkMuted }]}>
          {t("update.version", { current: currentAppVersion(), min: info?.min_version || "" })}
        </Text>
        <Button
          title={t("update.button")}
          onPress={() => openStore(info?.android_package || DEFAULT_PACKAGE)}
          style={{ alignSelf: "stretch", marginTop: 6 }}
        />
      </View>
    </AnimatedModal>
  );
}

const styles = StyleSheet.create({
  card: {
    width: "86%",
    maxWidth: 380,
    alignSelf: "center",
    borderRadius: radius.xl,
    borderWidth: 1,
    padding: 22,
    alignItems: "center",
    gap: 10,
  },
  iconWrap: {
    width: 60,
    height: 60,
    borderRadius: 30,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  title: { fontSize: 19, fontWeight: "800", textAlign: "center" },
  msg: { fontSize: 14, lineHeight: 20, textAlign: "center" },
  ver: { fontSize: 12, fontWeight: "600", textAlign: "center" },
});
