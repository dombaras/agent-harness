import { test } from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { Dialog } from '../../../components/ui/dialog';
import { BoardToolbar } from '../../../components/superadmin/backlog/BoardToolbar';
import { RowDetailBody } from '../../../components/superadmin/backlog/RowDetailDialog';
import { EMPTY_OPTIONS, flattenBoard, relatedByEpic, type BoardLike } from '../../../lib/backlog-view';

const en = JSON.parse(fs.readFileSync('messages/en.json', 'utf8')) as { Superadmin: Record<string, unknown> };

function render(node: React.ReactElement): string {
  return renderToString(
    React.createElement(NextIntlClientProvider, {
      locale: 'en',
      messages: { Superadmin: en.Superadmin },
      children: node,
    })
  );
}

const epics = [
  { key: 'devops', label: 'DevOps & platform ops', goal: 'ops' },
  { key: 'testing', label: 'Testing & QA', goal: 'qa' },
];

const board: BoardLike = {
  epics,
  inprogress: [{ id: 'F-2', epic: 'devops', task: 'wire deploy', handoff: '.agents/handoffs/F-2.md' }],
  queued: [{ id: 'F-3', priority: 'P2', epic: 'testing', task: 'add coverage', evidence: 'CI run 42' }],
  open: [{ id: 'F-1', priority: 'P1', epic: 'testing', task: 'fix flaky e2e', evidence: 'screenshot' }],
  frozen: [{ id: 'F-5', epic: 'testing', task: 'parked idea', condition: 'when volume grows' }],
  archive: [{ id: 'F-0', epic: 'devops', task: 'shipped thing', closed: 'shipped' }],
};

test('F-321 render: the triage toolbar renders its search, filters and result count (real messages resolve)', () => {
  const html = render(
    React.createElement(BoardToolbar, {
      options: EMPTY_OPTIONS,
      onChange: () => {},
      epics,
      shown: 2,
      total: 6,
    })
  );
  assert.match(html, /Search id, task, evidence, epic/, 'search placeholder resolves from en.json');
  assert.match(html, /All epics/, 'epic filter option renders');
  assert.match(html, /All priorities/, 'priority filter option renders');
  assert.match(html, /All statuses/, 'status filter option renders');
  assert.match(html, /Focus: continuation/, 'continuation focus toggle renders');
  assert.match(html, />2 of 6</, 'result count interpolates shown/total');
  assert.doesNotMatch(html, /MISSING_MESSAGE/, 'no missing translation key');
});

test('F-321 render: the row detail renders the task, evidence, related epic siblings and primary action', () => {
  const rows = flattenBoard(board);
  const row = rows.find((r) => r.id === 'F-1')!;
  const html = render(
    React.createElement(
      Dialog,
      { open: true },
      React.createElement(RowDetailBody, {
        row,
        epics,
        related: relatedByEpic(row, rows),
        onAction: async () => {},
        onArchive: () => {},
        onFreeze: () => {},
        onSelect: () => {},
      })
    )
  );
  assert.match(html, /F-1/, 'row id renders');
  assert.match(html, /fix flaky e2e/, 'task renders');
  assert.match(html, /screenshot/, 'evidence renders');
  assert.match(html, /Related in Testing/, 'related-items heading names the epic');
  assert.match(html, /F-3/, 'a same-epic sibling is listed as related');
  assert.doesNotMatch(html, /MISSING_MESSAGE/, 'no missing translation key');
});
