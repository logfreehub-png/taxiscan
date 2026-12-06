"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPatch } from "@/lib/api/client";
import { Spinner } from "@/components/ui/Spinner";
import { Info, Timer, AlertTriangle } from "lucide-react";

interface LivePriceSettings {
  live_price_memory_seconds: number;
  max_seconds: number;
  updated_at?: string;
}

const PRESETS = [
  { v: 0, label: "Har safar yangi" },
  { v: 60, label: "1 daqiqa" },
  { v: 180, label: "3 daqiqa" },
  { v: 300, label: "5 daqiqa" },
  { v: 600, label: "10 daqiqa" },
];

const human = (s: number) =>
  s === 0 ? "eslab qolinmaydi" : s % 60 === 0 ? `${s / 60} daqiqa` : `${s} soniya`;

/** Yandex / Uklon / WB real narxini qancha vaqt eslab qolish (qayta so'rovda). */
export default function AdminLivePricePage() {
  const [data, setData] = useState<LivePriceSettings | null>(null);
  const [value, setValue] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const apply = (r: LivePriceSettings) => {
    setData(r);
    setValue(String(r.live_price_memory_seconds));
  };

  useEffect(() => {
    apiGet<LivePriceSettings>("/admin/live-price/")
      .then(apply)
      .catch(() => setError("Sozlamani yuklab bo'lmadi"))
      .finally(() => setLoading(false));
  }, []);

  const max = data?.max_seconds ?? 3600;
  const parsed = /^\d+$/.test(value.trim()) ? parseInt(value.trim(), 10) : NaN;
  const valid = !Number.isNaN(parsed) && parsed >= 0 && parsed <= max;
  const dirty = valid && parsed !== data?.live_price_memory_seconds;

  const save = async () => {
    if (!valid) {
      setError(`Soniya 0 dan ${max} gacha butun son bo'lsin`);
      return;
    }
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      apply(await apiPatch<LivePriceSettings>("/admin/live-price/", { live_price_memory_seconds: parsed }));
      setSaved(true);
    } catch (e: any) {
      setError(e?.data?.live_price_memory_seconds?.[0] || e?.message || "Saqlab bo'lmadi");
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

  const current = data?.live_price_memory_seconds ?? 0;

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h1 className="text-2xl font-extrabold text-ink">Real narx</h1>
        <p className="text-sm text-ink-muted mt-1">
          Yandex, Uklon, WB narxini qayta so&apos;raganda eskisini berish yoki yangisini olish
        </p>
      </div>

      <div className="card p-4 flex gap-3 text-sm text-ink-muted">
        <Info size={18} className="text-brand-700 shrink-0 mt-0.5" />
        <p>
          <b>0</b> — foydalanuvchi narxni qayta so&apos;rasa, har safar telefonlardan <b>yangi narx</b>{" "}
          olinadi. Boshqa qiymat — shu vaqt ichida qayta so&apos;ralsa, avval olingan narx ko&apos;rsatiladi.
          Bitta ekranda narx kutilayotgan paytdagi so&apos;rovlar baribir bitta so&apos;rov hisoblanadi.
        </p>
      </div>

      <div className="card p-4 flex items-center gap-3">
        <Timer size={20} className={current > 0 ? "text-amber-600" : "text-green-600"} />
        <div className="flex-1 text-sm font-bold text-ink">
          {current > 0 ? `Hozir: narx ${human(current)} eslab qolinadi` : "Hozir: har safar yangi narx olinadi"}
        </div>
      </div>

      <div className="card p-4 space-y-4">
        <label className="block">
          <span className="text-sm font-bold text-ink">Eslab qolish vaqti (soniya)</span>
          <input
            value={value}
            onChange={(e) => {
              setValue(e.target.value.replace(/[^\d]/g, ""));
              setSaved(false);
              setError(null);
            }}
            inputMode="numeric"
            className="input mt-1 w-full"
          />
          <span className="text-[11px] text-ink-muted">0 — eslab qolinmaydi, ko&apos;pi bilan {max}</span>
        </label>

        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.v}
              onClick={() => {
                setValue(String(p.v));
                setSaved(false);
                setError(null);
              }}
              className={`text-xs font-bold px-3 py-1.5 rounded-full border transition ${
                parsed === p.v ? "bg-brand-500 border-brand-500 text-ink" : "border-ink-line text-ink-muted"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        {error && (
          <div className="flex items-center gap-2 text-sm text-red-600">
            <AlertTriangle size={16} /> {error}
          </div>
        )}
        {saved && !dirty && <div className="text-sm text-green-600">Saqlandi</div>}

        <button onClick={save} disabled={saving || !dirty} className="btn-primary disabled:opacity-50">
          {saving ? "Saqlanmoqda..." : "Saqlash"}
        </button>
      </div>
    </div>
  );
}
