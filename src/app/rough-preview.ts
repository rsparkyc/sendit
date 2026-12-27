/**
 * An experiment, off by default (#281): while a node is dragged low over the Moon, draw the path from a coarser lunar field
 * and a looser tolerance, which covers more of the flight; the scored replay replaces it when the pointer rests or lets go,
 * and the path jumps by the difference. Only the drawing: nothing is scored or saved from a preview.
 *
 *   ?preview=20         the Moon's gravity to degree 20 (of 50) at the plan's tolerance
 *   ?preview=20,1e-9    and a relative tolerance of 1e-9
 */
export interface RoughPreview { readonly degree: number; readonly rtol: number }

/** The experiment a page address asks for, or null. */
export function roughPreview(search: string): RoughPreview | null {
  const m = /^(\d{1,2})(?:,(1e-\d{1,2}))?$/.exec(new URLSearchParams(search).get('preview') ?? '');
  const degree = Number(m?.[1]);
  const rtol = Number(m?.[2] ?? 0);
  return m && degree >= 2 && degree <= 50 && rtol <= 1e-6 ? { degree, rtol } : null;
}
