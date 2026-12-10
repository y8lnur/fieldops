"use client";

import { FormEvent, useEffect, useState } from "react";
import {
  Check,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  UserPlus,
  UserX,
  X,
} from "lucide-react";
import { api, ApiError } from "@/lib/api";
import type { User } from "@/lib/auth";
import { useAuth } from "@/lib/auth";
import { CHANNEL_COLORS } from "@/lib/channels";
import { MultiSelect } from "@/components/MultiSelect";
import { AvatarEdit } from "@/components/AvatarEdit";

type Meta = { channels: string[]; regions: string[]; cities: string[] };

/** Должность = роль + типовые права (как у действующих РМ/БА/тренеров на 24.11.2026).
 *  Выбор должности выставляет их в форме; личные права (контент, POSM, документы, IR)
 *  не трогаем — их можно поправить вручную ниже. */
type PosKey = "admin" | "RM" | "BA" | "TRAINER" | "KAM" | "";
type Preset = {
  role: "admin" | "manager";
  editPromoter: boolean; ihs: boolean; managePromoters: boolean; fillBa: boolean;
  kpi: boolean; review: boolean;
};
const POSITIONS: { key: PosKey; label: string; hint: string; preset: Preset }[] = [
  { key: "RM", label: "РМ", hint: "свой регион: промоутеры, BA, отметки, заявки",
    preset: { role: "manager", editPromoter: true, ihs: true, managePromoters: true, fillBa: false, kpi: true, review: true } },
  { key: "BA", label: "БА", hint: "свой город: отчёт BA, отметки промоутеров",
    preset: { role: "manager", editPromoter: true, ihs: true, managePromoters: true, fillBa: true, kpi: true, review: true } },
  { key: "TRAINER", label: "Тренер", hint: "обучение и отметки промоутеров",
    preset: { role: "manager", editPromoter: false, ihs: false, managePromoters: true, fillBa: false, kpi: false, review: true } },
  { key: "KAM", label: "КАМ", hint: "аналитика, без отметок",
    preset: { role: "manager", editPromoter: false, ihs: false, managePromoters: false, fillBa: false, kpi: true, review: false } },
  { key: "", label: "Менеджер", hint: "без должности — права вручную",
    preset: { role: "manager", editPromoter: false, ihs: false, managePromoters: false, fillBa: false, kpi: false, review: false } },
  { key: "admin", label: "Админ", hint: "всё",
    preset: { role: "admin", editPromoter: true, ihs: true, managePromoters: true, fillBa: false, kpi: true, review: true } },
];
const posOf = (role: string | undefined, position: string | null | undefined): PosKey =>
  role === "admin" ? "admin" : ((position ?? "") as PosKey);
const POS_LABEL: Record<string, string> = { RM: "РМ", BA: "БА", TRAINER: "Тренер", KAM: "КАМ" };

export default function AdminUsersPage() {
  const { user: me } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<User | "new" | null>(null);
  const [resettingId, setResettingId] = useState<number | null>(null);
  // Только сотрудники: промоутеры (карточка и вход) ведутся в «Промоутерах».
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try {
      const [u, m] = await Promise.all([
        api<User[]>("/api/admin/users"),
        api<Meta>("/api/admin/metadata"),
      ]);
      setUsers(u);
      setMeta(m);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  if (!me) return null;

  return (
    <div className="space-y-6">
      <header className="flex items-end justify-between gap-4 flex-wrap">
        <div>
          <div className="text-xs uppercase tracking-wider text-[var(--text-subtle)] mb-1">
            Admin
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text)]">
            Users
          </h1>
          <p className="text-sm text-[var(--text-subtle)] mt-1">
            Создавайте пользователей и управляйте их доступом по каналам, регионам и городам
          </p>
        </div>
        <button
          onClick={() => setEditing("new")}
          className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-3.5 py-2 shadow-sm"
        >
          <UserPlus size={16} />
          Добавить пользователя
        </button>
      </header>

      {error && (
        <div className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg p-3">
          {error}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm text-[var(--text-muted)]">
          Сотрудников: {users.filter((u) => u.role !== "promoter").length} · промоутеры — в{" "}
          <a href="/app/promoter-mgmt" className="text-indigo-400 underline">«Промоутерах»</a>
        </span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск: имя, телефон, почта"
               className="ml-auto w-full sm:w-64 rounded-lg bg-[var(--surface-2)] border border-[var(--border)] px-3 py-1.5 text-sm" />
      </div>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-12 text-sm text-[var(--text-subtle)]">
            <Loader2 size={14} className="animate-spin" />
            Загрузка...
          </div>
        ) : users.length === 0 ? (
          <div className="text-center py-12 text-sm text-[var(--text-subtle)]">
            Пользователей нет
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="bg-[var(--surface-2)] text-[var(--text-subtle)] text-[11px] uppercase tracking-wider">
                <tr>
                  <th className="text-left px-5 py-3 font-medium">User</th>
                  <th className="text-left px-5 py-3 font-medium">Role</th>
                  <th className="text-left px-5 py-3 font-medium">Channels</th>
                  <th className="text-left px-5 py-3 font-medium">Regions</th>
                  <th className="text-left px-5 py-3 font-medium">Cities</th>
                  <th className="text-left px-5 py-3 font-medium">Status</th>
                  <th className="text-right px-5 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {users.filter((u) =>
                  u.role !== "promoter" &&
                  (!q.trim() || [u.full_name, u.email, u.phone].some((x) => (x ?? "").toLowerCase().includes(q.trim().toLowerCase()))),
                ).map((u) => (
                  <tr key={u.id} className="hover:bg-[var(--surface-2)] transition-colors">
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-3">
                        <AvatarEdit url={u.avatar_url} name={u.full_name ?? u.email}
                                    uploadUrl={`/api/lms/admin/users/${u.id}/avatar`} onChanged={() => void reload()} />
                        <div className="min-w-0">
                          <div className="font-medium text-[var(--text)]">
                            {u.full_name ?? "—"}
                          </div>
                          <div className="text-xs text-[var(--text-subtle)]">{u.email ?? u.phone}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      <div className="flex items-center gap-1.5">
                        <RoleBadge role={u.role} />
                        {u.position && (
                          <span className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                            {POS_LABEL[u.position] ?? u.position}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      <Chips items={u.channels} colorMap={CHANNEL_COLORS} mono />
                    </td>
                    <td className="px-5 py-3">
                      <Chips items={u.regions} />
                    </td>
                    <td className="px-5 py-3">
                      {u.cities.length === 0 ? (
                        <span className="text-[11px] text-[var(--text-subtle)] italic">все</span>
                      ) : (
                        <Chips items={u.cities} />
                      )}
                    </td>
                    <td className="px-5 py-3">
                      <StatusBadge active={u.is_active} />
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="inline-flex items-center gap-1">
                        <IconButton
                          title="Edit"
                          onClick={() => setEditing(u)}
                        >
                          <Pencil size={14} />
                        </IconButton>
                        <IconButton
                          title="Reset password"
                          onClick={() => setResettingId(u.id)}
                        >
                          <KeyRound size={14} />
                        </IconButton>
                        {u.is_active && u.id !== me.id && (
                          <IconButton
                            title="Deactivate"
                            onClick={async () => {
                              if (!confirm(`Деактивировать ${u.email}?`)) return;
                              await api(`/api/admin/users/${u.id}`, {
                                method: "DELETE",
                              });
                              void reload();
                            }}
                            danger
                          >
                            <UserX size={14} />
                          </IconButton>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {editing && meta && (
        <UserFormModal
          mode={editing === "new" ? "create" : "edit"}
          user={editing === "new" ? null : editing}
          meta={meta}
          selfId={me.id}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void reload();
          }}
        />
      )}

      {resettingId != null && (
        <ResetPasswordModal
          userId={resettingId}
          onClose={() => setResettingId(null)}
        />
      )}
    </div>
  );
}

function RoleBadge({ role }: { role: string }) {
  const cls =
    role === "admin"
      ? "bg-indigo-500/15 text-indigo-300 border-indigo-500/30"
      : "bg-neutral-500/15 text-[var(--text-muted)] border-neutral-500/30";
  return (
    <span
      className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-medium border ${cls}`}
    >
      {role}
    </span>
  );
}

function StatusBadge({ active }: { active: boolean }) {
  if (active) {
    return (
      <span className="inline-flex items-center gap-1 text-xs text-emerald-400">
        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /> active
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs text-[var(--text-subtle)]">
      <span className="w-1.5 h-1.5 rounded-full bg-neutral-500" /> inactive
    </span>
  );
}

function Chips({
  items,
  colorMap,
  mono,
}: {
  items: string[];
  colorMap?: Record<string, string>;
  mono?: boolean;
}) {
  if (items.length === 0) {
    return <span className="text-xs text-[var(--text-subtle)]">—</span>;
  }
  return (
    <div className="flex flex-wrap gap-1">
      {items.map((c) => {
        const bg = colorMap?.[c];
        return (
          <span
            key={c}
            className={`rounded px-1.5 py-0.5 text-[11px] ${mono ? "font-mono" : ""}`}
            style={
              bg
                ? { backgroundColor: bg, color: "#0f172a" }
                : { backgroundColor: "#262a33", color: "#cbd5e1" }
            }
          >
            {c}
          </span>
        );
      })}
    </div>
  );
}

function IconButton({
  title,
  onClick,
  danger,
  children,
}: {
  title: string;
  onClick: () => void;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      title={title}
      onClick={onClick}
      className={`p-1.5 rounded-md transition ${
        danger
          ? "text-rose-400 hover:bg-rose-500/15"
          : "text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
      }`}
    >
      {children}
    </button>
  );
}

// ─── Modals ───────────────────────────────────────────────────────────────

function Modal({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-full max-w-lg max-h-[92vh] overflow-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl shadow-black/60">
        <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--border)]">
          <h2 className="text-base font-semibold text-[var(--text)]">{title}</h2>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            <X size={16} />
          </button>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </div>
  );
}

function UserFormModal({
  mode,
  user,
  meta,
  selfId,
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  user: User | null;
  meta: Meta;
  selfId: number;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [email, setEmail] = useState(user?.email ?? "");
  const [password, setPassword] = useState("");
  const [fullName, setFullName] = useState(user?.full_name ?? "");
  const [role, setRole] = useState<"admin" | "manager">(
    (user?.role as "admin" | "manager") ?? "manager",
  );
  const [channels, setChannels] = useState<string[]>(user?.channels ?? []);
  const [regions, setRegions] = useState<string[]>(user?.regions ?? []);
  const [cities, setCities] = useState<string[]>(user?.cities ?? []);
  const [isActive, setIsActive] = useState(user?.is_active ?? true);
  const [canEditPromoter, setCanEditPromoter] = useState(
    user?.can_edit_promoter_status ?? false,
  );
  const [canEditIhs, setCanEditIhs] = useState(user?.can_edit_ihs ?? false);
  const [canManagePromoters, setCanManagePromoters] = useState(
    user?.can_manage_promoters ?? false,
  );
  const [canFillBaReport, setCanFillBaReport] = useState(
    user?.can_fill_ba_report ?? false,
  );
  const [canEditIr, setCanEditIr] = useState(user?.can_edit_ir_outlets ?? false);
  const [canViewKpi, setCanViewKpi] = useState(user?.can_view_kpi_achievement ?? false);
  const [canContent, setCanContent] = useState(user?.can_manage_content ?? false);
  const [canPosm, setCanPosm] = useState(user?.can_manage_posm ?? false);
  const [canDocs, setCanDocs] = useState(user?.can_manage_docs ?? false);
  const [limited, setLimited] = useState(user?.limited_access ?? false);
  const [position, setPosition] = useState<string>(user?.position ?? "");
  const [canReview, setCanReview] = useState(user?.can_review_checkins ?? false);
  const [presetNote, setPresetNote] = useState<string | null>(null);
  const pos: PosKey = posOf(role, position);
  const origPos: PosKey | null = user ? posOf(user.role, user.position) : null;
  function choosePosition(k: PosKey) {
    const item = POSITIONS.find((x) => x.key === k)!;
    const pr = item.preset;
    setRole(pr.role);
    setPosition(k === "admin" ? "" : k);
    setCanEditPromoter(pr.editPromoter);
    setCanEditIhs(pr.ihs);
    setCanManagePromoters(pr.managePromoters);
    setCanFillBaReport(pr.fillBa);
    setCanViewKpi(pr.kpi);
    setCanReview(pr.review);
    if (k !== "BA") setBaCity("");
    setPresetNote(
      origPos !== null && origPos !== k
        ? `${POSITIONS.find((x) => x.key === origPos)?.label ?? "—"} → ${item.label}: роль и права выставлены по должности. Проверьте скоуп (регионы/города) и нажмите «Сохранить».`
        : `Права выставлены по должности «${item.label}» — можно поправить ниже.`,
    );
  }
  const [checkinRegions, setCheckinRegions] = useState<string>(user?.checkin_regions ?? "");
  const [baCity, setBaCity] = useState(user?.ba_city ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const isSelf = user?.id === selfId;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (mode === "create") {
        await api("/api/admin/users", {
          method: "POST",
          body: {
            email,
            password,
            full_name: fullName || null,
            role,
            channels,
            regions,
            cities,
            can_edit_promoter_status: canEditPromoter,
            can_edit_ihs: canEditIhs,
            can_manage_promoters: canManagePromoters,
            can_fill_ba_report: canFillBaReport,
            can_edit_ir_outlets: canEditIr,
            can_view_kpi_achievement: canViewKpi,
            can_manage_content: canContent,
            can_manage_posm: canPosm,
            can_manage_docs: canDocs,
            limited_access: limited,
            can_review_checkins: canReview,
            position: position || (user ? "NONE" : null),
            checkin_regions: checkinRegions,
            ba_city: baCity.trim(),
          },
        });
      } else {
        await api(`/api/admin/users/${user!.id}`, {
          method: "PATCH",
          body: {
            full_name: fullName || null,
            role: isSelf ? undefined : role,
            channels,
            regions,
            cities,
            is_active: isSelf ? undefined : isActive,
            can_edit_promoter_status: canEditPromoter,
            can_edit_ihs: canEditIhs,
            can_manage_promoters: canManagePromoters,
            can_fill_ba_report: canFillBaReport,
            can_edit_ir_outlets: canEditIr,
            can_view_kpi_achievement: canViewKpi,
            can_manage_content: canContent,
            can_manage_posm: canPosm,
            can_manage_docs: canDocs,
            limited_access: limited,
            can_review_checkins: canReview,
            position: position || (user ? "NONE" : null),
            checkin_regions: checkinRegions,
            ba_city: baCity.trim(),
          },
        });
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={mode === "create" ? "Новый пользователь" : `Редактировать · ${user!.email}`}
      onClose={onClose}
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Email">
          <input
            type="text"
            required
            disabled={mode === "edit"}
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className="input"
            placeholder="user@company.com"
          />
        </Field>

        {mode === "create" && (
          <Field label="Пароль">
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="input"
              placeholder="минимум 8 символов"
            />
          </Field>
        )}

        <Field label="Имя">
          <input
            type="text"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            className="input"
            placeholder="Имя Фамилия"
          />
        </Field>

        <Field label="Должность">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {POSITIONS.map((x) => (
              <button
                type="button"
                key={x.key || "none"}
                disabled={isSelf}
                onClick={() => choosePosition(x.key)}
                className={`rounded-lg border px-3 py-2 text-left transition ${
                  pos === x.key
                    ? "border-indigo-500 bg-indigo-500/10"
                    : "border-[var(--border)] bg-[var(--surface-2)] hover:border-[var(--border-strong)]"
                } ${isSelf ? "opacity-60 cursor-not-allowed" : ""}`}
              >
                <div className={`text-sm font-medium ${pos === x.key ? "text-indigo-300" : "text-[var(--text)]"}`}>{x.label}</div>
                <div className="text-[11px] text-[var(--text-subtle)] leading-tight">{x.hint}</div>
              </button>
            ))}
          </div>
          {presetNote && (
            <p className="text-[11px] text-amber-400 mt-1.5">{presetNote}</p>
          )}
          {isSelf && (
            <p className="text-[11px] text-[var(--text-subtle)] mt-1">
              Свою должность и роль admin изменить нельзя
            </p>
          )}
        </Field>

        <Field label="Каналы">
          <PillToggles
            options={meta.channels}
            selected={channels}
            onChange={setChannels}
            colorMap={CHANNEL_COLORS}
          />
        </Field>

        <Field label="Регионы">
          <PillToggles
            options={meta.regions}
            selected={regions}
            onChange={setRegions}
          />
        </Field>

        <Field label="Города (опционально — пусто = все города в регионах)">
          <MultiSelect
            label=""
            options={meta.cities}
            selected={cities}
            onChange={setCities}
            placeholder="все города"
          />
        </Field>

        <Field label="Заполнение статусов промоутеров">
          <button
            type="button"
            onClick={() => setCanEditPromoter((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canEditPromoter
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                canEditPromoter ? "bg-indigo-400" : "bg-neutral-500"
              }`}
            />
            {canEditPromoter ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Доступ к /app/prom-editor — заполнение статусов RM/CM
          </p>
        </Field>

        <Field label="Заполнение IHS вручную">
          <button
            type="button"
            onClick={() => setCanEditIhs((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canEditIhs
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                canEditIhs ? "bg-indigo-400" : "bg-neutral-500"
              }`}
            />
            {canEditIhs ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Доступ к /app/ihs-editor — ручной ввод доли Nova для SU/EV
          </p>
        </Field>

        <Field label="Управление промоутерами">
          <button
            type="button"
            onClick={() => setCanManagePromoters((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canManagePromoters
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                canManagePromoters ? "bg-indigo-400" : "bg-neutral-500"
              }`}
            />
            {canManagePromoters ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Доступ к /app/promoter-mgmt — создание, перевод магазина и смена
            канала промоутеров (в пределах скоупа)
          </p>
        </Field>

        <Field label="Еженедельный отчёт BA">
          <button
            type="button"
            onClick={() => setCanFillBaReport((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canFillBaReport
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                canFillBaReport ? "bg-indigo-400" : "bg-neutral-500"
              }`}
            />
            {canFillBaReport ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Доступ к /app/ba-report — заполнение недельного отчёта по магазинам
            без промоутеров (свой отчёт)
          </p>
        </Field>

        <Field label="Независимая розница">
          <button
            type="button"
            onClick={() => setCanEditIr((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canEditIr
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                canEditIr ? "bg-indigo-400" : "bg-neutral-500"
              }`}
            />
            {canEditIr ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Доступ к /app/ir-outlets — универс независимых точек Алматы, визиты
            и чек-листы. Админам открыт всегда, без этого права.
          </p>
        </Field>

        <Field label="Выполнение KPI">
          <button
            type="button"
            onClick={() => setCanViewKpi((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canViewKpi
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                canViewKpi ? "bg-indigo-400" : "bg-neutral-500"
              }`}
            />
            {canViewKpi ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Доступ к /app/kpi-achievement — выполнение KPI, сток и WOS по магазинам
            (в пределах скоупа выше). Админам открыт всегда.
          </p>
        </Field>

        <Field label="Отметки">
          <button
            type="button"
            onClick={() => setCanReview((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canReview
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            {canReview ? "✓ " : ""}Может проверять отметки (ок / фрод)
          </button>
          <input
            value={checkinRegions}
            onChange={(e) => setCheckinRegions(e.target.value)}
            placeholder="Регионы для отметок через запятую (пусто = как скоуп)"
            className="mt-2 w-full rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-3 py-1.5 text-sm text-[var(--text)]"
          />
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Чьи отметки видит человек в «Чекинах». Регионы для отметок — если должен видеть
            отметки уже, чем аналитику (например, тренер только South 1).
          </p>
        </Field>

        <Field label="Обучение (контент)">
          <button
            type="button"
            onClick={() => setCanContent((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canContent
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                canContent ? "bg-indigo-400" : "bg-neutral-500"
              }`}
            />
            {canContent ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Доступ к /app/learning (пока открыт только админам) — курсы, тесты и отчёты (адресация
            в пределах скоупа выше). Админам открыт всегда.
          </p>
        </Field>

        <Field label="Ведёт POSM">
          <button
            type="button"
            onClick={() => setCanPosm((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canPosm
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${canPosm ? "bg-indigo-400" : "bg-neutral-500"}`} />
            {canPosm ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Редактирует раздел «POSM» (листовки, гайды выставленности) — без доступа к курсам и документам.
          </p>
        </Field>

        <Field label="Ведёт документы">
          <button
            type="button"
            onClick={() => setCanDocs((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              canDocs
                ? "border-indigo-500/40 bg-indigo-500/10 text-indigo-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${canDocs ? "bg-indigo-400" : "bg-neutral-500"}`} />
            {canDocs ? "разрешено" : "запрещено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Редактирует раздел «Документы» — без курсов, ленты и остальной Академии.
          </p>
        </Field>

        <Field label="Ограниченный доступ">
          <button
            type="button"
            onClick={() => setLimited((v) => !v)}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
              limited
                ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
            }`}
          >
            <span className={`w-1.5 h-1.5 rounded-full ${limited ? "bg-amber-400" : "bg-neutral-500"}`} />
            {limited ? "включено" : "выключено"}
          </button>
          <p className="text-[11px] text-[var(--text-subtle)] mt-1">
            Открыты только «Проверка отметок» (если включено право проверять) и «Документы» (если ведёт их). BI, аналитика, промоутеры, заявки и вся остальная Академия закрыты — и в меню, и на сервере.
          </p>
        </Field>

        {canFillBaReport && (
          <Field label="Город(а) BA — для отчёта и плана">
            <MultiSelect
              label=""
              options={meta.cities}
              selected={baCity.split(",").map((c) => c.trim()).filter(Boolean)}
              onChange={(v) => setBaCity(v.join(", "))}
              placeholder="пусто = города из скоупа"
            />
            <p className="text-[11px] text-[var(--text-subtle)] mt-1">
              Территория BA-отчёта, отдельно от скоупа выше: тренер или РМ видит
              всю территорию в аналитике, а отчёт ведёт по своим городам — отсюда
              берётся план из таргетов BA. Магазины в отчёте всё равно
              ограничены скоупом, так что город должен быть и там.
            </p>
          </Field>
        )}

        {mode === "edit" && !isSelf && (
          <Field label="Статус">
            <button
              type="button"
              onClick={() => setIsActive((v) => !v)}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm transition ${
                isActive
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                  : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-subtle)]"
              }`}
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  isActive ? "bg-emerald-400" : "bg-neutral-500"
                }`}
              />
              {isActive ? "active" : "inactive"}
            </button>
          </Field>
        )}

        {error && (
          <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
          >
            {busy ? (
              <Loader2 size={14} className="animate-spin" />
            ) : (
              <Check size={14} />
            )}
            {mode === "create" ? "Создать" : "Сохранить"}
          </button>
        </div>
      </form>

      <style jsx>{`
        .input {
          display: block;
          width: 100%;
          background: #20242c;
          border: 1px solid #2e333d;
          border-radius: 8px;
          color: #ebedf0;
          font-size: 14px;
          padding: 8px 12px;
        }
        .input:focus {
          outline: none;
          border-color: #6366f1;
          box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
        }
        .input:disabled {
          opacity: 0.55;
          cursor: not-allowed;
        }
        .input::placeholder {
          color: #5b6370;
        }
      `}</style>
    </Modal>
  );
}

function ResetPasswordModal({
  userId,
  onClose,
}: {
  userId: number;
  onClose: () => void;
}) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/admin/users/${userId}/password`, {
        method: "POST",
        body: { password },
      });
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Сбросить пароль" onClose={onClose}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Новый пароль">
          <input
            type="password"
            required
            minLength={8}
            autoFocus
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="input"
            placeholder="минимум 8 символов"
          />
        </Field>

        {error && (
          <p className="text-sm text-rose-300 bg-rose-950/30 border border-rose-900/50 rounded-lg px-3 py-2">
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2 pt-2 border-t border-[var(--border)]">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-sm text-[var(--text-muted)] hover:bg-[var(--border)] hover:text-[var(--text)]"
          >
            Отмена
          </button>
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-500 hover:bg-indigo-400 text-white text-sm font-medium px-4 py-2 disabled:opacity-60"
          >
            {busy ? <Loader2 size={14} className="animate-spin" /> : <KeyRound size={14} />}
            Сбросить
          </button>
        </div>
      </form>

      <style jsx>{`
        .input {
          display: block;
          width: 100%;
          background: #20242c;
          border: 1px solid #2e333d;
          border-radius: 8px;
          color: #ebedf0;
          font-size: 14px;
          padding: 8px 12px;
        }
        .input:focus {
          outline: none;
          border-color: #6366f1;
          box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
        }
        .input::placeholder {
          color: #5b6370;
        }
      `}</style>
    </Modal>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
        {label}
      </span>
      {children}
    </label>
  );
}

function PillToggles({
  options,
  selected,
  onChange,
  colorMap,
}: {
  options: string[];
  selected: string[];
  onChange: (v: string[]) => void;
  colorMap?: Record<string, string>;
}) {
  const toggle = (v: string) => {
    onChange(
      selected.includes(v) ? selected.filter((s) => s !== v) : [...selected, v],
    );
  };
  return (
    <div className="flex flex-wrap gap-1.5">
      {options.map((opt) => {
        const active = selected.includes(opt);
        const bg = colorMap?.[opt];
        return (
          <button
            type="button"
            key={opt}
            onClick={() => toggle(opt)}
            className={`rounded-full px-2.5 py-1 text-xs font-medium border transition ${
              active
                ? "text-neutral-900 border-transparent"
                : "border-[var(--border)] bg-[var(--surface-2)] text-[var(--text-muted)] hover:text-[var(--text)]"
            }`}
            style={active ? { backgroundColor: bg ?? "#e6e8eb" } : undefined}
          >
            {active && <Plus size={10} className="inline mr-0.5 -mt-0.5 rotate-45" />}
            {opt}
          </button>
        );
      })}
    </div>
  );
}
