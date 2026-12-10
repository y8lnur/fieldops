import { Info } from "lucide-react";

/** Плашка на экранах выполнения: продажи партнёры досылают и правят задним числом. */
export function PreliminaryNote() {
  return (
    <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-300">
      <Info size={14} className="mt-0.5 shrink-0" />
      <div>
        <span className="font-medium">Данные предварительные.</span>{" "}
        Продажи могут уточняться, поэтому выполнение ещё может поменяться.
      </div>
    </div>
  );
}
