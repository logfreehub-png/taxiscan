"use client";

import { useState } from "react";
import { apiPost } from "@/lib/api/client";
import { AlertTriangle, X } from "lucide-react";

type Role = "passenger" | "driver";

/** Admin foydalanuvchini o'zi ro'yxatdan o'tkazadi — Telegram tasdiqlash yo'q. */
export function CreateUserForm({
  role,
  onClose,
  onCreated,
}: {
  role: Role;
  onClose: () => void;
  onCreated: (phone: string) => void;
}) {
  const [phone, setPhone] = useState("+998");
  const [password, setPassword] = useState("");
  const [firstName, setFirstName] = useState("");
  const [lastName, setLastName] = useState("");
  const [userRole, setUserRole] = useState<Role>(role);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 6) {
      setError("Parol kamida 6 ta belgi bo'lsin");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const r = await apiPost<{ phone: string }>("/admin/users/create/", {
        phone,
        password,
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        role: userRole,
      });
      onCreated(r.phone);
    } catch (err: any) {
      const d = err?.data;
      setError(
        d?.phone?.[0] || d?.password?.[0] || d?.role?.[0] || d?.detail || err?.message ||
          "Ro'yxatdan o'tkazib bo'lmadi"
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="p-4 border-b border-ink-line bg-ink-bg/50 space-y-3">
      <div className="flex items-center">
        <h3 className="font-bold text-ink text-sm">Yangi foydalanuvchini ro&apos;yxatdan o&apos;tkazish</h3>
        <button type="button" onClick={onClose} className="ml-auto text-ink-muted hover:text-ink">
          <X size={18} />
        </button>
      </div>
      <p className="text-[11px] text-ink-muted">
        Telegram tasdiqlash so&apos;ralmaydi. Foydalanuvchi shu telefon va parol bilan ilovaga kiradi,
        unga tekin sinov muddati beriladi.
      </p>
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="block">
          <span className="label">Telefon *</span>
          <input
            className="input mt-1 w-full"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            placeholder="+998901234567"
            inputMode="tel"
            required
          />
        </label>
        <label className="block">
          <span className="label">Parol * (kamida 6 belgi)</span>
          <input
            className="input mt-1 w-full"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type="text"
            autoComplete="new-password"
            required
          />
        </label>
        <label className="block">
          <span className="label">Ism</span>
          <input className="input mt-1 w-full" value={firstName} onChange={(e) => setFirstName(e.target.value)} />
        </label>
        <label className="block">
          <span className="label">Familiya</span>
          <input className="input mt-1 w-full" value={lastName} onChange={(e) => setLastName(e.target.value)} />
        </label>
        <label className="block">
          <span className="label">Turi</span>
          <select
            className="input mt-1 w-full"
            value={userRole}
            onChange={(e) => setUserRole(e.target.value as Role)}
          >
            <option value="passenger">Yo&apos;lovchi</option>
            <option value="driver">Haydovchi</option>
          </select>
        </label>
      </div>
      {error && (
        <div className="flex items-center gap-2 text-sm text-red-600">
          <AlertTriangle size={16} /> {error}
        </div>
      )}
      <div className="flex gap-2">
        <button type="submit" disabled={saving} className="btn-primary disabled:opacity-50">
          {saving ? "Saqlanmoqda..." : "Ro'yxatdan o'tkazish"}
        </button>
        <button type="button" onClick={onClose} className="btn-ghost">
          Bekor qilish
        </button>
      </div>
    </form>
  );
}
