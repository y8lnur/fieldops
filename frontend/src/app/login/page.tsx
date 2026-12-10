"use client";

import { FormEvent, Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Loader2, Lock, Mail } from "lucide-react";
import { KkTranslator, LangSwitch } from "@/lib/lang";
import { useAuth } from "@/lib/auth";
import { ApiError } from "@/lib/api";

function LoginForm() {
  const { login, refresh } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const next = params.get("next");

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const u = await login(email, password);
      // Promoter роль → личная страница; остальные → /app (или ?next=)
      const target =
        u?.role === "promoter"
          ? "/promoter/feed"
          : next || "/app";
      router.replace(target);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError("Неверный логин или пароль");
      } else {
        setError("Не удалось войти. Попробуйте позже.");
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={onSubmit}
      className="w-full max-w-sm rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-8 space-y-6 shadow-2xl shadow-black/40"
    >
      <div>
        <div className="inline-flex items-center gap-2 mb-4">
          <div className="w-8 h-8 rounded-lg bg-indigo-500 text-white flex items-center justify-center text-sm font-bold">
            F
          </div>
          <span className="text-sm font-semibold tracking-tight text-[var(--text)]">
            FieldOps
          </span>
        </div>
        <h1 className="text-xl font-semibold tracking-tight text-[var(--text)]">
          Вход в платформу
        </h1>
        <p className="text-sm text-[var(--text-subtle)] mt-1">
          Введите email или телефон и пароль чтобы продолжить
        </p>
        <LangSwitch className="mt-3" />
        <KkTranslator />
      </div>

      <div className="space-y-3">
        <Field
          label="Email или телефон"
          icon={<Mail size={16} className="text-[var(--text-subtle)]" />}
        >
          <input
            type="text"
            autoComplete="username"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="block w-full bg-transparent text-sm text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:outline-none"
            placeholder="you@company.com или 77001234567"
          />
        </Field>
        <Field label="Пароль" icon={<Lock size={16} className="text-[var(--text-subtle)]" />}>
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="block w-full bg-transparent text-sm text-[var(--text)] placeholder:text-[var(--text-subtle)] focus:outline-none"
            placeholder="••••••••"
          />
        </Field>
      </div>

      {error && (
        <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
          {error}
        </p>
      )}

      <button
        type="submit"
        disabled={busy}
        className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2.5 disabled:opacity-60 disabled:cursor-not-allowed transition shadow-sm"
      >
        {busy && <Loader2 size={14} className="animate-spin" />}
        {busy ? "Входим..." : "Войти"}
      </button>
    </form>
  );
}

function Field({
  label,
  icon,
  children,
}: {
  label: string;
  icon?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-[var(--text-muted)] mb-1">
        {label}
      </span>
      <span className="flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-3 py-2 focus-within:border-indigo-500 focus-within:ring-2 focus-within:ring-indigo-500/20 transition">
        {icon}
        {children}
      </span>
    </label>
  );
}

export default function LoginPage() {
  return (
    <div className="flex flex-1 items-center justify-center p-6">
      <Suspense
        fallback={<div className="text-sm text-[var(--text-subtle)]">Loading...</div>}
      >
        <LoginForm />
      </Suspense>
    </div>
  );
}
