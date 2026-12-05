"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPatch } from "@/lib/api/client";
import { Spinner } from "@/components/ui/Spinner";
import { Info, Smartphone, AlertTriangle } from "lucide-react";

interface AppVersionSettings {
  android_min_version: string;
  ios_min_version: string;
  update_message: string;
  updated_at: string;
}

const VERSION_RX = /^\d+(\.\d+){0,3}$/;

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("uz-UZ", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * Majburiy yangilash. Ilova (2.1.0 va undan yangi) har ochilganda minimal versiyani
 * so'raydi; o'z versiyasi undan past bo'lsa — yopib bo'lmaydigan "Yangilash" oynasi
 * chiqadi va Play Market'ga olib boradi. Mobil ilovani qayta build qilish shart emas.
 */
export default function AdminAppVersionPage() {
  const [data, setData] = useState<AppVersionSettings | null>(null);
  const [android, setAndroid] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const apply = (r: AppVersionSettings) => {
    setData(r);
    setAndroid(r.android_min_version || "");
    setMessage(r.update_message || "");
  };

  useEffect(() => {
    apiGet<AppVersionSettings>("/admin/app-version/")
      .then(apply)
      .catch(() => setError("Sozlamalarni yuklab bo'lmadi"))
      .finally(() => setLoading(false));
  }, []);

  const save = async (nextAndroid: string) => {
    const v = nextAndroid.trim();
    if (v && !VERSION_RX.test(v)) {
      setError("Versiya 2.1.1 ko'rinishida bo'lsin");
      return;
    }
    const prev = data?.android_min_version || "";
    if (v && v !== prev) {
      const ok = window.confirm(
        `Minimal versiya ${v} qilinsinmi?\n\n` +
          `${v} dan eski ilovalarda yopib bo'lmaydigan "Yangilash" oynasi chiqadi — ` +
          `foydalanuvchi yangilamaguncha ilovadan foydalana olmaydi.\n\n` +
          `Faqat ${v} Play Market'da hammaga ko'rina boshlagandan keyin yoqing.`
      );
      if (!ok) return;
    }
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const r = await apiPatch<AppVersionSettings>("/admin/app-version/", {
        android_min_version: v,
        update_message: message.trim(),
      });
      apply(r);
      setSaved(true);
    } catch (e: any) {
      setError(e?.message || "Saqlab bo'lmadi, qayta urinib ko'ring");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="card p-8 flex justify-center">
        <Spinner size={24} />
      </div>
    );
  }

  const active = !!data?.android_min_version;
  const dirty =
    android.trim() !== (data?.android_min_version || "") ||
    message.trim() !== (data?.update_message || "");

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h1 className="text-2xl font-extrabold text-ink">Ilova versiyasi</h1>
        <p className="text-sm text-ink-muted mt-1">
          Yangi versiya chiqqanda foydalanuvchilarga yangilash oynasini ko&apos;rsatish
        </p>
      </div>

      <div className="card p-4 flex gap-3 text-sm text-ink-muted">
        <Info size={18} className="text-brand-700 shrink-0 mt-0.5" />
        <div className="space-y-1">
          <p>
            Ilova versiyasi shu yerdagi <b>minimal versiyadan past</b> bo&apos;lsa, ilova ochilganda
            &quot;Yangilash&quot; oynasi chiqadi va tugma Play Market&apos;ga olib boradi. Oynani
            yopib bo&apos;lmaydi.
          </p>
          <p>
            Tartib: yangi versiya Play Market&apos;da hammaga ko&apos;rina boshlagach, uning
            raqamini (masalan <b>2.1.1</b>) shu yerga yozing. Bo&apos;sh qoldirilsa — tekshiruv
            o&apos;chiq. Faqat 2.1.0 va undan yangi ilovalarda ishlaydi.
          </p>
        </div>
      </div>

      <div className="card p-4 flex items-center gap-3">
        <Smartphone size={20} className={active ? "text-green-600" : "text-ink-muted"} />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-bold text-ink">
            {active ? `Yoqilgan — ${data?.android_min_version} dan eski ilovalar yangilanadi` : "O'chiq — hech kimga oyna chiqmaydi"}
          </div>
          {data?.updated_at && (
            <div className="text-[11px] text-ink-muted">Oxirgi o&apos;zgarish: {fmtTime(data.updated_at)}</div>
          )}
        </div>
        <span
          className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full ${
            active ? "bg-green-100 text-green-700" : "bg-ink-line text-ink-muted"
          }`}
        >
          {active ? "Yoqilgan" : "O'chiq"}
        </span>
      </div>

      <div className="card p-4 space-y-4">
        <label className="block">
          <span className="text-sm font-bold text-ink">Android: minimal versiya</span>
          <input
            value={android}
            onChange={(e) => {
              setAndroid(e.target.value);
              setSaved(false);
            }}
            placeholder="masalan 2.1.1"
            inputMode="decimal"
            className="input mt-1 w-full"
          />
        </label>

        <label className="block">
          <span className="text-sm font-bold text-ink">Yangilash oynasi matni (ixtiyoriy)</span>
          <textarea
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              setSaved(false);
            }}
            maxLength={300}
            rows={3}
            placeholder="Bo'sh bo'lsa standart matn chiqadi"
            className="input mt-1 w-full"
          />
          <span className="text-[11px] text-ink-muted">{message.length}/300</span>
        </label>

        {error && (
          <div className="flex items-center gap-2 text-sm text-red-600">
            <AlertTriangle size={16} /> {error}
          </div>
        )}
        {saved && !dirty && <div className="text-sm text-green-600">Saqlandi</div>}

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => save(android)}
            disabled={saving || !dirty}
            className="btn-primary disabled:opacity-50"
          >
            {saving ? "Saqlanmoqda..." : "Saqlash"}
          </button>
          {active && (
            <button
              onClick={() => {
                setAndroid("");
                save("");
              }}
              disabled={saving}
              className="btn-ghost disabled:opacity-50"
            >
              Tekshiruvni o&apos;chirish
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
