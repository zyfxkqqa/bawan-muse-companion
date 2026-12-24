import type { ApiResponse } from "./api";
import type { api } from "./api";

export type PilotState = ApiResponse<typeof api, "pilot_get_state">;
export type HomeSummary = ApiResponse<typeof api, "home_summary">;

export function fmtDate(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function fmtTime(ms: number): string {
  const d = new Date(ms);
  return `${fmtDate(ms)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
