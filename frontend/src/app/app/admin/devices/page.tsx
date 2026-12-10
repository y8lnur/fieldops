"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Download,
  Loader2,
  RefreshCw,
  Upload,
  Wand2,
} from "lucide-react";
import { api, ApiError, API_URL } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import MissingDevicesPanel from "./MissingDevicesPanel";
import MissingShopsPanel from "./MissingShopsPanel";
import StoreSoPanel from "./StoreSoPanel";

type MappingMeta = {
  name: string;
  filename: string;
  exists: boolean;
  size_bytes: number | null;
  modified_at: string | null;
};
type MappingsOut = { mappings_dir: string; items: MappingMeta[] };

type ReseedStatus = {
  running: boolean;
  started_at: string | null;
  finished_at: string | null;
  error: string | null;
  log_tail: string | null;
};

const fmtBytes = (b: number | null) =>
  b == null ? "—" : `${(b / 1024).toFixed(1)} KB`;
const fmtTs = (iso: string | null) => {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ru-RU");
  } catch {
    return iso;
  }
};
export default function DevicesAdminPage() {
  const { user } = useAuth();
  const [mappings, setMappings] = useState<MappingsOut | null>(null);
  const [reseed, setReseed] = useState<ReseedStatus | null>(null);
  const [storeSo, setStoreSo] = useState<ReseedStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [triggering, setTriggering] = useState(false);
  const [triggeringStoreSo, setTriggeringStoreSo] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const storeSoPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [mp, rs, sso] = await Promise.all([
        api<MappingsOut>("/api/admin/devices/mappings"),
        api<ReseedStatus>("/api/admin/devices/reseed-status"),
        api<ReseedStatus>("/api/admin/devices/reseed-store-so-status"),
      ]);
      setMappings(mp);
      setReseed(rs);
      setStoreSo(sso);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll reseed-status пока выполняется
  useEffect(() => {
    if (reseed?.running) {
      if (pollRef.current) clearInterval(pollRef.current);
      pollRef.current = setInterval(async () => {
        try {
          const rs = await api<ReseedStatus>(
            "/api/admin/devices/reseed-status",
          );
          setReseed(rs);
          if (!rs.running) {
            if (pollRef.current) clearInterval(pollRef.current);
            pollRef.current = null;
            // Перезагрузить остальные данные
            void load();
          }
        } catch {
          // ignore
        }
      }, 2000);
    }
    return () => {
      if (pollRef.current) {
        clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [reseed?.running, load]);

  // Poll reseed-store-so-status пока выполняется
  useEffect(() => {
    if (storeSo?.running) {
      if (storeSoPollRef.current) clearInterval(storeSoPollRef.current);
      storeSoPollRef.current = setInterval(async () => {
        try {
          const sso = await api<ReseedStatus>(
            "/api/admin/devices/reseed-store-so-status",
          );
          setStoreSo(sso);
          if (!sso.running) {
            if (storeSoPollRef.current) clearInterval(storeSoPollRef.current);
            storeSoPollRef.current = null;
            void load();
          }
        } catch {
          // ignore
        }
      }, 2000);
    }
    return () => {
      if (storeSoPollRef.current) {
        clearInterval(storeSoPollRef.current);
        storeSoPollRef.current = null;
      }
    };
  }, [storeSo?.running, load]);

  const onUpload = useCallback(
    async (name: string, file: File) => {
      setUploading(name);
      setError(null);
      setNotice(null);
      try {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch(
          `${API_URL}/api/admin/devices/mappings/${name}/upload`,
          { method: "POST", body: fd, credentials: "include" },
        );
        if (!res.ok) {
          const txt = await res.text();
          throw new Error(`HTTP ${res.status}: ${txt}`);
        }
        const out = (await res.json()) as { reseeded?: boolean; reseed_log?: string | null };
        setNotice(
          out.reseeded
            ? `${name}.xlsx заменён и сразу применён — «Пересеять dims» жать не нужно. ${out.reseed_log ?? ""}`
            : `${name}.xlsx заменён.`,
        );
        await load();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setUploading(null);
      }
    },
    [load],
  );

  const onReseed = useCallback(async () => {
    if (
      !window.confirm(
        "Запустить пересеяние dim_devices/dim_shops из xlsx-файлов? Перед запуском будет снят бэкап справочников.",
      )
    ) {
      return;
    }
    setTriggering(true);
    try {
      const rs = await api<ReseedStatus>("/api/admin/devices/reseed", {
        method: "POST",
      });
      setReseed(rs);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setTriggering(false);
    }
  }, []);

  const onStoreSoReseed = useCallback(async () => {
    if (
      !window.confirm(
        "Перечитать ручной Store SO из empties.xlsx?\n\nЗаменяются только строки из файла — цифры, посчитанные на платформе, продажи/стоки и ручные правки IHS не трогаются. Перед запуском снимется бэкап БД.",
      )
    ) {
      return;
    }
    setTriggeringStoreSo(true);
    try {
      const sso = await api<ReseedStatus>(
        "/api/admin/devices/reseed-store-so",
        { method: "POST" },
      );
      setStoreSo(sso);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setTriggeringStoreSo(false);
    }
  }, []);

  if (!user) return null;
  if (user.role !== "admin") {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div className="font-medium">Только для администраторов</div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-5 lg:space-y-6">
      <header className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            Admin
          </div>
          <h1 className="text-xl lg:text-2xl font-semibold tracking-tight text-[var(--text)]">
            Девайсы и маппинги
          </h1>
          <p className="text-xs lg:text-sm text-[var(--text-subtle)] mt-1">
            Новые девайсы и магазины (нет в справочниках) и управление
            master-файлами маппингов.
          </p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-[var(--surface-2)] px-2.5 py-1.5 text-xs text-[var(--text-muted)] hover:text-[var(--text)] disabled:opacity-50"
        >
          {loading ? (
            <Loader2 size={13} className="animate-spin" />
          ) : (
            <RefreshCw size={13} />
          )}
          Обновить
        </button>
      </header>

      {notice && (
        <div className="text-sm text-emerald-300 bg-emerald-950/30 border border-emerald-900/50 rounded-lg p-3">
          {notice}
        </div>
      )}
      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      <MissingDevicesPanel onChanged={() => void load()} />

      <MissingShopsPanel />

      <StoreSoPanel />

      {/* Mappings management */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 lg:p-5">
        <div className="flex items-baseline justify-between mb-3 gap-2 flex-wrap">
          <div>
            <div className="text-sm font-semibold text-[var(--text)]">
              Master mappings
            </div>
            <div className="text-xs text-[var(--text-subtle)] mt-0.5">
              {mappings?.mappings_dir}
            </div>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button
              onClick={onStoreSoReseed}
              disabled={triggeringStoreSo || storeSo?.running}
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-500/10 hover:bg-indigo-500/20 text-indigo-200 text-sm font-medium px-3 py-1.5 disabled:opacity-50"
              title="Перечитать fact_store_so_manual из empties.xlsx (только эта таблица)"
            >
              {storeSo?.running ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Wand2 size={14} />
              )}
              {storeSo?.running ? "Store SO…" : "Пересеять Store SO (empties)"}
            </button>
            <button
              onClick={onReseed}
              disabled={triggering || reseed?.running}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-3 py-1.5 disabled:opacity-50"
            >
              {reseed?.running ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Wand2 size={14} />
              )}
              {reseed?.running ? "Пересеяние идёт…" : "Пересеять dims из xlsx"}
            </button>
          </div>
        </div>

        {reseed && (reseed.finished_at || reseed.running) && (
          <div className="mb-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-xs space-y-1">
            <div className="flex items-center gap-2 text-[var(--text-muted)]">
              <span>
                Reseed: {reseed.running ? "running" : reseed.error ? "FAILED" : "ok"}
              </span>
              <span className="text-[var(--text-subtle)]">
                {fmtTs(reseed.started_at)} → {fmtTs(reseed.finished_at)}
              </span>
            </div>
            {reseed.error && (
              <div className="text-rose-300">Ошибка: {reseed.error}</div>
            )}
            {reseed.log_tail && (
              <pre className="text-[10px] text-[var(--text-subtle)] whitespace-pre-wrap font-mono">
                {reseed.log_tail}
              </pre>
            )}
          </div>
        )}

        {storeSo && (storeSo.finished_at || storeSo.running) && (
          <div className="mb-3 rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-2.5 text-xs space-y-1">
            <div className="flex items-center gap-2 text-[var(--text-muted)]">
              <span>
                Store SO (empties):{" "}
                {storeSo.running ? "running" : storeSo.error ? "FAILED" : "ok"}
              </span>
              <span className="text-[var(--text-subtle)]">
                {fmtTs(storeSo.started_at)} → {fmtTs(storeSo.finished_at)}
              </span>
            </div>
            {storeSo.error && (
              <div className="text-rose-300">Ошибка: {storeSo.error}</div>
            )}
            {storeSo.log_tail && (
              <pre className="text-[10px] text-[var(--text-subtle)] whitespace-pre-wrap font-mono">
                {storeSo.log_tail}
              </pre>
            )}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          {(mappings?.items ?? []).map((m) => (
            <div
              key={m.name}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3"
            >
              <div className="flex items-start justify-between gap-2 mb-2">
                <div className="min-w-0">
                  <div className="text-sm font-medium text-[var(--text)] font-mono truncate">
                    {m.filename}
                  </div>
                  <div className="text-[10px] text-[var(--text-subtle)] mt-0.5">
                    {m.exists
                      ? `${fmtBytes(m.size_bytes)} · ${fmtTs(m.modified_at)}`
                      : "файла нет"}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <a
                  href={`${API_URL}/api/admin/devices/mappings/${m.name}/download`}
                  className="inline-flex items-center gap-1 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--text-muted)] hover:text-[var(--text)]"
                >
                  <Download size={11} />
                  Скачать
                </a>
                <label
                  className={`inline-flex items-center gap-1 rounded-md border border-indigo-500/40 bg-indigo-500/10 px-2 py-1 text-[11px] text-indigo-200 cursor-pointer hover:bg-indigo-500/20 ${
                    uploading === m.name ? "opacity-50 cursor-wait" : ""
                  }`}
                >
                  {uploading === m.name ? (
                    <Loader2 size={11} className="animate-spin" />
                  ) : (
                    <Upload size={11} />
                  )}
                  Заменить
                  <input
                    type="file"
                    accept=".xlsx"
                    className="hidden"
                    disabled={uploading === m.name}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = "";
                      if (f) void onUpload(m.name, f);
                    }}
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
        <div className="mt-3 text-[10px] text-[var(--text-subtle)]">
          Старый файл при замене бэкапится в{" "}
          <code className="font-mono">_backups/</code> рядом с master-файлом.
          device_map / device_series / shop_map / stores_classes после «Заменить»
          применяются сразу (несколько секунд) — «Пересеять dims» больше не нужен.
          empties.xlsx больше заменять не нужно — цифры магазинов без продаж ведутся
          в блоке «Магазины без продаж Nova» выше («Пересеять Store SO» трогает только
          строки из файла).
        </div>
      </section>

    </div>
  );
}
