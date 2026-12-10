// Выгрузка таблиц в Excel (.xlsx). Данные берутся из уже загруженного и
// отфильтрованного ответа API — в файл попадает ровно то, что на экране (с
// учётом текущих фильтров). Книгу собирает бэкенд (POST /api/export/xlsx,
// openpyxl): числа остаются числами, Excel форматирует их по локали.

import { API_URL } from "@/lib/api";

export type ExportColumn<T> = {
  header: string;
  value: (row: T) => string | number | null | undefined;
};

function stamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export async function downloadXlsx<T>(
  baseName: string,
  sheet: string,
  columns: ExportColumn<T>[],
  rows: T[],
): Promise<void> {
  const headers = columns.map((c) => c.header);
  const body = rows.map((r) =>
    columns.map((c) => {
      const v = c.value(r);
      return v == null ? null : v;
    }),
  );
  try {
    const resp = await fetch(`${API_URL}/api/export/xlsx`, {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: baseName, sheet, headers, rows: body }),
    });
    if (!resp.ok) throw new Error(`Ошибка экспорта (${resp.status})`);
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${baseName}_${stamp()}.xlsx`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  } catch (e) {
    alert(e instanceof Error ? e.message : String(e));
  }
}
