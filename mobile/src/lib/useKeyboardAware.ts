import { useEffect, useRef, useState } from "react";
import {
  Dimensions,
  Keyboard,
  NativeScrollEvent,
  NativeSyntheticEvent,
  Platform,
  ScrollView,
  StatusBar,
  TextInput,
} from "react-native";

/**
 * Android edge-to-edge rejimida asosiy oyna klaviatura chiqqanda kichraymaydi,
 * shuning uchun pastdagi inputlar klaviatura ostida qolib ketadi.
 * Bu hook ScrollView'ga klaviatura balandligicha pastki joy qo'shadi va
 * fokusdagi inputni ko'rinadigan joyga scroll qiladi. Native kutubxona kerak emas.
 */
const GAP = 24;

export function useKeyboardAware() {
  const scrollRef = useRef<ScrollView>(null);
  const offset = useRef(0);
  const [kbHeight, setKbHeight] = useState(0);

  useEffect(() => {
    const showEvt = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hideEvt = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";

    let timers: ReturnType<typeof setTimeout>[] = [];
    const reveal = (kbTop: number) => {
      const input = TextInput.State.currentlyFocusedInput?.() as any;
      if (!input || typeof input.measureInWindow !== "function") return;
      input.measureInWindow((_x: number, y: number, _w: number, h: number) => {
        const bottom = y + h + GAP;
        if (bottom > kbTop) {
          scrollRef.current?.scrollTo({ y: offset.current + (bottom - kbTop), animated: true });
        } else if (y < GAP) {
          scrollRef.current?.scrollTo({ y: Math.max(0, offset.current + y - GAP * 3), animated: true });
        }
      });
    };

    const show = Keyboard.addListener(showEvt, (e) => {
      const h = e.endCoordinates?.height ?? 0;
      setKbHeight(h);
      const sy = e.endCoordinates?.screenY;
      // Android'da measureInWindow status bar ostidan sanaydi, keyboard screenY esa
      // ekran tepasidan — bir xil koordinataga keltiramiz
      const sbar = Platform.OS === "android" ? StatusBar.currentHeight ?? 0 : 0;
      const kbTop = (sy && sy > 0 ? sy : Dimensions.get("window").height - h) - sbar;
      // pastki padding layoutga tushgach scroll qilamiz (aks holda scroll chegarasi
      // hali eski bo'ladi); ikkinchi urinish kech chizilgan holat uchun
      timers.forEach(clearTimeout);
      timers = [setTimeout(() => reveal(kbTop), 80), setTimeout(() => reveal(kbTop), 320)];
    });
    const hide = Keyboard.addListener(hideEvt, () => setKbHeight(0));
    return () => {
      timers.forEach(clearTimeout);
      show.remove();
      hide.remove();
    };
  }, []);

  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y;
  };

  return { scrollRef, onScroll, kbHeight, scrollEventThrottle: 16 as const };
}
