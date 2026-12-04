#!/usr/bin/env node
"use strict";
/*
 * feedback-learn — the learning half of the feedback loop (F-050 Phase 4).
 *
 * Extracted from scripts/feedback.js so the CLI stays under the quality gate's
 * file-length cap. Owns structured lessons, the playbook, and the triage eval.
 * Ledger state stays under the main checkout; the playbook is project memory.
 */

const fs = require("fs");
const path = require("path");

function lessonsFile(ctx) {
  return path.join(ctx.dir, "lessons.jsonl");
}

function recordLesson(ctx, item, lesson) {
  fs.mkdirSync(ctx.dir, { recursive: true });
  fs.appendFileSync(lessonsFile(ctx), JSON.stringify({ at: lesson.at, item_id: item.id, ...lesson }) + "\n");
}

function makeFeedbackLearn(deps) {
  const { lib, playbook, feedbackEval, helpers } = deps;
  const { readItems, writeItem, audit, nowIso, idMatch, targetId, need, readJsonFile } = helpers;

  /* Phase 4 closes the learning half of the loop: a resolved item must leave a
   * structured lesson and a guard. A product/security fix additionally needs an
   * existing regression-test file; the guard may be that file or an executable
   * gate command. Everything is flattened to one line by lib.buildLesson so a
   * lesson cannot forge a playbook heading. */
  function lessonFromFlags(flags, ctx, item) {
    if (!ctx.policy.lesson_required) return item.lesson || null;
    const built = lib.buildLesson(item, {
      cause: flags.cause,
      fix: flags.fix,
      guard: flags.guard,
      regression_test: flags["regression-test"],
      confidence: flags.confidence,
      at: nowIso(),
    });
    if (built.errors.length) {
      throw new Error(`lesson required — ${built.errors.join("; ")}\n  pass --cause "..." --fix "..." --guard <test-or-gate>`);
    }
    const guard = built.lesson.guard;
    const command = /^(npm|node|npx|pnpm|yarn|gh|bash|sh)\b/.test(guard);
    if (!command && !fs.existsSync(path.resolve(ctx.root, guard))) {
      throw new Error(`guard must be an existing regression test/gate path or a command: ${guard}`);
    }
    if (["product", "security"].includes(item.class)) {
      const test = built.lesson.regression_test || (!command ? guard : null);
      if (!test) throw new Error("product/security fixes need --regression-test <existing test file>");
      if (!fs.existsSync(path.resolve(ctx.root, test))) throw new Error(`regression test not found: ${test}`);
      built.lesson.regression_test = test;
    } else if (built.lesson.regression_test && !fs.existsSync(path.resolve(ctx.root, built.lesson.regression_test))) {
      throw new Error(`regression test not found: ${built.lesson.regression_test}`);
    }
    return built.lesson;
  }

  function cmdLesson(flags, ctx) {
    const item = idMatch(readItems(ctx.dir), targetId(flags, "lesson"));
    if (item.state !== "verifying") throw new Error(`lesson: ${item.id} is ${item.state}, not verifying`);
    const lesson = lessonFromFlags(flags, ctx, item);
    const at = nowIso();
    const next = { ...item, lesson, next_action: `lesson recorded — resolve with the green evidence: feedback resolve ${item.id} --evidence "..."` };
    writeItem(ctx.dir, next);
    recordLesson(ctx, item, lesson);
    audit(ctx.dir, { at, actor: "feedback", action: "lesson", item_id: item.id, signature: item.signature, policy: { guard: lesson.guard, regression_test: lesson.regression_test }, evidence_hash: null });
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "lesson", item: next }, null, 2));
    else console.log(`${item.id}: lesson recorded (guard ${lesson.guard}) — next: ${next.next_action}`);
    return 0;
  }

  function cmdPlaybook(flags, ctx) {
    const sub = flags._[1] || "list";
    const file = flags.playbook ? path.resolve(flags.playbook) : path.join(ctx.boardRoot, ".agents", "memory", "feedback-playbook.md");
    const text = playbook.load(file);
    const doc = playbook.parse(text);
    if (sub === "validate") {
      const errors = playbook.validate({ entries: doc.entries, cap: ctx.policy.playbook_cap });
      const expiredCount = doc.entries.filter((e) => playbook.expired(e, ctx.now)).length;
      if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "playbook", sub, file, entries: doc.entries.length, expired: expiredCount, errors }, null, 2));
      else {
        console.log(`playbook: ${doc.entries.length} entr${doc.entries.length === 1 ? "y" : "ies"} (cap ${ctx.policy.playbook_cap}), ${expiredCount} expired`);
        for (const e of errors) console.log(`  x ${e}`);
      }
      return errors.length ? 1 : 0;
    }
    if (sub === "list" || sub === "show") {
      const id = flags._[2];
      const entries = id ? [playbook.find(doc, id)].filter(Boolean) : doc.entries;
      if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "playbook", sub, file, entries }, null, 2));
      else if (!entries.length) console.log("playbook: empty");
      else for (const e of entries) console.log(`${e.marker} ${e.title}\n  guard: ${e.fields.guard} · reviewed_by ${e.fields.reviewed_by} · expires ${e.fields.expires_at}`);
      return entries.length ? 0 : 1;
    }
    if (sub === "promote") {
      const id = flags._[2] || flags.id;
      if (!id) throw new Error("playbook promote: pass an item id");
      const item = idMatch(readItems(ctx.dir), id);
      if (!item.lesson) throw new Error(`playbook promote: ${item.id} has no lesson — resolve it with --cause/--fix/--guard first`);
      if (!flags.by && !lib.playbookReady(item)) {
        throw new Error(`playbook promote: ${item.id} has one occurrence — needs a human reviewer (--by <who>) or a second confirming occurrence`);
      }
      const entry = playbook.entryFromLesson(item.lesson, {
        reviewedBy: flags.by || "recurrence",
        expiryDays: ctx.policy.playbook_expiry_days,
        now: ctx.now,
        title: item.title,
      });
      const result = playbook.upsert(text, entry, { cap: ctx.policy.playbook_cap, now: ctx.now });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, result.text);
      const at = nowIso();
      audit(ctx.dir, { at, actor: flags.by ? `human:${flags.by}` : "feedback:recurrence", action: "playbook-promote", item_id: item.id, signature: item.signature, policy: { replaced: result.replaced, pruned: result.pruned, entries: result.entries }, evidence_hash: null });
      if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "playbook", sub, file, entry, ...result }, null, 2));
      else console.log(`${item.id}: ${result.replaced ? "updated" : "promoted"} in ${file} (${result.entries} entries)`);
      return 0;
    }
    throw new Error(`playbook: unknown subcommand "${sub}" (list|show|promote|validate)`);
  }

  function cmdEval(flags, ctx) {
    const doc = readJsonFile(path.join(__dirname, "feedback-fixtures.json"), "eval fixtures");
    const result = feedbackEval.evaluate(doc, lib, ctx.now);
    const probes = feedbackEval.probes(doc, lib, ctx.now);
    const missed = probes.filter((p) => !p.caught);
    const ok = result.ok && missed.length === 0;
    if (flags.json) console.log(JSON.stringify({ schema: "feedback-cli/1", command: "eval", ok, checked: result.checked, failures: result.failures, probes }, null, 2));
    else {
      console.log(`feedback eval: ${result.checked} fixture(s) ${result.ok ? "pass" : "FAIL"}`);
      for (const f of result.failures.slice(0, 8)) console.log(`  x ${f.id} ${f.key}: expected ${f.want}, got ${f.got}`);
      for (const p of probes) console.log(`  probe ${p.name}: ${p.caught ? "caught" : "MISSED"} (${p.failures} failure(s))`);
    }
    return ok ? 0 : 1;
  }

  return { lessonFromFlags, cmdLesson, cmdPlaybook, cmdEval, recordLesson };
}

module.exports = { makeFeedbackLearn, lessonsFile, recordLesson };
