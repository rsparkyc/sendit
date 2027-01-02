/** The toolbar's buttons, in order: what a flight is, how the burn is tuned, what comes of it, what the map shows; last, the app itself. */
import type { Tool } from './toolbar';

export const TOOLS: readonly Tool[] = [
  { id: 'mission', group: 'flight', label: 'Mission', icon: 'M6 21V4M6 5h11l-3 4 3 4H6', title: 'Pick a mission; its objectives and score' },
  { id: 'launch', group: 'flight', label: 'Launch', icon: 'M12 3v13M7 8l5-5 5 5M5 21h14', title: 'Where, when and how the flight starts' },
  { id: 'vehicle', group: 'flight', label: 'Vehicle', icon: 'M9 21V9c0-3 1.5-5 3-6 1.5 1 3 3 3 6v12zM9 14h6', title: 'The stages and the spacecraft' },
  { id: 'burn', group: 'burn', label: 'Burns', icon: 'M12 3l8 9-8 9-8-9z', title: 'The burns and separations of the plan, and the selected one in numbers; aim one for a flyby (or double-click it on the map)' },
  { id: 'planner', group: 'burn', label: 'Transfer', icon: 'M4 18C6 8 14 4 20 6M16 3l4 3-3 4M4 18h.01', title: 'Transfer planner: porkchop plots, flyby chains and course corrections' },
  { id: 'readouts', group: 'numbers', label: 'My readouts', icon: 'M4 6h16M4 12h10M4 18h13', title: 'The numbers you choose to keep in view' },
  { id: 'orbit', group: 'numbers', label: 'Orbit', icon: 'M3 12a9 5 0 1 0 18 0 9 5 0 1 0-18 0M12 12h.01', title: 'Everything about the orbit at the time cursor' },
  { id: 'target', group: 'numbers', label: 'Target', icon: 'M12 3v5M12 16v5M3 12h5M16 12h5M6 12a6 6 0 1 0 12 0 6 6 0 1 0-12 0', title: 'Compare your orbit with a planet or moon: planes, periods, distance' },
  { id: 'results', group: 'numbers', label: 'Results', icon: 'M5 13l4 4L19 7', title: 'How the flight ends, its events, Δv, share link and leaderboard' },
  { id: 'map', group: 'map', label: 'View', icon: 'M2.5 12C5 7.6 8.3 5.5 12 5.5s7 2.1 9.5 6.5c-2.5 4.4-5.8 6.5-9.5 6.5S5 16.4 2.5 12zM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0', title: 'What the map is centered on and what it draws; the date' },
  { id: 'settings', group: 'app', label: 'Settings', icon: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M7 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0', title: 'Preferences for the whole app: motion, units and time, your leaderboard key; how fast it runs here' },
];
