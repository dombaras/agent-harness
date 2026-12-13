// test-wiring-waived: executed by services/board package.json "test" (tsx --test src/lib/*.test.ts)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const boardRoot = process.cwd();
const layout = readFileSync(join(boardRoot, "src/app/layout.tsx"), "utf8");
const css = readFileSync(join(boardRoot, "src/app/console/console.css"), "utf8");

/** First hex value of a token inside the dark-mode `:root` block. */
function darkToken(name: string): string {
  const darkStart = css.indexOf("@media (prefers-color-scheme: dark)");
  assert.ok(darkStart >= 0, "console.css must declare a dark-mode block");
  const match = css.slice(darkStart).match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`));
  assert.ok(match, `expected a dark-mode --${name} hex token`);
  return match![1];
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const [r, g, b] = channels.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (high + 0.05) / (low + 0.05);
}

/**
 * The root layout used to hardcode `color:#111; background:#fafafa` on <body>
 * as inline styles, which outranked console.css's themed body rule. In dark
 * mode every element that inherited its color rendered near-black on the dark
 * navy surfaces — the unreadable Software Factory console. The theme must own
 * the body, so this asserts the cascade contract rather than a screenshot.
 */
test("CONSOLE-THEME: the root body defers color and background to the console theme", () => {
  assert.doesNotMatch(layout, /<body[^>]*\bstyle=/, "body must not carry inline color/background styles");
  assert.match(css, /body\s*\{[^}]*color:\s*var\(--c-fg\)/, "console.css must own the body text color");
  assert.match(css, /body\s*\{[^}]*background:\s*var\(--c-bg\)/, "console.css must own the body background");
});

test("CONSOLE-THEME: dark-mode text stays readable on dark surfaces", () => {
  assert.match(css, /color-scheme:\s*light dark/, "native controls and scrollbars must follow the theme");
  const ratio = contrastRatio(darkToken("c-fg"), darkToken("c-surface"));
  assert.ok(ratio >= 7, `dark --c-fg on --c-surface is ${ratio.toFixed(1)}:1; expected at least 7:1`);
});
