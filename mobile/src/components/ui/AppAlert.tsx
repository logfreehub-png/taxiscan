import React, { useEffect, useState } from "react";
import { View, Text, StyleSheet, Platform } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { create } from "zustand";
import { useTheme, radius } from "@/theme";
import { Button } from "@/components/ui/Button";
import { AnimatedModal } from "@/components/ui/motion";

type AlertVariant = "success" | "info" | "warning" | "error";

export interface AppAlertButton {
  text: string;
  /** "primary" — sariq asosiy tugma, "outline" — ikkinchi darajali */
  style?: "primary" | "outline";
  onPress?: () => void;
}

export interface AppAlertOptions {
  title: string;
  message?: string;
  variant?: AlertVariant;
  /** Berilmasa — bitta "OK" tugmasi */
  buttons?: AppAlertButton[];
}

interface AppAlertState {
  current: AppAlertOptions | null;
  show: (opts: AppAlertOptions) => void;
  hide: () => void;
}

const useAppAlertStore = create<AppAlertState>((set) => ({
  current: null,
  show: (opts) => set({ current: opts }),
  hide: () => set({ current: null }),
}));

/**
 * Tizimning standart Alert.alert o'rniga ilova dizaynidagi oyna.
 * Har qanday joydan chaqirish mumkin: showAlert({ title, message, variant }).
 */
export function showAlert(opts: AppAlertOptions) {
  useAppAlertStore.getState().show(opts);
}

/** Root layoutda bir marta joylashtiriladi */
export function AppAlertHost() {
  const { colors } = useTheme();
  const current = useAppAlertStore((s) => s.current);
  const hideStore = useAppAlertStore((s) => s.hide);
  const [visible, setVisible] = useState(false);
  // Yopilish animatsiyasi davomida matn yo'qolib qolmasligi uchun oxirgi alertni saqlaymiz
  const [shown, setShown] = useState<AppAlertOptions | null>(null);

  // iOS boshqa Modal yopilayotgan paytda yangisini ko'rsata olmaydi —
  // shu sabab oldingi oyna yopilishiga biroz vaqt beramiz.
  useEffect(() => {
    if (!current) {
      setVisible(false);
      return;
    }
    setShown(current);
    const t = setTimeout(() => setVisible(true), Platform.OS === "ios" ? 350 : 0);
    return () => clearTimeout(t);
  }, [current]);

  const hide = () => {
    setVisible(false);
    hideStore();
  };

  if (!shown) return null;
  const alert = shown;

  const variant = alert.variant ?? "info";
  const look = {
    success: { icon: "checkmark-circle", color: colors.green, bg: colors.greenBg, size: 34 },
    info: { icon: "information-circle", color: colors.brandDark, bg: colors.cardAlt, size: 34 },
    warning: { icon: "alert-circle", color: colors.orange, bg: colors.orangeBg, size: 34 },
    error: { icon: "close-circle", color: colors.red, bg: colors.redBg, size: 34 },
  }[variant];

  const buttons: AppAlertButton[] = alert.buttons?.length ? alert.buttons : [{ text: "OK" }];

  const press = (b: AppAlertButton) => {
    hide();
    b.onPress?.();
  };

  return (
    <AnimatedModal visible={visible} variant="dialog" statusBarTranslucent onRequestClose={() => press(buttons[buttons.length - 1])}>
        <View style={[styles.card, { backgroundColor: colors.card, borderColor: colors.line }]}>
          <View style={[styles.iconWrap, { backgroundColor: look.bg }]}>
            <Ionicons name={look.icon as any} size={look.size} color={look.color} />
          </View>
          <Text style={[styles.title, { color: colors.ink }]}>{alert.title}</Text>
          {alert.message ? (
            <Text style={[styles.sub, { color: colors.inkMuted }]}>{alert.message}</Text>
          ) : null}
          <View style={styles.actions}>
            {buttons.map((b, i) => (
              <Button
                key={`${b.text}-${i}`}
                title={b.text}
                variant={b.style ?? (i === 0 ? "primary" : "outline")}
                onPress={() => press(b)}
              />
            ))}
          </View>
        </View>
    </AnimatedModal>
  );
}

const styles = StyleSheet.create({
  card: {
    borderRadius: radius.lg,
    borderWidth: 1,
    padding: 22,
    alignItems: "center",
    gap: 12,
  },
  iconWrap: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center" },
  title: { fontSize: 19, fontWeight: "900", textAlign: "center" },
  sub: { fontSize: 14, lineHeight: 20, textAlign: "center" },
  actions: { gap: 10, marginTop: 6, alignSelf: "stretch" },
});
