/**
 * The drag preview's lunar field (#281): while a node is dragged low over the Moon, the path is drawn with the Moon's gravity
 * to degree 20 of its 50, at the plan's own tolerance, which covers some four times more of a long flight. The scored replay, always the
 * whole field, replaces it when the pointer rests or lets go. Only the drawing: nothing is scored, saved or submitted from
 * a preview. The planets' finer fields end at degree 18, so a preview flies all of them. Plans of physics models before 6 have no field to shorten and are previewed as they fly (core/src/mission/engine.rs Rough).
 *
 * The page's address overrides it, to compare:
 *
 *   ?preview=off        the whole field, as the scored replay flies (so does ?preview=50)
 *   ?preview=16         another degree, the planets' too
 *   ?preview=20,1e-9    and a relative tolerance of 1e-9, if the plan's is tighter
 */
export interface RoughPreview { readonly degree: number; readonly rtol: number }

/** rtol 0: the plan's own. */
export const DEFAULT_PREVIEW: RoughPreview = { degree: 20, rtol: 0 };

/** What previews fly on a page of this address; null: as the scored replay. */
export function roughPreview(search: string): RoughPreview | null {
  const asked = new URLSearchParams(search).get('preview') ?? '';
  if (asked === 'off') return null;
  const m = /^(\d{1,2})(?:,(1e-\d{1,2}))?$/.exec(asked);
  const degree = Number(m?.[1]);
  const rtol = Number(m?.[2] ?? 0);
  return m && degree >= 2 && degree <= 50 && rtol <= 1e-6 ? { degree, rtol } : DEFAULT_PREVIEW;
}
