/** Причины увольнения (23.11.2026). Ключи совпадают с DISMISS_REASONS в
 *  backend/app/api/crm.py. self — может выбрать сам промоутер; остальные — только
 *  РМ/админ в разделе «Заявки». «other» — обязательно с комментарием. */
export const DISMISS_REASONS: { key: string; label: string; self: boolean }[] = [
  { key: "own", label: "По собственному желанию", self: true },
  { key: "other_job", label: "Нашёл другую работу", self: true },
  { key: "study", label: "Учёба", self: true },
  { key: "relocation", label: "Переезд в другой город", self: true },
  { key: "health", label: "По состоянию здоровья", self: true },
  { key: "family", label: "Семейные обстоятельства", self: true },
  { key: "salary", label: "Не устраивает зарплата / условия", self: true },
  { key: "schedule", label: "Не подходит график", self: true },
  { key: "agreement", label: "По соглашению сторон", self: false },
  { key: "probation", label: "Не прошёл испытательный срок", self: false },
  { key: "discipline", label: "Нарушение дисциплины / прогулы", self: false },
  { key: "no_contact", label: "Не выходит на связь", self: false },
  { key: "other", label: "Другая причина (опишите в комментарии)", self: true },
];
