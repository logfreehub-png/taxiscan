"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPatch } from "@/lib/api/client";
import { Spinner } from "@/components/ui/Spinner";
import { Info, Gift, AlertTriangle } from "lucide-react";

interface TrialSettings {
  free_trial_days: number;
  trial_users: number;
  updated_at: string;
}

const MAX_DAYS = 365;
const PRESETS = [0, 1, 3, 7, 14, 30];

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("uz-UZ", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/** Yangi ro'yxatdan o'tgan foydalanuvchiga beriladigan tekin sinov muddati. */
export default function AdminTrialPage() {
  const [data, setData] = useState<TrialSettings | null>(null);
  const [days, setDays] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const apply = (r: TrialSettings) => {
    setData(r);
    setDays(String(r.free_trial_days));
  };

  useEffect(() => {
    apiGet<TrialSettings>("/admin/trial/")
      .then(apply)
      .catch(() => setError("Sozlamani yuklab bo'lmadi"))
      .finally(() => setLoading(false));
  }, []);

  const parsed = /^\d+$/.test(days.trim()) ? parseInt(days.trim(), 10) : NaN;
  const valid = !Number.isNaN(parsed) && parsed >= 0 && parsed <= MAX_DAYS;
  const dirty = valid && parsed !== data?.free_trial_days;

  const save = async () => {
    if (!valid) {
      setError(`Kunlar soni 0 dan ${MAX_DAYS} gacha butun son bo'lsin`);
      return;
    }
    if (
      !window.confirm(
        parsed === 0
          ? "Tekin sinov o'chirilsinmi?\n\nEndi ro'yxatdan o'tganlarga tekin muddat berilmaydi."
          : `Yangi foydalanuvchilarga ${parsed} kunlik tekin sinov berilsinmi?\n\nFaqat bundan keyin ro'yxatdan o'tganlarga ta'sir qiladi.`
      )
    )
      return;
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      apply(await apiPatch<TrialSettings>("/admin/trial/", { free_trial_days: parsed }));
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

  const current = data?.free_trial_days ?? 0;

  return (
    <div className="space-y-4 max-w-2xl">
      <div>
        <h1 className="text-2xl font-extrabold text-ink">Tekin sinov</h1>
        <p className="text-sm text-ink-muted mt-1">
          Yangi ro&apos;yxatdan o&apos;tgan foydalanuvchilarga beriladigan bepul muddat
        </p>
      </div>

      <div className="card p-4 flex gap-3 text-sm text-ink-muted">
        <Info size={18} className="text-brand-700 shrink-0 mt-0.5" />
        <p>
          Foydalanuvchi ro&apos;yxatdan o&apos;tganda unga shu kunlar davomida obuna tekin beriladi.
          O&apos;zgarish faqat <b>bundan keyin</b> ro&apos;yxatdan o&apos;tganlarga ta&apos;sir qiladi —
          hozirgi foydalanuvchilarning muddati o&apos;zgarmaydi. Alohida foydalanuvchiga qo&apos;shimcha
          kun berish uchun &quot;Yo&apos;lovchilar&quot; → foydalanuvchi → &quot;Tekin obuna berish&quot;.
        </p>
      </div>

      <div className="card p-4 flex items-center gap-3">
        <Gift size={20} className={current > 0 ? "text-green-600" : "text-ink-muted"} />
        <div className="flex-1 min-w-0">
          <div className="text-sm font-bold text-ink">
            {current > 0 ? `Hozir: ${current} kun tekin` : "O'chiq — tekin muddat berilmaydi"}
          </div>
          <div className="text-[11px] text-ink-muted">
            Sinov muddatidagi foydalanuvchilar: {data?.trial_users ?? 0} ta
            {data?.updated_at ? ` · Oxirgi o'zgarish: ${fmtTime(data.updated_at)}` : ""}
          </div>
        </div>
        <span
          className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full ${
            current > 0 ? "bg-green-100 text-green-700" : "bg-ink-line text-ink-muted"
          }`}
        >
          {current > 0 ? `${current} kun` : "O'chiq"}
        </span>
      </div>

      <div className="card p-4 space-y-4">
        <label className="block">
          <span className="text-sm font-bold text-ink">Tekin kunlar soni</span>
          <input
            value={days}
            onChange={(e) => {
              setDays(e.target.value.replace(/[^\d]/g, ""));
              setSaved(false);
              setError(null);
            }}
            inputMode="numeric"
            placeholder="masalan 7"
            className="input mt-1 w-full"
          />
          <span className="text-[11px] text-ink-muted">0 — tekin muddat yo&apos;q, ko&apos;pi bilan {MAX_DAYS}</span>
        </label>

        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p}
              onClick={() => {
                setDays(String(p));
                setSaved(false);
                setError(null);
              }}
              className={`text-xs font-bold px-3 py-1.5 rounded-full border transition ${
                parsed === p ? "bg-brand-500 border-brand-500 text-ink" : "border-ink-line text-ink-muted"
              }`}
            >
              {p === 0 ? "O'chirish" : `${p} kun`}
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
