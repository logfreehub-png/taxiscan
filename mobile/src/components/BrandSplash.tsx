import React, { useEffect, useRef, useState } from "react";
import { Animated, Easing, Image, StyleSheet, Text } from "react-native";
import { useTheme } from "@/theme";
import { EASE_IN, EASE_OUT, ScanBar } from "@/components/ui/motion";

const LOGO = require("@/assets/logo.png");

/**
 * TaxiScan ochilish ekrani: logotip prujina bilan kattalashib chiqadi va
 * sekin "nafas oladi", nom pastdan ko'tariladi, tagida skanerlash chizig'i
 * yuguradi. Hammasi native driver'da — JS band bo'lsa ham qotmaydi.
 */
export function BrandSplash({ subtitle }: { subtitle?: string }) {
  const { colors } = useTheme();
  const logoIn = useRef(new Animated.Value(0)).current;
  const textIn = useRef(new Animated.Value(0)).current;
  const breathe = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.spring(logoIn, { toValue: 1, friction: 6, tension: 70, useNativeDriver: true }),
      Animated.timing(textIn, { toValue: 1, duration: 420, delay: 180, easing: EASE_OUT, useNativeDriver: true }),
    ]).start();
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breathe, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
        Animated.timing(breathe, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ])
    );
    const t = setTimeout(() => loop.start(), 600);
    return () => {
      clearTimeout(t);
      loop.stop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const logoScale = Animated.multiply(
    logoIn.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1] }),
    breathe.interpolate({ inputRange: [0, 1], outputRange: [1, 1.06] })
  );
  const textStyle = {
    opacity: textIn,
    transform: [{ translateY: textIn.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }],
  };

  return (
    <>
      <Animated.View style={{ opacity: logoIn, transform: [{ scale: logoScale }] }}>
        <Image source={LOGO} style={styles.logo} resizeMode="contain" />
      </Animated.View>
      <Animated.View style={[{ alignItems: "center" }, textStyle]}>
        <Text style={[styles.title, { color: colors.ink }]}>
          Taxi<Text style={{ color: colors.brandDark }}>Scan</Text>
        </Text>
        <Animated.View style={{ marginTop: 18 }}>
          <ScanBar />
        </Animated.View>
        {subtitle ? <Text style={[styles.sub, { color: colors.inkMuted }]}>{subtitle}</Text> : null}
      </Animated.View>
    </>
  );
}

/**
 * Ekran ustidagi ochilish qatlami. `visible` false bo'lganda darhol yo'qolmaydi —
 * biroz kattalashib xiralashadi va ostidagi ekran silliq ko'rinadi.
 */
export function BrandSplashOverlay({ visible, subtitle }: { visible: boolean; subtitle?: string }) {
  const { colors } = useTheme();
  const out = useRef(new Animated.Value(0)).current;
  const [mounted, setMounted] = useState(visible);

  useEffect(() => {
    if (visible) {
      out.setValue(0);
      setMounted(true);
      return;
    }
    Animated.timing(out, { toValue: 1, duration: 380, easing: EASE_IN, useNativeDriver: true }).start(
      ({ finished }) => finished && setMounted(false)
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  if (!mounted) return null;

  return (
    <Animated.View
      pointerEvents={visible ? "auto" : "none"}
      style={[
        styles.overlay,
        {
          backgroundColor: colors.bg,
          opacity: out.interpolate({ inputRange: [0, 1], outputRange: [1, 0] }),
          transform: [{ scale: out.interpolate({ inputRange: [0, 1], outputRange: [1, 1.08] }) }],
        },
      ]}
    >
      <BrandSplash subtitle={subtitle} />
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 100,
    alignItems: "center",
    justifyContent: "center",
  },
  logo: { width: 84, height: 84, borderRadius: 20 },
  title: { fontSize: 28, fontWeight: "900", marginTop: 14, letterSpacing: 0.3 },
  sub: { fontSize: 14, fontWeight: "600", marginTop: 14 },
});
