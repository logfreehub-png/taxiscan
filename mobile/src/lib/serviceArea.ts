import { create } from "zustand";
import { apiGet } from "@/lib/api/client";

/**
 * Admin yopgan viloyat (backend: Province.is_open=false).
 * closed != null bo'lsa ilova o'rniga "tez kunlarda qo'shiladi" ekrani chiqadi.
 * Faqat telefonning GPS joylashuvi bo'yicha — xaritada tanlangan A/B nuqta bo'yicha
 * emas (ESKI: yopiq viloyatga surilgan pin narx so'rovida 403 olib ilovani yopardi).
 */
export type ClosedArea = {
  province: { slug: string; name: string } | null;
  message: string;
};

type State = {
  closed: ClosedArea | null;
  setClosed: (c: ClosedArea | null) => void;
};

export const useServiceArea = create<State>((set) => ({
  closed: null,
  setClosed: (closed) => set({ closed }),
}));

type AreaResponse = {
  available: boolean;
  province: { slug: string; name: string } | null;
  message: string;
};

/** Joylashuv bo'yicha holatni yangilaydi. Tarmoq xatosida holat o'zgarmaydi. */
export async function checkServiceArea(lat: number, lng: number): Promise<boolean | null> {
  try {
    const r = await apiGet<AreaResponse>(
      `/taxi/service-area/?lat=${lat.toFixed(5)}&lng=${lng.toFixed(5)}`,
      { auth: false, timeoutMs: 10_000 }
    );
    useServiceArea
      .getState()
      .setClosed(r.available ? null : { province: r.province, message: r.message });
    return r.available;
  } catch {
    return null;
  }
}
