"use client";

import { useEffect, useState } from "react";
import { apiGet, apiPatch } from "@/lib/api/client";
import { Spinner } from "@/components/ui/Spinner";
import { MapPinOff, MapPin, Info } from "lucide-react";

interface Province {
  slug: string;
  name: string;
  is_open: boolean;
  closed_message: string;
  updated_at: string;
}

const fmtTime = (iso: string) =>
  new Date(iso).toLocaleString("uz-UZ", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

export default function AdminProvincesPage() {
  const [items, setItems] = useState<Province[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    apiGet<{ results: Province[] }>("/admin/provinces/")
      .then((r) => setItems(r.results || []))
      .catch(() => setError("Ro'yxatni yuklab bo'lmadi"))
      .finally(() => setLoading(false));
  }, []);

  const toggle = async (p: Province) => {
    const next = !p.is_open;
    if (
      !next &&
      !window.confirm(
        `${p.name} yopilsinmi?\n\nShu hududdagi foydalanuvchilar ilovadan foydalana olmaydi va quyidagi xabarni ko'radi:\n"${p.closed_message}"`
      )
    )
      return;
    setSaving(p.slug);
    setError(null);
    try {
      const upd = await apiPatch<Province>(`/admin/provinces/${p.slug}/`, { is_open: next });
      setItems((xs) => xs.map((x) => (x.slug === p.slug ? upd : x)));
    } catch {
      setError(`${p.name}: saqlab bo'lmadi, qayta urinib ko'ring`);
    } finally {
      setSaving(null);
    }
  };

  if (loading) {
    return (
      <div className="card p-8 flex justify-center">
        <Spinner size={24} />
      </div>
    );
  }

  const openCount = items.filter((p) => p.is_open).length;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold text-ink">Viloyatlar</h1>
        <p className="text-sm text-ink-muted mt-1">
          TaxiScan qaysi hududlarda ishlashini boshqaring · {openCount} ochiq, {items.length - openCount} yopiq
        </p>
      </div>

      <div className="card p-4 flex gap-3 text-sm text-ink-muted">
        <Info size={18} className="text-brand-700 shrink-0 mt-0.5" />
        <p>
          Viloyat yopilsa, foydalanuvchi joylashuvi shu hududda bo'lganda ilova ishlamaydi va
          &quot;tez kunlarda qo&apos;shiladi&quot; xabari chiqadi. Narx so&apos;rovlari ham
          rad etiladi. O&apos;zgarish taxminan 30 soniya ichida hamma joyda kuchga kiradi.
        </p>
      </div>

      {error && <div className="card p-3 text-sm text-red-600">{error}</div>}

      <div className="card divide-y divide-ink-line">
        {items.map((p) => (
          <div key={p.slug} className="flex items-center gap-3 px-4 py-3">
            {p.is_open ? (
              <MapPin size={18} className="text-green-600 shrink-0" />
            ) : (
              <MapPinOff size={18} className="text-red-500 shrink-0" />
            )}
            <div className="flex-1 min-w-0">
              <div className="text-sm font-bold text-ink truncate">{p.name}</div>
              <div className="text-[11px] text-ink-muted">
                {p.is_open ? "Ochiq — ilova ishlaydi" : "Yopiq — tez kunlarda qo'shiladi"} · {fmtTime(p.updated_at)}
              </div>
            </div>
            <span
              className={`text-[11px] font-extrabold px-2 py-0.5 rounded-full ${
                p.is_open ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"
              }`}
            >
              {p.is_open ? "Ochiq" : "Yopiq"}
            </span>
            <button
              onClick={() => toggle(p)}
              disabled={saving === p.slug}
              role="switch"
              aria-checked={p.is_open}
              aria-label={`${p.name}: ${p.is_open ? "yopish" : "ochish"}`}
              className={`relative w-12 h-6 rounded-full transition disabled:opacity-50 shrink-0 ${
                p.is_open ? "bg-green-500" : "bg-ink-line"
              }`}
            >
              <span
                className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${
                  p.is_open ? "left-6" : "left-0.5"
                }`}
              />
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
