#!/usr/bin/env node
"use strict";
/*
 * feedback-playbook — the curated, reviewed lesson store for the feedback loop
 * (F-050 Phase 4). It is deliberately small: markdown that a human can read and
 * review, with a parser strict enough that a promotion cannot silently produce
 * an unguarded entry. The store is capped and expires; it is not a transcript
 * log. Promotion requires a human reviewer (`--by`) or a second confirming
 * occurrence (`lib.playbookReady`).
 */

const fs = require("fs");
const path = require("path");
const lib = require("./feedback-lib.js");

const SCHEMA = "feedback-playbook/1";
const DEFAULT_FILE = path.join(".agents", "memory", "feedback-playbook.md");
const MARKER_RE = /^##\s+(\[feedback:[a-z]+:[0-9a-f]{8}\])\s+—\s+(.+)$/;
const FIELD_RE = /^-\s+([a-z_]+):\s*(.*)$/;
const REQUIRED = ["signature", "source", "class", "cause", "fix", "guard", "reviewed_by", "resolved_at", "expires_at", "confidence"];

const HEADER = `# Feedback playbook

Curated, reviewed lessons from resolved feedback items (schema \`${SCHEMA}\`).
An entry is promoted only after human review or a second confirming occurrence,
always names the guard that prevents recurrence, and expires unless refreshed.
Run \`node scripts/feedback.js playbook validate\` after editing.
`;

function defaultFile(root) {
  return path.join(root, DEFAULT_FILE);
}

function parse(text) {
  const entries = [];
  let current = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    const heading = MARKER_RE.exec(line);
    if (heading) {
      current = { marker: heading[1], title: heading[2].trim(), fields: {} };
      entries.push(current);
      continue;
    }
    if (/^##\s/.test(line)) {
      current = null;
      continue;
    }
    if (!current) continue;
    const field = FIELD_RE.exec(line);
    if (field) current.fields[field[1]] = field[2].trim();
  }
  for (const entry of entries) {
    entry.signature = entry.fields.signature || null;
    entry.sig8 = entry.signature ? entry.signature.slice(0, 8) : null;
    entry.source = entry.fields.source || null;
    entry.class = entry.fields.class || null;
  }
  return { schema: SCHEMA, entries, errors: validate({ schema: SCHEMA, entries }) };
}

function validate(doc) {
  const errors = [];
  if (!doc || !Array.isArray(doc.entries)) return ["playbook: missing entries"];
  const cap = Number(doc.cap) || 0;
  if (cap && doc.entries.length > cap) errors.push(`playbook: ${doc.entries.length} entries exceed the cap of ${cap}`);
  const signatures = new Set();
  const markers = new Set();
  for (const entry of doc.entries) {
    const label = entry.marker || entry.signature || "(entry)";
    for (const key of REQUIRED) {
      if (!entry.fields || !String(entry.fields[key] || "").trim()) errors.push(`${label}: missing ${key}`);
    }
    const signature = entry.fields && entry.fields.signature;
    if (signature) {
      if (signatures.has(signature)) errors.push(`${label}: duplicate signature ${signature}`);
      signatures.add(signature);
      const marker = entry.marker || "";
      if (!marker.endsWith(`:${signature.slice(0, 8)}]`)) errors.push(`${label}: marker does not match signature ${signature.slice(0, 8)}`);
    }
    if (markers.has(entry.marker)) errors.push(`${label}: duplicate marker`);
    markers.add(entry.marker);
    if (entry.fields && entry.fields.confidence && !lib.CONFIDENCES.includes(entry.fields.confidence)) {
      errors.push(`${label}: confidence must be ${lib.CONFIDENCES.join("|")}`);
    }
    for (const key of ["resolved_at", "expires_at"]) {
      const value = entry.fields && entry.fields[key];
      if (value && !Number.isFinite(Date.parse(value))) errors.push(`${label}: ${key} is not a date (${value})`);
    }
  }
  return errors;
}

function expired(entry, now) {
  const at = Date.parse(now || new Date().toISOString());
  const expires = Date.parse(entry && entry.fields && entry.fields.expires_at);
  return Number.isFinite(expires) && expires < at;
}

function entryFromLesson(lesson, opts = {}) {
  const days = Number.isInteger(opts.expiryDays) ? opts.expiryDays : 180;
  const at = Date.parse(lesson.at || opts.now || new Date().toISOString());
  const resolved = new Date(Number.isFinite(at) ? at : Date.now()).toISOString().slice(0, 10);
  const expires = new Date((Number.isFinite(at) ? at : Date.now()) + days * 86400000).toISOString().slice(0, 10);
  return {
    marker: `[feedback:${lesson.source}:${lesson.sig8}]`,
    title: String(opts.title || lesson.cause || lesson.signature).slice(0, 120),
    fields: {
      signature: lesson.signature,
      source: lesson.source,
      class: lesson.class,
      cause: lesson.cause,
      fix: lesson.fix,
      guard: lesson.guard,
      regression_test: lesson.regression_test || "",
      reviewed_by: opts.reviewedBy || "recurrence",
      resolved_at: resolved,
      expires_at: expires,
      confidence: lesson.confidence,
    },
  };
}

function render(doc, opts = {}) {
  const cap = Number.isInteger(opts.cap) ? opts.cap : 50;
  const now = opts.now || new Date().toISOString();
  const entries = (doc.entries || [])
    .filter((entry) => !expired(entry, now))
    .sort((a, b) => String(b.fields.resolved_at).localeCompare(String(a.fields.resolved_at)))
    .slice(0, cap);
  const body = entries.map((entry) => {
    const fields = REQUIRED.filter((key) => entry.fields[key] && key !== "signature").map((key) => `- ${key}: ${entry.fields[key]}`);
    return `## ${entry.marker} — ${entry.title}\n- signature: ${entry.fields.signature}\n${fields.join("\n")}`;
  });
  return `${HEADER}\n${body.join("\n\n")}\n`;
}

/* Replace an existing signature, prune expired entries, and enforce the cap by
 * keeping the most recently resolved lessons. Returns the rendered text plus a
 * small audit record so the CLI can print what changed. */
function upsert(text, entry, opts = {}) {
  const parsed = parse(text);
  const before = parsed.entries.length;
  const kept = parsed.entries.filter((e) => e.fields.signature !== entry.fields.signature);
  if (kept.length !== before) return { text: render({ entries: [...kept, entry] }, opts), replaced: true, pruned: 0, entries: kept.length + 1 };
  const pruned = parsed.entries.filter((e) => expired(e, opts.now)).length;
  return { text: render({ entries: [...kept, entry] }, opts), replaced: false, pruned, entries: kept.length + 1 };
}

function find(doc, id) {
  const needle = String(id || "");
  return (doc.entries || []).find((entry) => entry.marker === needle || entry.signature === needle || (entry.sig8 && entry.sig8 === needle)) || null;
}

function load(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : HEADER;
}

module.exports = { SCHEMA, DEFAULT_FILE, HEADER, REQUIRED, defaultFile, parse, validate, expired, entryFromLesson, render, upsert, find, load };
