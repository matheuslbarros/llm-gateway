// Draws docs/session.svg: an animated session view for the README.
// It replays a short agent session the way the dashboard shows it; the numbers are written by hand.
// Run with: npm run readme:svg
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

const WIDTH = 960;
const LOOP_SECONDS = 15;
const END = 13.6;

const COLOR = {
  bg: "#0b0d10",
  panel: "#111418",
  raised: "#171b21",
  border: "#262b33",
  text: "#e6e8eb",
  muted: "#8a919c",
  faint: "#5c636e",
  blue: "#4f9cf9",
  green: "#4fc08d",
  purple: "#a48be0",
  amber: "#e3a63b",
  red: "#ef5b5b",
};

const SANS = 'ui-sans-serif,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif';
const MONO = 'ui-monospace,SFMono-Regular,Menlo,Consolas,"Liberation Mono",monospace';

const rules: string[] = [];
let ruleCount = 0;

function pct(seconds: number): string {
  return `${((seconds / LOOP_SECONDS) * 100).toFixed(3)}%`;
}

function escapeXml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

/** A class that fades an element in at `from` and out at `to` (seconds into the loop). */
function shown(from: number, to = END, fade = 0.25): string {
  const name = `v${ruleCount++}`;
  rules.push(
    `@keyframes ${name}{0%,${pct(from)}{opacity:0}${pct(from + fade)},${pct(to)}{opacity:1}${pct(to + fade)},100%{opacity:0}}`,
    `.${name}{opacity:0;animation:${name} ${LOOP_SECONDS}s linear infinite}`,
  );
  return `a ${name} ${to >= END ? "f" : "nf"}`;
}

/** A class that grows a bar from its left edge between `from` and `to`. */
function grow(from: number, to: number): string {
  const name = `g${ruleCount++}`;
  rules.push(
    `@keyframes ${name}{0%,${pct(from)}{transform:scaleX(0)}${pct(to)},${pct(END + 0.25)}{transform:scaleX(1)}100%{transform:scaleX(1)}}`,
    `.${name}{transform-box:fill-box;transform-origin:left center;transform:scaleX(0);animation:${name} ${LOOP_SECONDS}s ease-out infinite}`,
  );
  return `a ${name} gr`;
}

interface TextOptions {
  readonly size?: number;
  readonly color?: string;
  readonly mono?: boolean;
  readonly weight?: number;
  readonly anchor?: "start" | "end" | "middle";
  readonly className?: string;
}

function text(x: number, y: number, content: string, options: TextOptions = {}): string {
  const attributes = [
    `x="${x}"`,
    `y="${y}"`,
    `font-size="${options.size ?? 13}"`,
    `fill="${options.color ?? COLOR.text}"`,
    options.mono ? 'class="m"' : "",
    options.weight ? `font-weight="${options.weight}"` : "",
    options.anchor ? `text-anchor="${options.anchor}"` : "",
  ].filter(Boolean);
  const element = `<text ${attributes.join(" ")}>${escapeXml(content)}</text>`;
  return options.className ? `<g class="${options.className}">${element}</g>` : element;
}

/** A value that changes over time: each entry shows from its time until the next one. */
function staged(
  x: number,
  y: number,
  values: ReadonlyArray<readonly [number, string]>,
  options: TextOptions,
): string {
  return values
    .map(([from, value], index) => {
      const next = values[index + 1];
      return next
        ? text(x, y, value, { ...options, className: shown(from, next[0], 0.05) })
        : text(x, y, value, { ...options, className: shown(from) });
    })
    .join("");
}

function header(): string {
  let navX = 170;
  const nav = ["Projects", "Providers", "Prices", "Alerts"]
    .map((item) => {
      const element = text(navX, 36, item, { size: 14, color: COLOR.muted });
      navX += item.length * 7.4 + 28;
      return element;
    })
    .join("");
  return [
    `<rect width="${WIDTH}" height="${HEIGHT}" rx="12" fill="${COLOR.bg}"/>`,
    `<rect x="0.5" y="0.5" width="${WIDTH - 1}" height="${HEIGHT - 1}" rx="12" fill="none" stroke="${COLOR.border}"/>`,
    `<rect x="24" y="22" width="20" height="20" rx="5" fill="#1d2a3d"/>`,
    `<path d="M34 26 l5 6 -5 6 -5 -6z" fill="${COLOR.blue}"/>`,
    text(54, 37, "LLM Gateway", { size: 15, weight: 600 }),
    nav,
    text(WIDTH - 24, 36, "Study project · runs on your machine", {
      size: 12,
      color: COLOR.faint,
      anchor: "end",
    }),
    `<line x1="0" y1="60" x2="${WIDTH}" y2="60" stroke="${COLOR.border}"/>`,
    text(24, 88, "Projects / Sessions /", { size: 12, color: COLOR.muted }),
    text(24, 114, "What does calc.py do, and is anything wrong with it?", {
      size: 19,
      weight: 600,
    }),
    text(24, 136, "ses_a42b813aa7a2714c40afc147 · route fast", {
      size: 12,
      color: COLOR.faint,
      mono: true,
    }),
  ].join("");
}

function liveBadge(): string {
  const x = WIDTH - 110;
  return [
    `<rect x="${x}" y="98" width="86" height="28" rx="14" fill="${COLOR.panel}" stroke="${COLOR.border}"/>`,
    `<g class="${shown(0.2, 7.4)}"><circle class="pulse" cx="${x + 18}" cy="112" r="4" fill="${COLOR.green}"/>${text(x + 30, 117, "Live", { size: 12, color: COLOR.green })}</g>`,
    `<g class="${shown(7.6)}"><circle cx="${x + 18}" cy="112" r="4" fill="${COLOR.faint}"/>${text(x + 30, 117, "Finished", { size: 12, color: COLOR.muted })}</g>`,
  ].join("");
}

interface Tile {
  readonly label: string;
  readonly values: ReadonlyArray<readonly [number, string]>;
  readonly color?: string;
}

const TILES: readonly Tile[] = [
  {
    label: "COST",
    values: [
      [0, "$0.0000"],
      [2.3, "$0.0006"],
      [5.0, "$0.0011"],
      [7.1, "$0.0018"],
    ],
  },
  {
    label: "CALLS",
    values: [
      [0, "0"],
      [2.3, "1"],
      [5.0, "2"],
      [7.1, "3"],
    ],
  },
  {
    label: "TOOL STEPS",
    values: [
      [0, "0"],
      [2.6, "1"],
      [2.8, "2"],
      [3.0, "3"],
      [5.3, "4"],
      [5.5, "5"],
    ],
  },
  {
    label: "RETRIES",
    values: [
      [0, "0"],
      [3.9, "1"],
    ],
    color: COLOR.amber,
  },
  {
    label: "INPUT TOKENS",
    values: [
      [0, "0"],
      [2.3, "2.2k"],
      [5.0, "4.5k"],
      [7.1, "7.1k"],
    ],
  },
  {
    label: "CACHED",
    values: [
      [0, "0%"],
      [5.0, "33%"],
      [7.1, "43%"],
    ],
  },
];

function tiles(): string {
  const gap = 12;
  const width = (WIDTH - 48 - gap * (TILES.length - 1)) / TILES.length;
  return TILES.map((tile, index) => {
    const x = 24 + index * (width + gap);
    return [
      `<rect x="${x}" y="152" width="${width}" height="68" rx="8" fill="${COLOR.panel}" stroke="${COLOR.border}"/>`,
      text(x + 14, 175, tile.label, { size: 11, color: COLOR.muted }),
      staged(x + 14, 205, tile.values, { size: 21, mono: true, color: tile.color }),
    ].join("");
  }).join("");
}

function flag(): string {
  const x = 24;
  return [
    text(x, 252, "Flags", { size: 12, color: COLOR.muted }),
    `<g class="${shown(4.0)}">`,
    `<rect x="${x + 44}" y="236" width="108" height="24" rx="6" fill="#2a2113" stroke="#5a4520"/>`,
    text(x + 56, 252, "▲ Retry storm", { size: 12, color: COLOR.amber }),
    "</g>",
    `<g class="${shown(0, 3.8)}">${text(x + 44, 252, "none yet", { size: 12, color: COLOR.faint })}</g>`,
  ].join("");
}

// The session's own clock, in seconds, maps onto the bar area.
const SESSION_SECONDS = 6.4;
const BAR_LEFT = 470;
const BAR_RIGHT = WIDTH - 44;

function barX(sessionSeconds: number): number {
  return BAR_LEFT + (sessionSeconds / SESSION_SECONDS) * (BAR_RIGHT - BAR_LEFT);
}

type Row =
  | { readonly kind: "turn"; readonly at: number; readonly label: string }
  | {
      readonly kind: "call";
      readonly at: number;
      readonly model: string;
      readonly detail: string;
      readonly segments: ReadonlyArray<{
        readonly start: number;
        readonly end: number;
        readonly color: string;
        readonly from: number;
        readonly to: number;
      }>;
      readonly note?: { readonly at: number; readonly text: string; readonly color: string };
    }
  | {
      readonly kind: "tool";
      readonly at: number;
      readonly name: string;
      readonly args: string;
      readonly time: number;
    };

const ROWS: readonly Row[] = [
  { kind: "turn", at: 0.6, label: "What does calc.py do, and is anything wrong with it?" },
  {
    kind: "call",
    at: 1.0,
    model: "gpt-5.4-nano",
    detail: "2.2k → 90   $0.0006",
    segments: [{ start: 0, end: 2.37, color: COLOR.blue, from: 1.1, to: 2.3 }],
  },
  { kind: "tool", at: 2.6, name: "glob", args: '{"pattern": "**/calc.py"}', time: 2.4 },
  { kind: "tool", at: 2.8, name: "glob", args: '{"pattern": "**/*.py"}', time: 2.4 },
  { kind: "tool", at: 3.0, name: "ls", args: '{"path": null}', time: 2.4 },
  {
    kind: "call",
    at: 3.3,
    model: "gpt-5.4-nano → claude-haiku-5-5",
    detail: "2.3k → 69   $0.0005",
    segments: [
      { start: 2.45, end: 2.95, color: COLOR.red, from: 3.4, to: 3.8 },
      { start: 3.05, end: 4.25, color: COLOR.blue, from: 4.0, to: 5.0 },
    ],
    note: { at: 3.8, text: "503 · fell back", color: COLOR.amber },
  },
  { kind: "tool", at: 5.3, name: "read_file", args: '{"path": "test_calc.py"}', time: 4.3 },
  { kind: "tool", at: 5.5, name: "read_file", args: '{"path": "calc.py"}', time: 4.3 },
  {
    kind: "call",
    at: 5.8,
    model: "gpt-5.4-nano",
    detail: "2.6k → 170   $0.0007",
    segments: [{ start: 4.35, end: 6.08, color: COLOR.blue, from: 5.9, to: 7.1 }],
  },
];

const ROW_HEIGHT = 30;
const TIMELINE_TOP = 276;
const HEIGHT = TIMELINE_TOP + 76 + ROWS.length * ROW_HEIGHT + 28;

function timeline(): string {
  const panelHeight = HEIGHT - TIMELINE_TOP - 20;
  const parts = [
    `<rect x="24" y="${TIMELINE_TOP}" width="${WIDTH - 48}" height="${panelHeight}" rx="10" fill="${COLOR.panel}" stroke="${COLOR.border}"/>`,
    text(44, TIMELINE_TOP + 30, "Timeline", { size: 15, weight: 600 }),
  ];

  const legend: ReadonlyArray<readonly [string, string]> = [
    ["call", COLOR.blue],
    ["tool step", COLOR.green],
    ["retry or error", COLOR.red],
  ];
  let legendX = WIDTH - 44;
  for (const [label, color] of [...legend].reverse()) {
    const width = label.length * 6.6 + 22;
    legendX -= width;
    parts.push(
      `<rect x="${legendX}" y="${TIMELINE_TOP + 21}" width="12" height="8" rx="4" fill="${color}"/>`,
      text(legendX + 17, TIMELINE_TOP + 30, label, { size: 12, color: COLOR.muted }),
    );
  }

  const axisY = TIMELINE_TOP + 62;
  parts.push(
    `<line x1="24" y1="${TIMELINE_TOP + 46}" x2="${WIDTH - 24}" y2="${TIMELINE_TOP + 46}" stroke="${COLOR.border}"/>`,
    text(44, axisY, "STEP", { size: 11, color: COLOR.muted }),
  );
  for (const seconds of [0, 1.5, 3, 4.5, 6]) {
    const x = barX(seconds);
    parts.push(
      `<line x1="${x}" y1="${axisY + 10}" x2="${x}" y2="${HEIGHT - 24}" stroke="${COLOR.border}" stroke-dasharray="2 4"/>`,
      text(x, axisY, seconds === 0 ? "0 s" : `${seconds} s`, {
        size: 11,
        color: COLOR.faint,
        mono: true,
        anchor: "middle",
      }),
    );
  }

  ROWS.forEach((row, index) => {
    const y = axisY + 14 + index * ROW_HEIGHT;
    const middle = y + ROW_HEIGHT / 2;
    const items: string[] = [];
    if (row.kind === "turn") {
      items.push(
        `<rect x="25" y="${y}" width="${WIDTH - 50}" height="${ROW_HEIGHT}" fill="${COLOR.raised}"/>`,
        text(44, middle + 5, "Turn 1", { size: 13, weight: 600, color: COLOR.purple }),
        text(98, middle + 5, row.label, { size: 13, color: COLOR.muted }),
      );
    } else if (row.kind === "call") {
      items.push(
        `<rect x="44" y="${middle - 6}" width="12" height="12" rx="3" fill="none" stroke="${COLOR.blue}" stroke-width="1.5"/>`,
        text(64, middle + 5, row.model, { size: 13, weight: 500 }),
      );
      const finished = row.segments.at(-1)?.to ?? row.at;
      items.push(
        text(BAR_LEFT - 18, middle + 5, row.detail, {
          size: 11,
          color: COLOR.faint,
          mono: true,
          anchor: "end",
          className: shown(finished),
        }),
      );
      for (const segment of row.segments) {
        const x = barX(segment.start);
        const width = barX(segment.end) - x;
        items.push(
          `<rect class="${grow(segment.from, segment.to)}" x="${x}" y="${middle - 6}" width="${width}" height="12" rx="4" fill="${segment.color}"/>`,
        );
      }
      if (row.note) {
        const lastEnd = row.segments[0]?.end ?? 0;
        items.push(
          `<g class="${shown(row.note.at)}">${text(barX(lastEnd) - 2, middle - 10, row.note.text, { size: 10, color: row.note.color, mono: true, anchor: "end" })}</g>`,
        );
      }
    } else {
      items.push(
        `<path d="M50 ${middle + 5} l7 -7 m-2 -3 a4 4 0 1 0 5 5" fill="none" stroke="${COLOR.green}" stroke-width="1.5" stroke-linecap="round"/>`,
        text(68, middle + 5, row.name, { size: 13, color: COLOR.green, mono: true }),
        text(68 + row.name.length * 8 + 10, middle + 5, row.args, {
          size: 12,
          color: COLOR.faint,
          mono: true,
        }),
        `<rect x="${barX(row.time)}" y="${middle - 7}" width="3" height="14" rx="1.5" fill="${COLOR.green}"/>`,
      );
    }
    items.push(
      `<line x1="25" y1="${y + ROW_HEIGHT}" x2="${WIDTH - 25}" y2="${y + ROW_HEIGHT}" stroke="${COLOR.border}" stroke-opacity="0.6"/>`,
    );
    parts.push(`<g class="${shown(row.at)}">${items.join("")}</g>`);
  });

  return parts.join("");
}

function build(): string {
  const body = [header(), liveBadge(), tiles(), flag(), timeline()].join("\n");
  const style = [
    `text{font-family:${SANS};white-space:pre}`,
    `.m{font-family:${MONO}}`,
    "@keyframes pulse{0%,100%{opacity:1}50%{opacity:.25}}",
    ".pulse{animation:pulse 1.2s ease-in-out infinite}",
    ...rules,
    "@media (prefers-reduced-motion:reduce){.a,.pulse{animation:none!important}.f{opacity:1!important}.nf{opacity:0!important}.gr{transform:none!important}}",
  ].join("");
  const label =
    "The LLM Gateway dashboard replaying an agent session: three model calls and five tool steps appear on a timeline, one call fails with a 503 and falls back to another provider, the cost and token totals add up, and a Retry storm flag appears.";
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" role="img" aria-label="${label}">`,
    `<style>${style}</style>`,
    body,
    "</svg>",
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  try {
    const directory = join(import.meta.dirname, "..", "docs");
    await mkdir(directory, { recursive: true });
    const file = join(directory, "session.svg");
    await writeFile(file, build());
    console.log(`Wrote ${file}`);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

await main();
