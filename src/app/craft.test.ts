import { describe, expect, it } from 'vitest';
import { decodePlan, encodePlan, planErrors, type MissionPlan } from './mission-layer';
import { conformance, craftPerformance, initialPlan, missionById, missionForLoadedPlan, siteRemoved, spacecraftIssues, withLaunch } from './missions';

describe('mission spacecraft', () => {
  const entry = missionById('lunar-flyby')!;
  const plan = initialPlan(entry, '00000000');

  it('a fresh mission plan conforms; a changed spacecraft does not and opens as sandbox with a notice', () => {
    expect(spacecraftIssues(entry, plan)).toEqual([]);
    expect(missionForLoadedPlan('lunar-flyby', plan)).toEqual({ missionId: 'lunar-flyby', notice: null });
    const other = { ...plan, spacecraft: { ...plan.spacecraft, wetMass: plan.spacecraft.wetMass + 1 } };
    const m = missionForLoadedPlan('lunar-flyby', other);
    expect(m.missionId).toBe('sandbox');
    expect(m.notice).toMatch(/not scored/);
    expect(missionForLoadedPlan('sandbox', other).notice).toBeNull();
  });

  it('a plan from a launch site that was removed opens in its mission with a notice, and does not fly until another is picked', () => {
    const from = (p: MissionPlan): MissionPlan => decodePlan(encodePlan({ ...p, start: { ...p.start, site: 'equator' } as MissionPlan['start'] })); // as a link carries it
    const old = from(plan);
    expect(missionForLoadedPlan('lunar-flyby', old)).toEqual({ missionId: 'lunar-flyby', notice: siteRemoved('equator') });
    expect(missionForLoadedPlan('sandbox', old)).toEqual({ missionId: 'sandbox', notice: siteRemoved('equator') });
    expect(planErrors(old).plan).toEqual([expect.stringMatching(/unknown launch site equator/)]);
    // Anything else wrong with it still sends it to Sandbox, and both reasons are given.
    const other = missionForLoadedPlan('lunar-flyby', { ...old, spacecraft: { ...old.spacecraft, wetMass: old.spacecraft.wetMass + 1 } });
    expect(other.missionId).toBe('sandbox');
    expect(other.notice).toContain(siteRemoved('equator'));
    expect(other.notice).toMatch(/not scored/);
    // Another site picked: a plan of the mission again.
    const picked = withLaunch(old, { ...entry.launch, site: 'kourou' });
    expect(conformance(entry, picked)).toEqual([]);
    expect(planErrors(picked).plan).toEqual([]);
  });

  it('reports thrust-to-weight and rocket-equation delta-v', () => {
    const [p] = craftPerformance({ wetMass: 30000, dryMass: 12000, engines: [{ thrust: 200e3, isp: 450 }] });
    expect(p.twr).toBeCloseTo(200e3 / (30000 * 9.80665), 6);
    expect(p.dv).toBeCloseTo(450 * 9.80665 * Math.log(2.5), 3);
  });
});
