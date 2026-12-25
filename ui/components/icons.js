// @ts-check
/** Inline icons (24 × 24, drawn with strokes in the current text colour). Always decorative: the text says it. */

const NS = 'http://www.w3.org/2000/svg';

const PATHS = /** @type {Record<string, string[]>} */ ({
  home: ['M4 11l8-7 8 7', 'M6 10v10h12V10', 'M10 20v-6h4v6'],
  runs: ['M4 6h10', 'M4 12h16', 'M4 18h7', 'M18 4l3 2-3 2z'],
  inbox: ['M4 13l3-8h10l3 8v6H4z', 'M4 13h5l1 3h4l1-3h5'],
  projects: ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M4 7.5l8 4.5 8-4.5', 'M12 12v9'],
  workflows: ['M4 4h6v5H4z', 'M14 15h6v5h-6z', 'M7 9v4a3 3 0 003 3h4'],
  capabilities: ['M9 4v5', 'M15 4v5', 'M6 9h12v3a6 6 0 01-12 0z', 'M12 18v3'],
  research: ['M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13z', 'M15.5 15.5L20 20'],
  lessons: ['M4 5h6a2 2 0 012 2v13a2 2 0 00-2-2H4z', 'M20 5h-6a2 2 0 00-2 2v13a2 2 0 012-2h6z'],
  backlog: ['M4 6h2', 'M9 6h11', 'M4 12h2', 'M9 12h11', 'M4 18h2', 'M9 18h7'],
  settings: ['M4 7h9', 'M17 7h3', 'M4 17h3', 'M11 17h9', 'M15 5v4', 'M9 15v4'],
  menu: ['M4 7h16', 'M4 12h16', 'M4 17h16'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  alert: ['M12 4l9 16H3z', 'M12 10v4', 'M12 17v.01'],
  info: ['M12 3a9 9 0 100 18 9 9 0 000-18z', 'M12 11v5', 'M12 8v.01'],
  play: ['M7 5l12 7-12 7z'],
  pause: ['M8 5v14', 'M16 5v14'],
  stop: ['M6 6h12v12H6z'],
  retry: ['M20 11a8 8 0 10-2.3 6.3', 'M20 5v6h-6'],
  up: ['M12 19V5', 'M6 11l6-6 6 6'],
  down: ['M12 5v14', 'M6 13l6 6 6-6'],
  right: ['M9 5l7 7-7 7'],
  left: ['M15 5l-7 7 7 7'],
  plus: ['M12 5v14', 'M5 12h14'],
  trash: ['M5 7h14', 'M10 4h4', 'M7 7l1 13h8l1-13'],
  download: ['M12 4v11', 'M7 10.5l5 5 5-5', 'M5 20h14'],
  external: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v6H4V6h6'],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  folder: ['M3 6h6l2 2h10v11H3z'],
  eye: ['M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z', 'M12 9.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z'],
  theme: ['M12 3a9 9 0 100 18 9 9 0 000-18z', 'M12 3v18', 'M12 8h7.5', 'M12 13h8.5', 'M12 18h5'],
  clock: ['M12 3a9 9 0 100 18 9 9 0 000-18z', 'M12 7v5l3.5 2'],
  key: ['M8 11a4 4 0 100 8 4 4 0 000-8z', 'M11 12l8-8', 'M16 7l3 3'],
  edit: ['M5 19l1-4L16 5l3 3L9 18z'],
});

/** @param {string} name @param {string} [className] @returns {SVGElement} */
export function icon(name, className = 'icon') {
  const svg = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({
    viewBox: '0 0 24 24', class: className, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false',
  })) svg.setAttribute(k, v);
  for (const d of PATHS[name] ?? []) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}
