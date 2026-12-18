'use strict';

/*
 * Draws the dashboard widget previews as Homey's guideline 1.10 asks: simple shapes,
 * no text, few colors, transparent background, 1024x1024, light and dark.
 * The shapes follow the widget's layout: header with status pill, COP and power graph,
 * temperature tiles and mode chips.
 *
 *   node scripts/widget-preview.js            writes the SVG files to docs/widget-preview/
 *   node scripts/widget-preview.js --png      also writes the PNG files; needs
 *                                             @resvg/resvg-js (not a project dependency),
 *                                             found through NODE_PATH
 *   node scripts/widget-preview.js --widget hotwater   another widget instead of the status
 *                                             widget (widgets/<name>/): hotwater, cost, zones,
 *                                             control, efficiency, health, alarms, solar
 */

const fs = require('fs');
const path = require('path');

const SIZE = 1024;
const WIDGET = process.argv.includes('--widget') ? process.argv[process.argv.indexOf('--widget') + 1] : 'status';
const WIDGETS = ['status', 'hotwater', 'cost', 'zones', 'control', 'efficiency', 'health', 'alarms', 'solar'];
if (!WIDGETS.includes(WIDGET)) {
  console.error(`Usage: node scripts/widget-preview.js [--png] [--widget ${WIDGETS.join('|')}]`);
  process.exit(1);
}
const OUT = path.join(__dirname, '..', 'widgets', WIDGET);
// The SVG sources go to docs/, which isn't part of the app package.
const SVG_OUT = path.join(__dirname, '..', 'docs', 'widget-preview');

// The widget's accent (see widgets/status/public/index.html) and three neutrals.
const THEMES = {
  light: {
    accent: '#00876A', soft: '#C4E3DB', tile: '#DADDE2', bar: '#A6ACB4', strong: '#5C636B',
  },
  dark: {
    accent: '#26A882', soft: '#1F4A3E', tile: '#454950', bar: '#6E747C', strong: '#C9CDD2',
  },
};

const rect = (x, y, width, height, radius, fill) => (
  `  <rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}" fill="${fill}"/>`
);
const circle = (cx, cy, r, fill) => `  <circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;
// A rounded bar standing for a line of text.
const pill = (x, y, width, height, fill) => rect(x, y, width, height, height / 2, fill);

function wrap(shapes) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`,
    ...shapes,
    '</svg>',
    '',
  ].join('\n');
}

// The hot water widget: name and state, the temperature with its progress bar, two lines
// of facts and the boost button.
function hotWater(theme) {
  const {
    accent, soft, tile, bar, strong,
  } = theme;
  return wrap([
    pill(96, 104, 300, 52, strong),
    pill(640, 100, 288, 60, tile),
    circle(676, 130, 15, accent),
    pill(710, 118, 180, 24, bar),

    // The temperature and its label.
    rect(96, 236, 360, 150, 40, strong),
    pill(96, 420, 240, 28, bar),

    // Progress from cold to the target, and the target.
    pill(96, 520, 832, 44, tile),
    pill(96, 520, 600, 44, accent),

    // Facts.
    pill(96, 624, 420, 28, bar),
    pill(96, 684, 520, 28, bar),

    // Boost button.
    rect(96, 780, 380, 100, 50, soft),
    pill(140, 816, 292, 28, accent),
  ]);
}

// The other widgets share the header (name and state) and are otherwise a few shapes each.
const header = ({ strong, tile, accent, bar }) => [
  pill(96, 104, 300, 52, strong),
  pill(640, 100, 288, 60, tile),
  circle(676, 130, 15, accent),
  pill(710, 118, 180, 24, bar),
];

const DRAWINGS = {
  // Big cost, two tiles, two lines of facts.
  cost: (theme) => {
    const { tile, bar, strong, accent } = theme;
    return wrap([
      ...header(theme),
      rect(96, 236, 420, 150, 40, strong),
      pill(96, 420, 240, 28, bar),
      rect(96, 500, 400, 170, 36, tile), pill(140, 550, 220, 44, strong), pill(140, 620, 160, 24, bar),
      rect(528, 500, 400, 170, 36, tile), pill(572, 550, 220, 44, strong), pill(572, 620, 160, 24, bar),
      pill(96, 740, 440, 28, bar), pill(96, 800, 360, 28, bar),
      circle(880, 330, 36, accent),
    ]);
  },
  // Two zones: room temperature, minus and plus buttons.
  zones: (theme) => {
    const { tile, bar, strong, soft, accent } = theme;
    const out = [...header(theme)];
    for (const y of [250, 560]) {
      out.push(
        pill(96, y, 220, 28, bar),
        rect(96, y + 60, 300, 120, 34, strong),
        circle(560, y + 120, 56, soft), pill(534, y + 112, 52, 16, accent),
        pill(640, y + 100, 120, 40, strong),
        circle(840, y + 120, 56, soft), pill(814, y + 112, 52, 16, accent), rect(832, y + 94, 16, 52, 8, accent),
        pill(96, y + 220, 832, 8, tile),
      );
    }
    return wrap(out);
  },
  // Value tiles and a row of buttons.
  control: (theme) => {
    const { tile, bar, strong, soft, accent } = theme;
    const out = [...header(theme)];
    for (const x of [96, 392, 688]) out.push(rect(x, 240, 240, 190, 36, tile), pill(x + 36, 300, 140, 44, strong), pill(x + 36, 372, 120, 24, bar));
    for (const [x, y, w] of [[96, 520, 300], [430, 520, 300], [96, 650, 360], [490, 650, 300]]) {
      out.push(pill(x, y, w, 96, soft), circle(x + 52, y + 48, 20, accent), pill(x + 96, y + 34, w - 150, 28, accent));
    }
    out.push(pill(96, 830, 640, 24, bar));
    return wrap(out);
  },
  // Big COP, a line of comparison, tiles and a bar chart.
  efficiency: (theme) => {
    const { tile, bar, strong, accent } = theme;
    const out = [...header(theme), rect(96, 224, 308, 116, 34, strong), pill(96, 372, 240, 28, bar), pill(96, 430, 300, 28, bar)];
    for (const x of [96, 392, 688]) out.push(rect(x, 500, 240, 130, 32, tile), pill(x + 36, 540, 120, 36, strong), pill(x + 36, 596, 100, 20, bar));
    const heights = [150, 190, 130, 210, 170, 230, 180, 200, 160, 220, 190, 240];
    heights.forEach((h, i) => out.push(rect(96 + i * 70, 880 - h, 52, h, 14, accent)));
    out.push(rect(96, 884, 832, 6, 3, bar));
    return wrap(out);
  },
  // A grid of tiles and two lines.
  health: (theme) => {
    const { tile, bar, strong, accent } = theme;
    const out = [...header(theme)];
    let i = 0;
    for (const y of [236, 416, 596]) {
      for (const x of [96, 528]) {
        out.push(rect(x, y, 400, 150, 36, tile), pill(x + 40, y + 36, 200, 44, strong), pill(x + 40, y + 104, 160, 22, bar));
        if (i === 4) out.push(circle(x + 340, y + 58, 22, accent));
        i += 1;
      }
    }
    out.push(pill(96, 810, 520, 26, bar), pill(96, 870, 420, 26, bar));
    return wrap(out);
  },
  // A count and a list of alarms with a button.
  alarms: (theme) => {
    const { bar, strong, soft, accent } = theme;
    const out = [...header(theme), rect(96, 236, 150, 130, 36, strong), pill(96, 400, 300, 28, bar)];
    [480, 580, 680].forEach((y) => out.push(pill(96, y, 150, 26, bar), pill(280, y, 620, 26, strong)));
    out.push(pill(96, 810, 420, 96, soft), circle(148, 858, 20, accent), pill(192, 844, 270, 28, accent));
    return wrap(out);
  },
  // A state line, tiles and one button.
  solar: (theme) => {
    const { tile, bar, strong, soft, accent } = theme;
    const out = [...header(theme), circle(150, 300, 54, accent), pill(240, 270, 440, 60, strong), pill(96, 420, 300, 28, bar)];
    for (const x of [96, 392, 688]) out.push(rect(x, 520, 240, 170, 36, tile), pill(x + 36, 576, 130, 44, strong), pill(x + 36, 646, 120, 22, bar));
    out.push(pill(96, 780, 420, 96, soft), circle(148, 828, 20, accent), pill(192, 814, 270, 28, accent));
    return wrap(out);
  },
};

function svg(theme) {
  const {
    accent, soft, tile, bar, strong,
  } = theme;
  const line = 'M 520 380 L 586 380 L 636 262 L 716 250 L 790 280 L 862 266 L 928 286';

  const shapes = [
    // Header: name and status pill.
    pill(96, 104, 300, 52, strong),
    pill(716, 100, 212, 60, tile),
    circle(752, 130, 15, accent),
    pill(786, 118, 110, 24, bar),

    // The large COP value with its label.
    rect(96, 224, 308, 116, 34, strong),
    pill(96, 372, 240, 28, bar),

    // Power graph of the last hour.
    `  <path d="${line} L 928 404 L 520 404 Z" fill="${soft}"/>`,
    `  <path d="${line}" fill="none" stroke="${accent}" stroke-width="18" stroke-linecap="round" stroke-linejoin="round"/>`,
    circle(928, 286, 20, accent),
  ];

  // Two rows of temperature tiles, each with a symbol and a value.
  for (const y of [468, 638]) {
    for (const x of [96, 528]) {
      shapes.push(
        rect(x, y, 400, 140, 36, tile),
        circle(x + 72, y + 70, 30, bar),
        pill(x + 144, y + 50, 200, 40, strong),
      );
    }
  }

  // Active modes.
  for (const x of [96, 460]) {
    shapes.push(
      pill(x, 840, 332, 84, soft),
      circle(x + 52, 882, 22, accent),
      pill(x + 96, 868, 190, 28, accent),
    );
  }

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">`,
    ...shapes,
    '</svg>',
    '',
  ].join('\n');
}

const png = process.argv.includes('--png');
// eslint-disable-next-line n/no-missing-require
const Resvg = png ? require(require.resolve('@resvg/resvg-js', { paths: (process.env.NODE_PATH || '').split(path.delimiter) })).Resvg : null;

for (const [name, theme] of Object.entries(THEMES)) {
  let drawing;
  if (DRAWINGS[WIDGET]) drawing = DRAWINGS[WIDGET](theme);
  else drawing = WIDGET === 'hotwater' ? hotWater(theme) : svg(theme);
  fs.mkdirSync(SVG_OUT, { recursive: true });
  fs.writeFileSync(path.join(SVG_OUT, `${WIDGET === 'status' ? '' : `${WIDGET}-`}preview-${name}.svg`), drawing);
  if (Resvg) fs.writeFileSync(path.join(OUT, `preview-${name}.png`), new Resvg(drawing).render().asPng());
  console.log(`preview-${name}: ${png ? 'svg and png' : 'svg'}`);
}
