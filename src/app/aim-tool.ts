/**
 * "Aim for a flyby…" in the Burns window: adjust the selected burn, one still ahead, so the flight passes a body at a chosen
 * height (corrector.ts, in the planner's worker; the planner itself may be closed). Folded away until asked for.
 *
 * A result belongs to the burn it was worked out for and shows only with that burn, wherever edits move it. Another burn
 * can be selected while one is being worked out: a line then says which, and leads back to it.
 */
import type { Corrector } from './corrector';
import { el, fillBodySelect } from './dom';
import { burnsIgnited } from './flight';
import type { MissionPlan } from './mission-layer';
import { burnLabel } from './node-names';
import { followBurn } from './nodes';
import { BODIES } from './physics';
import { Canceled, type PlannerClient } from './planner-client';
import { button, field2, FlybyDistance, fold, PassSidePicker, Progress, Stale, type ChainSide } from './planner-widgets';
import type { FlybyTarget } from './protocol';
import type { AppState, Store } from './store';
import { hydrateTimes, timeHtml } from './time-el';

export class AimTool {
  /** Opens and closes the form. */
  readonly button = el('button', { className: 'ui-btn small', type: 'button', textContent: 'Aim for a flyby…', title: 'Adjust this burn, which has not fired yet, so the flight passes a body at the height you choose' });
  readonly root = el('div', { className: 'aim-tool' });
  private readonly body = el('select', { className: 'ui-input', title: 'Flyby body' });
  private readonly alt = new FlybyDistance(300, () => this.body.value);
  private readonly side = new PassSidePicker();
  private readonly go = button('Aim this burn', () => void this.run(), 'primary');
  private readonly progress: Progress;
  private readonly out = el('div', { className: 'pl-result' });
  private readonly stale = new Stale(this.out);
  private readonly elsewhereText = el('span');
  private readonly elsewhere = el('div', { className: 'aim-elsewhere', role: 'status' }, this.elsewhereText,
    button('Show', () => { if (this.owner?.at != null) this.store.set({ selectedNode: this.owner.at, selectedSeparation: null }); }, 'small'));
  private open = false;
  private running = false;
  /** Finished while another burn was selected, and not looked at yet. */
  private unseen = false;
  /** The burn the result (or the work under way) is for: its index in `plan`, and in the plan as it is now (null: gone). */
  private owner: { plan: MissionPlan; burn: number; at: number | null } | null = null;

  constructor(private readonly store: Store<AppState>, private readonly corrector: Corrector, private readonly client: PlannerClient) {
    fillBodySelect(this.body, (i) => BODIES[i].id);
    this.body.value = 'moon';
    this.body.addEventListener('change', () => this.alt.bodyChanged());
    this.progress = new Progress(() => this.client.cancel());
    this.alt.field.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !this.go.disabled) void this.run(); });
    this.root.append(
      el('div', { className: 'aim-form' }, field2('Body', this.body), this.alt.root, field2('Pass', this.side.select), this.go, this.side.angleField),
      this.alt.low, this.elsewhere, this.progress.root, this.out,
      fold('How this works', el('div', { className: 'hint', textContent: 'Changes this burn (direction, duration, start time) so the real N-body trajectory passes the body at the altitude you ask for. Earlier burns are not touched; later burns are ignored while aiming, so aim for an encounter before the next burn. It is for a burn that has not fired yet. No burn goes exactly as planned: once it has fired, Correct course plans a new burn for what it missed by.' })));
    this.button.onclick = () => {
      this.open = !this.open;
      this.sync();
      if (this.open) this.root.scrollIntoView({ block: 'nearest' });
    };
    store.subscribe((s, p) => this.changed(s, p));
    this.sync();
  }

  /** Offer each flyby of the last chain checked, on the side that turns toward its next body. */
  setChain(sides: ChainSide[]): void {
    this.side.setChain(sides);
  }

  private changed(s: AppState, p: AppState): void {
    if (s.missionId !== p.missionId) {
      this.owner = null;
      this.stale.clear();
    } else if (s.plan !== p.plan) {
      const o = this.owner;
      if (o) o.at = s.plan === o.plan ? o.burn : o.at === null ? null : followBurn(p.plan.burns, s.plan.burns, o.at);
      this.stale.check(s.plan);
    }
    if (s.plan !== p.plan || s.missionId !== p.missionId || s.selectedNode !== p.selectedNode || s.nodeNames !== p.nodeNames) this.sync();
  }

  private sync(): void {
    const s = this.store.get();
    const i = s.selectedNode;
    const offered = i !== null && i >= burnsIgnited(s.plan) && i < s.plan.burns.length;
    this.button.hidden = !offered;
    this.button.setAttribute('aria-expanded', String(this.open));
    this.root.hidden = !offered || !this.open;
    this.go.disabled = this.running;
    const at = this.owner?.at ?? null;
    const mine = at !== null && at === i;
    if (mine && !this.root.hidden && !this.running) this.unseen = false;
    this.out.hidden = !mine;
    this.elsewhere.hidden = mine || at === null || !(this.running || this.unseen);
    if (at !== null) this.elsewhereText.textContent = `${burnLabel(s.nodeNames, at)}: ${this.running ? 'being aimed…' : this.out.dataset.applied === 'true' ? 'aimed.' : 'not aimed.'}`;
  }

  /** The pass asked for in the form. */
  private target(): FlybyTarget {
    return { body: this.body.value, altitude: this.alt.metersAlt(), theta: this.side.theta(), tArr: null };
  }

  private async run(burn = this.store.get().selectedNode, target = this.target()): Promise<void> {
    if (burn === null || this.running) return;
    const plan = this.store.get().plan;
    const owner = { plan, burn, at: burn as number | null };
    this.owner = owner;
    this.running = true;
    this.unseen = false;
    delete this.out.dataset.applied;
    this.sync();
    try {
      await this.corrector.correct(burn, target, this.stale,
        (job, ta, tb) => this.client.run(job, ta, tb, (label, done, total) => this.progress.show(label, done, total)).catch((e: Error) => {
          if (e instanceof Canceled) return null;
          throw e;
        }).finally(() => this.progress.hide()),
        {
          date: (t) => timeHtml(t - plan.epoch),
          keepSelection: true,
          again: (b) => void this.run(b, target),
          split: (first) => { if (this.owner) Object.assign(this.owner, { plan: this.store.get().plan, burn: first, at: first }); this.sync(); },
        });
    } finally {
      this.running = false;
      hydrateTimes(this.out);
      if (this.owner === owner) {
        if (owner.at !== null) Object.assign(owner, { plan: this.store.get().plan, burn: owner.at });
        this.unseen = true;
      } else this.stale.clear(); // (another mission was opened meanwhile)
      this.sync();
      if (!this.out.hidden && !this.root.hidden) this.out.scrollIntoView({ block: 'nearest' });
    }
  }
}
