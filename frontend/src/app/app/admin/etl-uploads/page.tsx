"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Play,
  RotateCw,
  Trash2,
  Upload as UploadIcon,
  X,
} from "lucide-react";
import { api, ApiError, API_URL } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { CHANNEL_COLORS } from "@/lib/channels";

type UploadResult = {
  filename: string;
  detected_channel: string | null;
  detected_type: string | null;
  upload_id: number | null;
  ok: boolean;
  error: string | null;
  rows_total: number;
  rows_kept: number;
  rows_garbage: number;
  rows_aliased: number;
  week_min: number | null;
  week_max: number | null;
  missing_devices_count: number;
  missing_shops_count: number;
  channel_mismatch: boolean;
  channel_distinct_values: string[];
  warnings: string[];
  size_bytes: number;
  compressed_size_bytes: number;
  // Только для справочников (channel = MAP): что даст применение.
  mapping_new: number | null;
  mapping_changed: number | null;
  mapping_gone: number | null;
};

type UploadListItem = {
  id: number;
  channel: string;
  file_type: string;
  original_filename: string;
  raw_size_bytes: number;
  compressed_size_bytes: number;
  uploaded_at: string;
  uploaded_by_email: string | null;
  rows_total: number | null;
  rows_kept: number | null;
  week_min: number | null;
  week_max: number | null;
  missing_devices_count: number | null;
  missing_shops_count: number | null;
  applied: boolean;
  applied_at: string | null;
  applied_by_email: string | null;
  has_error: boolean;
};

type ApplyResult = {
  upload_id: number;
  ok: boolean;
  table?: string;
  deleted_rows?: number;
  inserted_rows?: number;
  created_shops?: number;
  elapsed_seconds?: number;
  error?: string | null;
  log?: string | null;
};

/** Ответ на запуск применения: сама работа идёт в фоне. */
type ApplyStarted = {
  /** true — файл добавлен к уже идущему применению */
  queued?: boolean;
  started: boolean;
  upload_ids: number[];
  skipped_stale?: number[];
};

/** Состояние фонового применения (эндпоинт /uploads/apply-status). */
type ApplyStatus = {
  /** сколько файлов ещё ждёт своей очереди в текущей пачке */
  queued?: number;
  running: boolean;
  total: number;
  done: number;
  current: number | null;
  results: ApplyResult[];
  error?: string | null;
};

const TYPE_COLOR: Record<string, string> = {
  SO: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  Stock: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  IHS: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  shop_map: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
  device_map: "bg-indigo-500/15 text-indigo-300 border-indigo-500/30",
};

/** Канал-заглушка справочников: у shop_map / device_map канала нет. */
const MAPPING_CHANNEL = "MAP";

export default function EtlUploadsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  const [previews, setPreviews] = useState<UploadResult[]>([]);
  const [history, setHistory] = useState<UploadListItem[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<string | null>(null);
  const [applyingIds, setApplyingIds] = useState<Set<number>>(new Set());
  const [applyAllRunning, setApplyAllRunning] = useState(false);
  const [applyProgress, setApplyProgress] = useState<{ done: number; total: number; queued: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logModal, setLogModal] = useState<{ id: number; log: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const reloadHistory = useCallback(async () => {
    try {
      const data = await api<UploadListItem[]>("/api/admin/etl/uploads?limit=100");
      setHistory(data);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (isAdmin) void reloadHistory();
  }, [isAdmin, reloadHistory]);

  const uploadFiles = useCallback(
    async (files: File[]) => {
      if (files.length === 0) return;
      setUploading(true);
      setError(null);
      try {
        const fd = new FormData();
        // Файлы >5MB жмём в браузере gzip'ом перед отправкой — иначе
        // Cloudflare Tunnel режет body >100MB. 150MB CSV → ~15MB gz.
        // Backend детектит magic bytes 1f 8b и распаковывает прозрачно.
        const COMPRESS_THRESHOLD = 5 * 1024 * 1024;
        const supportsGzip =
          typeof window !== "undefined" && "CompressionStream" in window;
        for (let i = 0; i < files.length; i++) {
          const f = files[i];
          if (f.size > COMPRESS_THRESHOLD && supportsGzip) {
            setUploadProgress(
              `Сжимаю ${i + 1}/${files.length}: ${f.name} (${(f.size / 1024 / 1024).toFixed(0)} MB)…`,
            );
            const gzStream = f.stream().pipeThrough(
              new CompressionStream("gzip"),
            );
            const gzBlob = await new Response(gzStream).blob();
            // ВАЖНО: оригинальное имя — для detect_from_filename на backend
            fd.append("files", gzBlob, f.name);
          } else {
            fd.append("files", f, f.name);
          }
        }
        setUploadProgress("Отправка на сервер…");
        const res = await fetch(`${API_URL}/api/admin/etl/uploads`, {
          method: "POST",
          credentials: "include",
          body: fd,
        });
        if (!res.ok) {
          const t = await res.text();
          throw new Error(`HTTP ${res.status}: ${t.slice(0, 300)}`);
        }
        const data: UploadResult[] = await res.json();
        setPreviews((prev) => [...data, ...prev]);
        await reloadHistory();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setUploading(false);
        setUploadProgress(null);
      }
    },
    [reloadHistory],
  );

  const onDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault();
      setDragOver(false);
      const files = Array.from(e.dataTransfer.files).filter((f) => {
        const n = f.name.toLowerCase();
        return n.endsWith(".csv") || n.endsWith(".xlsx") || n.endsWith(".xls");
      });
      void uploadFiles(files);
    },
    [uploadFiles],
  );

  const onPick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    void uploadFiles(files);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  /**
   * Ждёт окончания фонового применения, опрашивая статус.
   * Применение вынесено в фон: снимок БД + COPY занимают минуты, а Cloudflare
   * рвёт HTTP-запрос на 100-й секунде (524) — раньше работа доходила до конца,
   * но админ видел ошибку и мог применить файл повторно.
   */
  const waitForApply = useCallback(async (): Promise<ApplyStatus> => {
    for (;;) {
      const st = await api<ApplyStatus>("/api/admin/etl/apply-status");
      setApplyProgress(st.running ? { done: st.done, total: st.total, queued: st.queued ?? 0 } : null);
      if (!st.running) return st;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }, []);

  const applyOne = useCallback(
    async (upload_id: number, force = false) => {
      setApplyingIds((s) => new Set(s).add(upload_id));
      setError(null);
      try {
        const path = `/api/admin/etl/uploads/${upload_id}/apply${force ? "?force=true" : ""}`;
        await api<ApplyStarted>(path, { method: "POST" });
        const st = await waitForApply();
        const result = st.results.find((r) => r.upload_id === upload_id);
        if (st.error) {
          setError(`Применение прервалось: ${st.error}`);
        } else if (result && !result.ok) {
          setError(`Apply #${upload_id}: ${result.error}`);
        }
        setPreviews((prev) =>
          prev.map((p) =>
            p.upload_id === upload_id ? { ...p, _applied: true } as UploadResult & { _applied: boolean } : p,
          ),
        );
        await reloadHistory();
        if (result?.log) {
          setLogModal({ id: upload_id, log: result.log });
        }
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && !force) {
          if (confirm(`${e.message}

Применить повторно?`)) {
            await applyOne(upload_id, true);
          }
        } else {
          setError(e instanceof ApiError ? e.message : String(e));
        }
      } finally {
        setApplyProgress(null);
        setApplyingIds((s) => {
          const n = new Set(s);
          n.delete(upload_id);
          return n;
        });
      }
    },
    [reloadHistory, waitForApply],
  );

  const applyAllPending = useCallback(async () => {
    const fresh = history.filter(
      (h) =>
        !h.applied &&
        !h.has_error &&
        new Date(h.uploaded_at).getTime() >= Date.now() - 14 * 86400_000,
    );
    if (fresh.length === 0) return;
    if (
      !confirm(
        `Применить ${fresh.length} файлов, загруженных за последние 14 дней? ` +
          `Каждый — в своей транзакции, ошибка одного не катит остальные. ` +
          `Более старые неприменённые файлы пропускаются: применяйте их по одному.`,
      )
    )
      return;
    setApplyAllRunning(true);
    setError(null);
    try {
      const started = await api<ApplyStarted>(
        "/api/admin/etl/uploads/apply-pending",
        { method: "POST", body: {} },
      );
      if (!started.started) {
        setError("Нечего применять: файлы либо уже применены, либо не прошли валидацию.");
        return;
      }
      const st = await waitForApply();
      const failed = st.results.filter((r) => !r.ok);
      if (st.error) {
        setError(`Применение прервалось: ${st.error}`);
      } else if (failed.length > 0) {
        setError(
          `${failed.length} из ${st.results.length} файлов завершились с ошибкой. См. историю.`,
        );
      }
      await reloadHistory();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setApplyProgress(null);
      setApplyAllRunning(false);
    }
  }, [history, reloadHistory, waitForApply]);

  const deleteUpload = useCallback(
    async (id: number) => {
      if (!confirm(`Удалить запись из архива? (применённые данные в фактах не пропадут)`)) return;
      try {
        await api(`/api/admin/etl/uploads/${id}`, { method: "DELETE" });
        setPreviews((prev) => prev.filter((p) => p.upload_id !== id));
        await reloadHistory();
      } catch (e) {
        setError(e instanceof ApiError ? e.message : String(e));
      }
    },
    [reloadHistory],
  );

  const showLog = async (id: number) => {
    try {
      const detail = await api<{ apply_log: string | null }>(
        `/api/admin/etl/uploads/${id}`,
      );
      setLogModal({ id, log: detail.apply_log ?? "(нет лога)" });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  if (!user) return null;
  if (!isAdmin) {
    return (
      <div className="rounded-xl border border-amber-700/40 bg-amber-950/20 p-6 text-amber-200">
        <div className="flex items-start gap-3">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" />
          <div>
            <div className="font-medium">Доступ запрещён</div>
            <div className="text-sm mt-1 text-amber-200/80">
              Загрузка ETL-файлов доступна только администраторам.
            </div>
          </div>
        </div>
      </div>
    );
  }

  // «Применить все» берёт только свежие загрузки (как и бэкенд): среди
  // неприменённых лежат старые файлы, которые откатили бы канал на прошлогодние
  // данные. Их применяют поимённо, кнопкой в строке истории.
  const APPLY_ALL_MAX_AGE_DAYS = 14;
  const staleCutoff = Date.now() - APPLY_ALL_MAX_AGE_DAYS * 86400_000;
  const pending = history.filter((h) => !h.applied && !h.has_error);
  const pendingCount = pending.filter(
    (h) => new Date(h.uploaded_at).getTime() >= staleCutoff,
  ).length;
  const staleCount = pending.length - pendingCount;

  return (
    <div className="space-y-5">
      <header>
        <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
          Admin
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
          Загрузка данных каналов
        </h1>
        <p className="text-sm text-[var(--text-subtle)] mt-1">
          Перетащите файлы партнёров как они пришли в письме (Мечта, Технодом,
          Сулпак, Evrika, Билайн) — платформа сама узнает партнёра и неделю и заменит
          в фактах только эту неделю. Готовые RAW-CSV за всю историю тоже принимаются.
          После загрузки — проверьте preview и нажмите Apply.
        </p>
      </header>

      {/* Drop zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        onClick={() => fileInputRef.current?.click()}
        className={`rounded-xl border-2 border-dashed p-8 text-center cursor-pointer transition ${
          dragOver
            ? "border-indigo-500 bg-indigo-500/5"
            : "border-[var(--border)] hover:border-[#3a3f48] bg-[var(--surface)]"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv,.xlsx,.xls"
          multiple
          onChange={onPick}
          className="hidden"
        />
        <UploadIcon
          size={32}
          className={`mx-auto mb-3 ${
            dragOver ? "text-indigo-400" : "text-[var(--text-subtle)]"
          }`}
        />
        <div className="text-sm text-[var(--text-muted)]">
          {uploading ? (
            <span className="inline-flex items-center gap-2">
              <Loader2 size={14} className="animate-spin" />
              {uploadProgress ?? "Загружаем и валидируем…"}
            </span>
          ) : (
            <>
              <span className="text-[var(--text)] font-medium">
                Перетащите файлы партнёров, CSV или справочник сюда
              </span>
              {" "}
              или кликните для выбора. Можно несколько файлов одновременно.
            </>
          )}
        </div>
        <div className="text-xs text-[var(--text-subtle)] mt-2">
          Исходные Excel партнёров (.xlsx / .xls) · RAW:{" "}
          <code className="text-[var(--text-subtle)] bg-[var(--surface-2)] px-1.5 py-0.5 rounded">
            Nova&#123;SO|Stock|IHS&#125;_&#123;MM|TD|SU|EV|BEE|KC|AlS&#125;_*.csv
          </code>
          {"  ·  "}
          Справочники:{" "}
          <code className="text-[var(--text-subtle)] bg-[var(--surface-2)] px-1.5 py-0.5 rounded">
            shop_map*.xlsx
          </code>
          {" / "}
          <code className="text-[var(--text-subtle)] bg-[var(--surface-2)] px-1.5 py-0.5 rounded">
            device_map*.xlsx
          </code>
        </div>
      </div>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3 flex items-start gap-2">
          <AlertTriangle size={16} className="mt-0.5 shrink-0" />
          <div className="flex-1 whitespace-pre-wrap">{error}</div>
          <button
            onClick={() => setError(null)}
            className="text-rose-400 hover:text-rose-200"
          >
            <X size={14} />
          </button>
        </div>
      )}


      {/* Preview cards для свежезагруженных */}
      {previews.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-medium text-[var(--text)]">
              Свежие загрузки ({previews.length})
            </h2>
            <button
              onClick={() => setPreviews([])}
              className="text-xs text-[var(--text-subtle)] hover:text-[var(--text-muted)]"
            >
              Скрыть
            </button>
          </div>
          <div className="space-y-2">
            {previews.map((p, i) => (
              <PreviewCard
                key={`${p.upload_id}-${i}`}
                p={p}
                applying={p.upload_id ? applyingIds.has(p.upload_id) : false}
                onApply={() => p.upload_id && applyOne(p.upload_id)}
                onDelete={() => p.upload_id && deleteUpload(p.upload_id)}
              />
            ))}
          </div>
        </section>
      )}

      {/* History */}
      <section>
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-sm font-medium text-[var(--text)]">
            История загрузок ({history.length})
          </h2>
          {applyProgress ? (
            <span className="inline-flex items-center gap-2 text-xs text-amber-300">
              <Loader2 size={12} className="animate-spin" />
              Применение идёт в фоне: {applyProgress.done} из {applyProgress.total}
              {applyProgress.queued ? ` (в очереди ещё ${applyProgress.queued})` : ""}.
              Снимок базы перед записью занимает ~минуту — не закрывайте страницу.
            </span>
          ) : (
            staleCount > 0 && (
              <span className="text-xs text-[var(--text-subtle)]">
                {staleCount} старых неприменённых (&gt; 14 дней) — в пакет не
                попадают, применяйте по одному
              </span>
            )
          )}
          {pendingCount > 0 && (
            <button
              onClick={applyAllPending}
              disabled={applyAllRunning}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3 py-1.5 disabled:opacity-50"
            >
              {applyAllRunning ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={12} />
              )}
              Apply all pending ({pendingCount})
            </button>
          )}
        </div>

        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          {history.length === 0 ? (
            <div className="text-center py-10 text-sm text-[var(--text-subtle)]">
              Пока нет загрузок
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                  <tr>
                    <th className="text-left px-3 py-2.5 font-medium">Канал / тип</th>
                    <th className="text-left px-3 py-2.5 font-medium">Файл</th>
                    <th className="text-right px-3 py-2.5 font-medium">Размер</th>
                    <th className="text-right px-3 py-2.5 font-medium">Строк</th>
                    <th className="text-left px-3 py-2.5 font-medium">Недели</th>
                    <th className="text-left px-3 py-2.5 font-medium">Загружено</th>
                    <th className="text-left px-3 py-2.5 font-medium">Статус</th>
                    <th className="text-right px-3 py-2.5 font-medium w-32"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {history.map((h) => (
                    <HistoryRow
                      key={h.id}
                      h={h}
                      applying={applyingIds.has(h.id)}
                      onApply={() => applyOne(h.id)}
                      onShowLog={() => showLog(h.id)}
                      onDelete={() => deleteUpload(h.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {logModal && (
        <LogModal
          id={logModal.id}
          log={logModal.log}
          onClose={() => setLogModal(null)}
        />
      )}
    </div>
  );
}

function PreviewCard({
  p,
  applying,
  onApply,
  onDelete,
}: {
  p: UploadResult;
  applying: boolean;
  onApply: () => void;
  onDelete: () => void;
}) {
  const ch = p.detected_channel;
  const tp = p.detected_type;
  const isMapping = ch === MAPPING_CHANNEL;
  const chBg = ch ? (isMapping ? "#818cf8" : CHANNEL_COLORS[ch]) : undefined;
  const tpCls = tp ? TYPE_COLOR[tp] : "border-neutral-700 text-[var(--text-muted)]";
  const hasIssues =
    !p.ok ||
    p.missing_devices_count > 0 ||
    p.missing_shops_count > 0 ||
    p.warnings.length > 0;

  return (
    <div
      className={`rounded-lg border p-3 ${
        p.ok
          ? "border-[var(--border)] bg-[var(--surface)]"
          : "border-rose-900/50 bg-rose-950/15"
      }`}
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 flex-wrap">
            {ch ? (
              <span
                className="rounded px-1.5 py-0.5 text-[11px] font-mono font-medium"
                style={{
                  backgroundColor: chBg ?? "#262a33",
                  color: chBg ? "#0f172a" : "#cbd5e1",
                }}
              >
                {isMapping ? "справочник" : ch}
              </span>
            ) : (
              <span className="rounded px-1.5 py-0.5 text-[11px] font-mono bg-rose-500/15 text-rose-300 border border-rose-500/30">
                ?
              </span>
            )}
            {tp && (
              <span
                className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${tpCls}`}
              >
                {tp}
              </span>
            )}
            <span className="text-sm font-medium text-[var(--text)] break-all">
              {p.filename}
            </span>
          </div>

          {p.error && (
            <div className="mt-2 text-sm text-rose-300 flex items-start gap-1.5">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{p.error}</span>
            </div>
          )}

          {p.ok && isMapping && (
            <div className="mt-2 grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1 text-[12px]">
              <Stat label="строк">
                {p.rows_kept.toLocaleString("ru")}/{p.rows_total.toLocaleString("ru")}
              </Stat>
              <Stat label="добавится">
                {(p.mapping_new ?? 0).toLocaleString("ru")}
              </Stat>
              <Stat label="изменится" tone={(p.mapping_changed ?? 0) > 0 ? "warn" : "ok"}>
                {(p.mapping_changed ?? 0).toLocaleString("ru")}
              </Stat>
              <Stat label="нет в файле" tone={(p.mapping_gone ?? 0) > 0 ? "warn" : "ok"}>
                {(p.mapping_gone ?? 0).toLocaleString("ru")}
              </Stat>
            </div>
          )}

          {p.ok && !isMapping && (
            <div className="mt-2 grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-x-4 gap-y-1 text-[12px]">
              <Stat label="строк">{p.rows_kept.toLocaleString("ru")}/{p.rows_total.toLocaleString("ru")}</Stat>
              <Stat label="недели">
                {p.week_min && p.week_max
                  ? `${formatWeek(p.week_min)}–${formatWeek(p.week_max)}`
                  : "—"}
              </Stat>
              <Stat label="мусора">{p.rows_garbage.toLocaleString("ru")}</Stat>
              <Stat label="aliased">{p.rows_aliased.toLocaleString("ru")}</Stat>
              <Stat
                label="нет в device_map"
                tone={p.missing_devices_count > 0 ? "warn" : "ok"}
              >
                {p.missing_devices_count.toLocaleString("ru")}
              </Stat>
              <Stat
                label="нет в shop_map"
                tone={p.missing_shops_count > 0 ? "warn" : "ok"}
              >
                {p.missing_shops_count.toLocaleString("ru")}
              </Stat>
            </div>
          )}

          {p.warnings.length > 0 && (
            <div className="mt-2 space-y-0.5">
              {p.warnings.map((w, i) => (
                <div key={i} className="text-[12px] text-amber-300 flex items-start gap-1.5">
                  <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                  {w}
                </div>
              ))}
            </div>
          )}

          {p.size_bytes > 0 && (
            <div className="text-[11px] text-[var(--text-subtle)] mt-2">
              {(p.size_bytes / 1024).toFixed(0)} KB → gzip{" "}
              {(p.compressed_size_bytes / 1024).toFixed(0)} KB
            </div>
          )}
        </div>

        {p.upload_id && (
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              onClick={onApply}
              disabled={!p.ok || applying}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium px-3 py-1.5 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {applying ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                <Play size={12} />
              )}
              Apply
            </button>
            <button
              onClick={onDelete}
              className="p-1.5 rounded-lg text-[var(--text-subtle)] hover:text-rose-300 hover:bg-rose-500/10"
              title="Удалить"
            >
              <Trash2 size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function HistoryRow({
  h,
  applying,
  onApply,
  onShowLog,
  onDelete,
}: {
  h: UploadListItem;
  applying: boolean;
  onApply: () => void;
  onShowLog: () => void;
  onDelete: () => void;
}) {
  const isMapping = h.channel === MAPPING_CHANNEL;
  const chBg = isMapping ? "#818cf8" : CHANNEL_COLORS[h.channel];
  const tpCls = TYPE_COLOR[h.file_type] ?? "border-neutral-700 text-[var(--text-muted)]";
  const dt = new Date(h.uploaded_at);
  const downloadUrl = `${API_URL}/api/admin/etl/uploads/${h.id}/download`;

  return (
    <tr className="hover:bg-[var(--surface-2)]">
      <td className="px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <span
            className="rounded px-1.5 py-0.5 text-[11px] font-mono"
            style={{
              backgroundColor: chBg ?? "#262a33",
              color: chBg ? "#0f172a" : "#cbd5e1",
            }}
          >
            {isMapping ? "справочник" : h.channel}
          </span>
          <span
            className={`rounded border px-1.5 py-0.5 text-[11px] font-medium ${tpCls}`}
          >
            {h.file_type}
          </span>
        </div>
      </td>
      <td className="px-3 py-2.5 text-sm text-[var(--text)] max-w-[300px] truncate">
        {h.original_filename}
      </td>
      <td className="px-3 py-2.5 text-right text-[12px] text-[var(--text-muted)] font-mono">
        {(h.raw_size_bytes / 1024 / 1024).toFixed(1)}MB
        <div className="text-[10px] text-[var(--text-subtle)]">
          gz {(h.compressed_size_bytes / 1024 / 1024).toFixed(1)}MB
        </div>
      </td>
      <td className="px-3 py-2.5 text-right text-[12px] text-[var(--text-muted)] font-mono">
        {h.rows_kept != null ? h.rows_kept.toLocaleString("ru") : "—"}
        <div className="text-[10px] text-[var(--text-subtle)]">
          из {h.rows_total != null ? h.rows_total.toLocaleString("ru") : "—"}
        </div>
      </td>
      <td className="px-3 py-2.5 text-[12px] text-[var(--text-muted)] font-mono">
        {h.week_min && h.week_max
          ? `${formatWeek(h.week_min)}–${formatWeek(h.week_max)}`
          : "—"}
      </td>
      <td className="px-3 py-2.5 text-[11px] text-[var(--text-muted)]">
        {dt.toLocaleString("ru", {
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })}
        <div className="text-[10px] text-[var(--text-subtle)] truncate">
          {h.uploaded_by_email}
        </div>
      </td>
      <td className="px-3 py-2.5">
        {h.has_error ? (
          <span className="inline-flex items-center gap-1 text-[11px] text-rose-300">
            <AlertTriangle size={11} />
            ошибка
          </span>
        ) : h.applied ? (
          <div>
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
              <CheckCircle2 size={11} />
              applied
            </span>
            {h.applied_at && (
              <div className="text-[10px] text-[var(--text-subtle)] mt-0.5">
                {new Date(h.applied_at).toLocaleString("ru", {
                  day: "2-digit",
                  month: "2-digit",
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </div>
            )}
          </div>
        ) : (
          <span className="text-[11px] text-amber-300">не применён</span>
        )}
        {(h.missing_devices_count || 0) + (h.missing_shops_count || 0) > 0 && (
          <div className="text-[10px] text-amber-300/70 mt-0.5">
            missing: dev {h.missing_devices_count} / shop {h.missing_shops_count}
          </div>
        )}
      </td>
      <td className="px-3 py-2.5 text-right">
        <div className="inline-flex items-center gap-0.5">
          {!h.has_error && (
            <button
              onClick={onApply}
              disabled={applying}
              className="p-1.5 rounded-md text-indigo-400 hover:bg-indigo-500/10 disabled:opacity-40"
              title={h.applied ? "Применить повторно (force)" : "Применить"}
            >
              {applying ? (
                <Loader2 size={14} className="animate-spin" />
              ) : h.applied ? (
                <RotateCw size={14} />
              ) : (
                <Play size={14} />
              )}
            </button>
          )}
          {h.applied && (
            <button
              onClick={onShowLog}
              className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-3)]"
              title="Показать лог"
            >
              <FileSpreadsheet size={14} />
            </button>
          )}
          <a
            href={downloadUrl}
            className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-3)]"
            title="Скачать исходный CSV"
          >
            <Download size={14} />
          </a>
          <button
            onClick={onDelete}
            className="p-1.5 rounded-md text-[var(--text-subtle)] hover:text-rose-300 hover:bg-rose-500/10"
            title="Удалить из архива"
          >
            <Trash2 size={14} />
          </button>
        </div>
      </td>
    </tr>
  );
}

function Stat({
  label,
  children,
  tone,
}: {
  label: string;
  children: React.ReactNode;
  tone?: "ok" | "warn";
}) {
  const valueCls =
    tone === "warn"
      ? "text-amber-300"
      : tone === "ok"
      ? "text-emerald-300"
      : "text-[var(--text)]";
  return (
    <div>
      <span className="text-[var(--text-subtle)]">{label}: </span>
      <span className={`${valueCls} font-mono`}>{children}</span>
    </div>
  );
}

function LogModal({
  id,
  log,
  onClose,
}: {
  id: number;
  log: string;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-[var(--surface)] border border-[var(--border)] rounded-xl max-w-3xl w-full max-h-[80vh] overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-3 border-b border-[var(--border)] flex items-center justify-between">
          <h3 className="text-sm font-medium text-[var(--text)]">
            Apply log — upload #{id}
          </h3>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--surface-3)]"
          >
            <X size={16} />
          </button>
        </div>
        <pre className="p-5 text-[12px] font-mono text-[var(--text-muted)] overflow-auto whitespace-pre-wrap">
          {log}
        </pre>
      </div>
    </div>
  );
}

function formatWeek(wk: number): string {
  const y = Math.floor(wk / 100);
  const w = wk % 100;
  return `W${w}/${y % 100}`;
}
