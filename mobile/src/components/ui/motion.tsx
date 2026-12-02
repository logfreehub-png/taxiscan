/**
 * Ilova bo'ylab ishlatiladigan animatsiya vositalari.
 *
 * Qotmaslik qoidasi: bu yerdagi hamma animatsiya faqat `opacity` va `transform`
 * ni o'zgartiradi va `useNativeDriver: true` bilan ishlaydi — ya'ni kadrlar
 * native (UI) thread'da chiziladi va JS band bo'lsa ham (narxlar yuklanayotganda,
 * xarita yangilanayotganda) silliq qoladi. Layout (width/height) animatsiya
 * qilinmaydi.
 */
import React, { useEffect, useRef, useState } from "react";
import {
  Animated,
  Easing,
  Modal,
  Pressable,
  StyleSheet,
  View,
  Dimensions,
  type StyleProp,
  type ViewStyle,
  type LayoutChangeEvent,
} from "react-native";

const { width: SCREEN_W, height: SCREEN_H } = Dimensions.get("window");

export const EASE_OUT = Easing.out(Easing.cubic);
export const EASE_IN = Easing.in(Easing.cubic);

/* ------------------------------------------------------------------ */
/* Presence: ochilish/yopilish animatsiyasi tugaguncha komponentni saqlash */
/* ------------------------------------------------------------------ */

/**
 * `visible` true bo'lganda 0→1, false bo'lganda 1→0 animatsiya qiladi va
 * yopilish animatsiyasi tugagandan keyingina `mounted` ni false qiladi.
 */
export function useAnimatedPresence(visible: boolean, inMs = 280, outMs = 200) {
  const progress = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);

  useEffect(() => {
    progress.stopAnimation();
    if (visible) {
      setMounted(true);
      Animated.timing(progress, {
        toValue: 1,
        duration: inMs,
        easing: EASE_OUT,
        useNativeDriver: true,
      }).start();
    } else {
      Animated.timing(progress, {
        toValue: 0,
        duration: outMs,
        easing: EASE_IN,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  return { mounted, progress };
}

/* ------------------------------------------------------------------ */
/* AnimatedModal: dialog (markazda), sheet (pastdan), drawer (chapdan)  */
/* ------------------------------------------------------------------ */

type ModalVariant = "dialog" | "sheet" | "drawer";

/**
 * Modal o'rniga: fon (backdrop) alohida xira bo'lib chiqadi, kontent esa
 * o'z yo'nalishi bo'yicha silliq kiradi. Yopilganda ham animatsiya bilan chiqadi.
 */
export function AnimatedModal({
  visible,
  onRequestClose,
  onBackdropPress,
  variant = "dialog",
  backdropColor = "rgba(0,0,0,0.6)",
  contentStyle,
  statusBarTranslucent,
  children,
}: {
  /** Android: fon status bar ostiga ham tushadi. Ichida matn maydoni bo'lsa yoqmang —
   *  klaviatura kontentni surmay qo'yishi mumkin. */
  statusBarTranslucent?: boolean;
  visible: boolean;
  onRequestClose?: () => void;
  /** Fonga bosilganda (berilmasa — fon bosilmaydi) */
  onBackdropPress?: () => void;
  variant?: ModalVariant;
  backdropColor?: string;
  /** Animatsiyalanuvchi kontent o'ramining stili (masalan maxHeight) */
  contentStyle?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const { mounted, progress } = useAnimatedPresence(
    visible,
    variant === "dialog" ? 220 : 300,
    variant === "dialog" ? 160 : 220
  );
  // Sheet/drawer o'z o'lchami qadar siljiydi (o'lchanmaguncha — ekran o'lchami)
  const [size, setSize] = useState(variant === "drawer" ? SCREEN_W : SCREEN_H);
  const onLayout = (e: LayoutChangeEvent) => {
    const v = variant === "drawer" ? e.nativeEvent.layout.width : e.nativeEvent.layout.height;
    if (v > 0 && Math.abs(v - size) > 1) setSize(v);
  };

  let transform: any[] = [];
  let opacity: Animated.AnimatedInterpolation<number> | number = 1;
  if (variant === "dialog") {
    opacity = progress;
    transform = [{ scale: progress.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }];
  } else if (variant === "sheet") {
    transform = [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [size, 0] }) }];
  } else {
    transform = [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [-size, 0] }) }];
  }

  const rootStyle =
    variant === "dialog" ? styles.rootDialog : variant === "sheet" ? styles.rootSheet : styles.rootDrawer;

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent={statusBarTranslucent}
      onRequestClose={onRequestClose}
    >
      <View style={rootStyle}>
        <Animated.View
          style={[StyleSheet.absoluteFill, { backgroundColor: backdropColor, opacity: progress }]}
        >
          {onBackdropPress ? (
            <Pressable style={StyleSheet.absoluteFill} onPress={onBackdropPress} />
          ) : null}
        </Animated.View>
        <Animated.View
          onLayout={variant === "dialog" ? undefined : onLayout}
          style={[{ opacity, transform }, contentStyle]}
        >
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* FadeIn: paydo bo'lishda yengil ko'tarilib/kattalashib chiqish        */
/* ------------------------------------------------------------------ */

export function FadeIn({
  delay = 0,
  duration = 320,
  from = "up",
  distance = 12,
  style,
  children,
}: {
  delay?: number;
  duration?: number;
  from?: "up" | "down" | "left" | "right" | "scale" | "none";
  distance?: number;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}) {
  const v = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const a = Animated.timing(v, {
      toValue: 1,
      duration,
      delay,
      easing: EASE_OUT,
      useNativeDriver: true,
    });
    a.start();
    return () => a.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const d = distance;
  const transform =
    from === "up"
      ? [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [d, 0] }) }]
      : from === "down"
      ? [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [-d, 0] }) }]
      : from === "left"
      ? [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [-d, 0] }) }]
      : from === "right"
      ? [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [d, 0] }) }]
      : from === "scale"
      ? [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }]
      : [];

  return <Animated.View style={[style, { opacity: v, transform }]}>{children}</Animated.View>;
}

/* ------------------------------------------------------------------ */
/* PulseOnChange: qiymat o'zgarganda yengil "tepish" (narx yangilanganda) */
/* ------------------------------------------------------------------ */

export function PulseOnChange({
  value,
  style,
  children,
}: {
  value: unknown;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}) {
  const v = useRef(new Animated.Value(0)).current;
  const first = useRef(true);

  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    v.setValue(0);
    Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 140, easing: EASE_OUT, useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: 260, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]).start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <Animated.View
      style={[
        style,
        {
          opacity: v.interpolate({ inputRange: [0, 1], outputRange: [1, 0.55] }),
          transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [1, 1.12] }) }],
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/* ------------------------------------------------------------------ */
/* Skeleton: yuklanayotganda yaltirab turuvchi bo'sh blok               */
/* ------------------------------------------------------------------ */

export function Skeleton({
  width,
  height,
  radius = 6,
  color = "rgba(150,150,150,0.28)",
  delay = 0,
  style,
}: {
  width: number | `${number}%`;
  height: number;
  radius?: number;
  color?: string;
  delay?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const v = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(v, { toValue: 1, duration: 650, delay, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
        Animated.timing(v, { toValue: 0, duration: 650, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <Animated.View
      style={[
        { width, height, borderRadius: radius, backgroundColor: color },
        { opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.45, 1] }) },
        style,
      ]}
    />
  );
}

/** Narx kartasidagi qatorlar (logo · nom · narx) uchun skeleton */
export function RateRowsSkeleton({ rows = 5, logoSize = 26 }: { rows?: number; logoSize?: number }) {
  return (
    <>
      {Array.from({ length: rows }).map((_, i) => (
        <View
          key={i}
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Skeleton width={logoSize} height={logoSize} radius={logoSize / 3.5} delay={i * 80} />
            <Skeleton width={52} height={11} delay={i * 80} />
          </View>
          <Skeleton width={64} height={11} color="rgba(255,204,0,0.32)" delay={i * 80} />
        </View>
      ))}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* ScanBar: "skanerlash" chizig'i — spinner o'rniga                     */
/* ------------------------------------------------------------------ */

export function ScanBar({
  width = 132,
  height = 4,
  color = "#FFCC00",
  trackColor = "rgba(255,204,0,0.18)",
}: {
  width?: number;
  height?: number;
  color?: string;
  trackColor?: string;
}) {
  const v = useRef(new Animated.Value(0)).current;
  const barW = Math.round(width * 0.38);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(v, { toValue: 1, duration: 1100, easing: Easing.inOut(Easing.cubic), useNativeDriver: true })
    );
    loop.start();
    return () => loop.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <View
      style={{ width, height, borderRadius: height, backgroundColor: trackColor, overflow: "hidden" }}
    >
      <Animated.View
        style={{
          width: barW,
          height,
          borderRadius: height,
          backgroundColor: color,
          transform: [{ translateX: v.interpolate({ inputRange: [0, 1], outputRange: [-barW, width] }) }],
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  rootDialog: { flex: 1, justifyContent: "center", padding: 20 },
  rootSheet: { flex: 1, justifyContent: "flex-end" },
  rootDrawer: { flex: 1, flexDirection: "row", alignItems: "stretch" },
});
