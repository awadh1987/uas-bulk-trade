export const consoleInput =
  "w-full rounded-lg border border-slate-400 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 px-2.5 py-2 text-xs min-h-10 focus:outline-none focus:ring-2 focus:ring-emerald-600";
export const consoleLabel = "block text-[11px] font-bold text-slate-700 dark:text-slate-200 mb-1";
export const consoleCard =
  "rounded-2xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-50 p-4";
export const consoleBtnPrimary =
  "inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white font-black px-4 py-2 text-xs min-h-10 disabled:opacity-60";
export const consoleBtnGhost =
  "inline-flex items-center justify-center gap-2 rounded-xl border border-slate-400 dark:border-slate-600 text-slate-800 dark:text-slate-100 font-bold px-3 py-2 text-xs min-h-10 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-60";

export type ConsoleSection =
  | "overview"
  | "workspaces"
  | "governance"
  | "users"
  | "billing"
  | "domains"
  | "marketplace"
  | "master-settings"
  | "landing-cms"
  | "generator"
  | "license"
  | "backups"
  | "audit"
  | "profile";

export function isoToLocal(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toISOString().slice(0, 16).replace("T", " ");
}
