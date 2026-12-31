/**
 * The shared controls page (/controls.html): every shared control of the app on one page, live, for whoever checks
 * that they look like one family or needs one for the next feature. The app has no link to it.
 *
 * It uses the app's own classes, functions and CSS. A new shared control (a `ui-` family in window.css) gets a place
 * here: e2e/controls-page.e2e.ts fails until it has one.
 *
 * The page holds itself once more in a frame (`?stage`), where the app's Layout runs its windows: they go by the
 * browser window's edges, which there are the frame's.
 */
import '../app/style.css';
import '../app/window.css';
import '../app/planner.css';
import './controls.css';
import { ownSelects } from '../app/select-list';
import { showPage } from './page';
import { showStage } from './stage';

ownSelects();
const root = document.getElementById('controls')!;
if (new URLSearchParams(location.search).has('stage')) showStage(root);
else showPage(root);
