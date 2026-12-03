import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { application } from '../src/http.js';
import { Store } from '../src/store.js';
import { samplePolicy } from '../src/sample.js';
import { fingerprint } from '../src/digest.js';
import { ranking } from '../src/awards.js';
import { assignmentView, personalQueue } from '../src/views.js';
import { panelAudit } from '../src/audit.js';
import { manuscriptAudit } from '../src/analysis.js';
import { coverage } from '../src/panels.js';
import {
  decisionBasis, errataBoard, errataDetail, errataForWork,
} from '../src/errata.js';
import type { Errata } from '../src/errata.js';
import type { Announcement, Decision, Panel } from '../src/model.js';
import { desk, fails, panel, score, submission } from './fixtures.js';

test('登记更正只改登记信息：任务代号、截止时间与有效票继承，评委端始终不见标题署名', t => {
  const f = desk();
  t.after(() => f.close());
  f.op('submit', 'Lark', 3, submission('ManuscriptA', { byline: '林岚署名' }));
  const group = panel(f, 'ManuscriptA', 65, 20).panel;
  score(f, group.assignments[0], 22, 92, 84);
  score(f, group.assignments[1], 23, 88, 86);
  const third = group.assignments[2];
  assert.equal(third.reviewer, 'Pine');

  const before = ranking(f.state)[0];
  assert.equal(before.version, 1);
  assert.equal(before.complete, 2);

  // 提出后、复核前，现行材料与排名完全不变。
  const ticket = f.op<Errata>('raiseErrata', 'Lark', 30, {
    id: 'ErrataTitle', work: 'ManuscriptA', title: '雾中的图书馆（校订）', byline: '林岚 著',
  });
  assert.equal(ticket.state, 'open');
  assert.equal(f.state.works[0].title, '雾中的图书馆');
  assert.equal(ranking(f.state)[0].score, before.score);
  fails(() => f.op('confirmErrata', 'Moss', 31, { id: 'ErrataTitle' }), 'not-authorized');

  const confirmed = f.op<Errata>('confirmErrata', 'Lark', 31, { id: 'ErrataTitle' });
  assert.equal(confirmed.state, 'confirmed');
  assert.equal(confirmed.confirmedVersion, 1);
  assert.deepEqual(confirmed.change?.dimensions.sort(), ['byline', 'title']);
  assert.equal(confirmed.change?.registrationOnly, true);
  assert.ok(confirmed.basis && /^[a-f0-9]{64}$/.test(confirmed.basis));

  const decided = f.op<Errata>('reviewErrata', 'Editor', 32, {
    id: 'ErrataTitle', decision: 'register', note: '馆藏题名与署名写法更正',
  });
  assert.equal(decided.state, 'registered');
  assert.equal(decided.appliedVersion, 1);
  assert.deepEqual(decided.patch?.title, { from: '雾中的图书馆', to: '雾中的图书馆（校订）' });

  // 现行登记信息已更正，但仍是同一版本、同一面板、同一批任务代号与截止时间。
  const work = f.state.works[0];
  assert.equal(work.version, 1);
  assert.equal(work.title, '雾中的图书馆（校订）');
  assert.equal(work.byline, '林岚 著');
  assert.equal(f.state.works.length, 1);
  assert.equal(f.state.panels.length, 1);
  const storedPanel = f.state.panels[0];
  assert.deepEqual(storedPanel.assignments.map(item => item.alias), group.assignments.map(item => item.alias));
  assert.deepEqual(storedPanel.assignments.map(item => item.due), [65, 65, 65]);
  assert.equal(f.state.ballots.length, 2);
  assert.deepEqual(coverage(f.state, storedPanel), { scored: 2, assigned: 1, missing: 0, ignored: 0 });

  // 匿名评委端在更正前后都看不到标题或作者写法。
  const view = assignmentView(f.state, third.reviewer, third.alias);
  const viewText = JSON.stringify(view);
  assert.match(viewText, /无署名的评阅文本/);
  for (const secret of ['雾中的图书馆', '校订', '林岚', 'Lark', 'Jun']) {
    assert.equal(viewText.includes(secret), false, '评委材料泄露登记写法：' + secret);
  }
  const queue = JSON.stringify(personalQueue(f.state, third.reviewer));
  for (const secret of ['雾中的图书馆', '校订', '林岚']) {
    assert.equal(queue.includes(secret), false);
  }

  // 原评委凭已发出的任务代号补交已有评阅，评分按同一面板继承。
  f.op('cast', third.reviewer, 35, { alias: third.alias, scores: { voice: 80, structure: 80 }, note: '补交' });
  const ranked = ranking(f.state)[0];
  assert.equal(ranked.complete, 3);
  assert.equal(ranked.score, 86.4); // voice 中位 88、structure 中位 84

  const decision = f.op<Decision>('freeze', 'Editor', 90, { id: 'AwardTitle' });
  assert.deepEqual(decision.rows.map(row => [row.work, row.version, row.result, row.complete, row.score]),
    [['ManuscriptA', 1, 'selected', 3, 86.4]]);
  const notice = f.op<Announcement>('announce', 'Editor', 92, { id: 'GazetteTitle', decision: 'AwardTitle' });
  assert.equal(notice.selected[0].title, '雾中的图书馆（校订）');
  assert.equal(notice.selected[0].byline, '林岚 著');

  // 勘误、匿名任务与定选依据可以互相核对。
  const basis = decisionBasis(f.state, 'Editor', 'AwardTitle');
  assert.equal(basis.rows[0].errata[0].id, 'ErrataTitle');
  assert.equal(basis.rows[0].errata[0].state, 'registered');
  assert.equal(basis.rows[0].basis.scored, 3);
  const livePanel = f.state.panels[0];
  assert.deepEqual(basis.rows[0].basis.assignments.filter(item => item.included).map(item => item.alias),
    livePanel.assignments.filter(item => item.terminal === 'scored').map(item => item.alias));
  const detail = errataDetail(f.state, 'Jun', 'ErrataTitle');
  assert.equal(detail.ticket.state, 'registered');
  assert.deepEqual(detail.inheritedBallots, basis.rows[0].basis.assignments.filter(i => i.included).map(i => i.alias));
  fails(() => errataDetail(f.state, 'Moss', 'ErrataTitle'), 'not-authorized');
  fails(() => errataDetail(f.state, 'Pine', 'ErrataTitle'), 'not-authorized');
  assert.equal(errataBoard(f.state, 'Editor').counts.registered, 1);
  fails(() => errataBoard(f.state, 'Lark'), 'not-authorized');
  const workErrata = errataForWork(f.state, 'Jun', 'ManuscriptA');
  assert.equal(workErrata.items.length, 1);
  const audit = manuscriptAudit(f.state, 'Editor', 'ManuscriptA');
  assert.ok(audit);
  assert.equal(audit.versions[0].errata[0].id, 'ErrataTitle');
  assert.equal(audit.versions[0].ballotCount, 3);
});

test('实质性新稿生成新版本：旧票可查但不用于新稿，窗口内重新分配后再定选', t => {
  const f = desk();
  t.after(() => f.close());
  f.op('submit', 'Lark', 2, submission());
  const old = panel(f, 'ManuscriptA', 70, 20).panel;
  score(f, old.assignments[0], 22, 100, 98);
  score(f, old.assignments[1], 23, 80, 83);
  // 两项票的中位：voice (100+80)/2=90，structure (98+83)/2=90.5。
  assert.equal(ranking(f.state)[0].score, 90.2);

  f.op('raiseErrata', 'Lark', 30, {
    id: 'ErrataText', work: 'ManuscriptA', text: '涉及情节重构的新正文。', title: '修订后的题名',
  });
  const confirmed = f.op<Errata>('confirmErrata', 'Lark', 31, { id: 'ErrataText' });
  assert.equal(confirmed.change?.registrationOnly, false);
  assert.ok(confirmed.change?.dimensions.includes('text'));

  const decided = f.op<Errata>('reviewErrata', 'Editor', 32, { id: 'ErrataText', decision: 'revise' });
  assert.equal(decided.state, 'revised');
  assert.equal(decided.resultingVersion, 2);

  const snap = f.state;
  assert.equal(snap.works.length, 2);
  assert.equal(snap.works[0].version, 1);
  assert.equal(snap.works[0].anonymousText, '无署名的评阅文本。');
  assert.equal(snap.works[1].version, 2);
  assert.equal(snap.works[1].anonymousText, '涉及情节重构的新正文。');
  assert.equal(snap.works[1].title, '修订后的题名');

  // 旧面板：已交票保留为 scored，未结任务被替换关闭。
  const oldPanel = snap.panels.find(item => item.work === 'ManuscriptA' && item.version === 1)!;
  assert.deepEqual(oldPanel.assignments.map(item => [item.terminal, item.ended !== undefined]),
    [['scored', true], ['scored', true], ['replaced', true]]);
  assert.equal(snap.ballots.length, 2);
  assert.equal(snap.ballots.every(ballot => ballot.version === 1), true);

  // 旧评分不能用于新稿：当前版本无面板、零有效票。
  const current = ranking(snap)[0];
  assert.equal(current.version, 2);
  assert.equal(current.result, 'incomplete');
  assert.equal(current.complete, 0);

  // 旧任务代号不能再交旧评。
  fails(() => f.op('cast', old.assignments[2].reviewer, 33,
    { alias: old.assignments[2].alias, scores: { voice: 1, structure: 1 }, note: '迟交' }), 'assignment-closed');

  // 旧记录按原版本与原编号仍可回查。
  const oldAudit = panelAudit(snap, 'Editor', 'ManuscriptA', 1);
  assert.equal(oldAudit.ballots.filter(row => row.consideration === 'included').length, 2);
  const manuscript = manuscriptAudit(snap, 'Editor', 'ManuscriptA');
  assert.ok(manuscript);
  assert.deepEqual(manuscript.versions.map(row => [row.version, row.ballotCount]), [[1, 2], [2, 0]]);

  // 还有时间：为新版本重新分配，不占用旧任务名额之外的任何继承关系。
  const next = f.op<{ panel: Panel }>('fillPanel', 'Editor', 40,
    { work: 'ManuscriptA', version: 2, due: 85 });
  assert.equal(next.panel.version, 2);
  assert.notEqual(next.panel.id, oldPanel.id);
  assert.equal(next.panel.assignments.length, 3);
  score(f, next.panel.assignments[0], 45, 80, 80);
  score(f, next.panel.assignments[1], 46, 80, 80);

  const decision = f.op<Decision>('freeze', 'Editor', 90, { id: 'AwardRevision' });
  assert.deepEqual(decision.rows.map(row => [row.version, row.result, row.complete, row.score]),
    [[2, 'selected', 2, 80]]);
  const notice = f.op<Announcement>('announce', 'Editor', 92, { id: 'GazetteRevision', decision: 'AwardRevision' });
  assert.equal(notice.selected[0].title, '修订后的题名');

  const detail = errataDetail(f.state, 'Editor', 'ErrataText');
  assert.equal(detail.basis.version, 2);
  assert.equal(detail.basis.scored, 2);
  assert.equal(detail.previousBasis?.version, 1);
  assert.equal(detail.previousBasis?.scored, 2);
  const basis = decisionBasis(f.state, 'Editor', 'AwardRevision');
  assert.equal(basis.rows[0].errata[0].resultingVersion, 2);
});

test('已过原评阅窗口的实质变更不能本届受理，登记更正仍可在定选前办理', t => {
  const f = desk();
  t.after(() => f.close());
  f.op('submit', 'Lark', 2, submission('LateWindow'));
  panel(f, 'LateWindow', 80, 20);
  f.op('raiseErrata', 'Lark', 80, { id: 'LateSub', work: 'LateWindow', text: '窗口外新正文' });
  f.op('confirmErrata', 'Lark', 81, { id: 'LateSub' });
  fails(() => f.op('reviewErrata', 'Editor', 90, { id: 'LateSub', decision: 'revise' }), 'errata-review-closed');
  assert.equal(f.state.works.length, 1);
  assert.equal(f.state.errata[0].state, 'confirmed');
  // 窗口外的实质申请由编辑驳回，不留待办。
  f.op<Errata>('reviewErrata', 'Editor', 90, { id: 'LateSub', decision: 'reject', note: '已过评阅窗口' });
  assert.equal(f.state.errata[0].state, 'rejected');

  f.op('raiseErrata', 'Lark', 91, { id: 'LateReg', work: 'LateWindow', title: '窗口内登记更正' });
  f.op('confirmErrata', 'Lark', 92, { id: 'LateReg' });
  const reg = f.op<Errata>('reviewErrata', 'Editor', 93, { id: 'LateReg', decision: 'register' });
  assert.equal(reg.state, 'registered');
  assert.equal(f.state.works[0].title, '窗口内登记更正');

  // 冻结前所有勘误办结即可定选；遗留待办会被冻结闸门拦下。
  f.op('raiseErrata', 'Lark', 94, { id: 'OpenOne', work: 'LateWindow', byline: '待确认署名' });
  fails(() => f.op('freeze', 'Editor', 95, { id: 'Blocked' }), 'errata-pending');
  f.op('confirmErrata', 'Lark', 96, { id: 'OpenOne' });
  f.op('reviewErrata', 'Editor', 97, { id: 'OpenOne', decision: 'reject', note: '无需更正' });
  const decision = f.op<Decision>('freeze', 'Editor', 98, { id: 'Ok' });
  assert.equal(decision.id, 'Ok');
});

test('同一稿两项待办勘误按生效稿件确认，后一项登记更正不会带回失效正文', t => {
  // 顺序一：实质新稿先受理，登记更正随后按 v2 确认并只改登记字段。
  const f = desk();
  t.after(() => f.close());
  f.op('submit', 'Lark', 3, { ...submission('Pair'), title: '原题名', text: '旧正文 T1。', authors: ['Lark'] });
  f.op('raiseErrata', 'Lark', 30, { id: 'PairSub', work: 'Pair', text: '新正文 T2。' });
  f.op('raiseErrata', 'Lark', 31, { id: 'PairReg', work: 'Pair', title: '登记更正题名' });
  f.op('confirmErrata', 'Lark', 32, { id: 'PairSub' });
  f.op<Errata>('reviewErrata', 'Editor', 33, { id: 'PairSub', decision: 'revise' });
  const bound = f.op<Errata>('confirmErrata', 'Lark', 34, { id: 'PairReg' });
  assert.equal(bound.confirmedVersion, 2);
  assert.deepEqual(bound.change?.dimensions, ['title']);
  const reg = f.op<Errata>('reviewErrata', 'Editor', 35, { id: 'PairReg', decision: 'register' });
  assert.equal(reg.appliedVersion, 2);
  const cur = f.state.works.findLast(work => work.id === 'Pair')!;
  assert.equal(cur.version, 2);
  assert.equal(cur.title, '登记更正题名');
  assert.equal(cur.anonymousText, '新正文 T2。');
  const old = f.state.works.find(work => work.id === 'Pair' && work.version === 1)!;
  assert.equal(old.title, '原题名');
  assert.equal(old.anonymousText, '旧正文 T1。');

  // 顺序二：登记更正先落到 v1，随后实质修订继承更正后的登记题名。
  const g = desk();
  t.after(() => g.close());
  g.op('submit', 'Lark', 3, { ...submission('PairTwo'), title: '原题名', text: '旧正文 T1。', authors: ['Lark'] });
  g.op('raiseErrata', 'Lark', 30, { id: 'P2Reg', work: 'PairTwo', title: '更正后题名' });
  g.op('confirmErrata', 'Lark', 31, { id: 'P2Reg' });
  g.op('reviewErrata', 'Editor', 32, { id: 'P2Reg', decision: 'register' });
  g.op('raiseErrata', 'Lark', 33, { id: 'P2Sub', work: 'PairTwo', text: '新正文 T2。' });
  g.op('confirmErrata', 'Lark', 34, { id: 'P2Sub' });
  g.op<Errata>('reviewErrata', 'Editor', 35, { id: 'P2Sub', decision: 'revise' });
  const cur2 = g.state.works.findLast(work => work.id === 'PairTwo')!;
  assert.equal(cur2.version, 2);
  assert.equal(cur2.title, '更正后题名');
  assert.equal(cur2.anonymousText, '新正文 T2。');

  // 顺序三：两项都先确认（登记单携带旧全文快照），实质稿受理后登记仍只写登记字段。
  const h = desk();
  t.after(() => h.close());
  h.op('submit', 'Lark', 3, { ...submission('PairThree'), title: '原题名', text: '旧正文 T1。', authors: ['Lark'] });
  h.op('raiseErrata', 'Lark', 30, { id: 'P3Sub', work: 'PairThree', text: '新正文 T2。' });
  h.op('raiseErrata', 'Lark', 31, {
    id: 'P3Reg', work: 'PairThree', title: '更正题名',
    text: '旧正文 T1。', authors: ['Lark'], language: 'zh', category: 'novel',
  });
  h.op('confirmErrata', 'Lark', 32, { id: 'P3Sub' });
  const regConfirm = h.op<Errata>('confirmErrata', 'Lark', 33, { id: 'P3Reg' });
  assert.equal(regConfirm.change?.registrationOnly, true);
  h.op('reviewErrata', 'Editor', 34, { id: 'P3Sub', decision: 'revise' });
  const reg3 = h.op<Errata>('reviewErrata', 'Editor', 35, { id: 'P3Reg', decision: 'register' });
  assert.equal(reg3.state, 'registered');
  assert.deepEqual(reg3.skippedFields?.sort(), ['authors', 'category', 'language', 'text']);
  const cur3 = h.state.works.findLast(work => work.id === 'PairThree')!;
  assert.equal(cur3.title, '更正题名');
  assert.equal(cur3.anonymousText, '新正文 T2。', '登记更正不得把已失效正文带回');
  assert.equal(h.state.works.length, 2);
});

test('勘误权限、编号与复核分离，驳回不影响现行材料', t => {
  const f = desk();
  t.after(() => f.close());
  f.op('submit', 'Lark', 3, submission());
  fails(() => f.op('raiseErrata', 'Elm', 30, { id: 'NoRight', work: 'ManuscriptA', title: 'x' }), 'not-authorized');
  fails(() => f.op('raiseErrata', 'Lark', 30, { id: 'Missing', work: 'Ghost', title: 'x' }), 'missing-work');
  f.op('raiseErrata', 'Lark', 30, { id: 'Dup', work: 'ManuscriptA', title: '第一次' });
  fails(() => f.op('raiseErrata', 'Lark', 31, { id: 'Dup', work: 'ManuscriptA', title: '重复编号' }), 'duplicate-errata');
  fails(() => f.op('confirmErrata', 'Lark', 32, { id: 'Ghost' }), 'missing-errata');
  fails(() => f.op('reviewErrata', 'Editor', 33, { id: 'Dup', decision: 'register' }), 'errata-unconfirmed');

  // 编辑代录时，同一编辑不能独立复核，须由另一名编辑裁定。
  f.op('raiseErrata', 'Editor', 34, { id: 'Office', work: 'ManuscriptA', title: '办会代录更正' });
  f.op('confirmErrata', 'Lark', 35, { id: 'Office' });
  fails(() => f.op('reviewErrata', 'Editor', 36, { id: 'Office', decision: 'register' }), 'not-independent');
  const rejected = f.op<Errata>('reviewErrata', 'EditorTwo', 37,
    { id: 'Office', decision: 'reject', note: '与登记底册不符' });
  assert.equal(rejected.state, 'rejected');
  assert.equal(f.state.works[0].title, '雾中的图书馆');
  assert.ok(f.state.inbox.some(item => item.to === 'Lark' && item.type === 'errata-rejected' && item.ref === 'Office'));

  // 作者发起的勘误可由任意编辑复核；未知结论被拒绝。
  f.op('raiseErrata', 'Lark', 38, { id: 'BadDecision', work: 'ManuscriptA', title: 'x' });
  f.op('confirmErrata', 'Lark', 39, { id: 'BadDecision' });
  fails(() => f.op('reviewErrata', 'Editor', 40, { id: 'BadDecision', decision: 'maybe' }), 'invalid-choice');
});

test('勘误接口经 HTTP 暴露，评委路由与勘误路由的身份边界成立', async t => {
  const fixture = desk();
  const server = application(fixture.store, error => assert.fail(String(error)));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
    fixture.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = 'http://127.0.0.1:' + address.port;
  let step = 0;
  async function get<T>(path: string, role?: string, status = 200): Promise<T> {
    const response = await fetch(origin + path, { headers: role ? { 'x-desk-actor': role } : {} });
    const value = await response.json();
    assert.equal(response.status, status, JSON.stringify(value));
    return value as T;
  }
  async function postOp(action: string, actor: string, at: number, data: Record<string, unknown>, status = 200) {
    const response = await fetch(origin + '/commands', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-desk-actor': actor },
      body: JSON.stringify({ action, actor, at, data, key: 'HttpErrata' + (++step) }),
    });
    const value = await response.json() as { receipt?: { result: unknown }; code?: string };
    assert.equal(response.status, status, JSON.stringify(value));
    return status === 200 ? value.receipt?.result : value;
  }

  fixture.op('submit', 'Lark', 3, submission());
  const p = panel(fixture).panel;
  const openAlias = p.assignments[2].alias;
  await postOp('raiseErrata', 'Lark', 30, { id: 'HttpE1', work: 'ManuscriptA', title: 'HTTP 校订题名', byline: 'HTTP 署名' });
  await postOp('confirmErrata', 'Lark', 31, { id: 'HttpE1' });
  await postOp('reviewErrata', 'Editor', 32, { id: 'HttpE1', decision: 'register' });

  const board = await get<{ counts: { registered: number } }>('/editors/errata', 'Editor');
  assert.equal(board.counts.registered, 1);
  const workItems = await get<{ items: Errata[] }>('/works/ManuscriptA/errata', 'Jun');
  assert.deepEqual(workItems.items.map(item => item.id), ['HttpE1']);
  const detail = await get<{ ticket: Errata }>('/errata/HttpE1', 'Lark');
  assert.equal(detail.ticket.state, 'registered');
  await get('/errata/HttpE1', 'Pine', 403);
  await get('/editors/errata', 'Lark', 403);
  await get('/works/ManuscriptA/errata', 'Moss', 403);
  // 兼容命名路径。
  const alt = await get<{ ticket: Errata }>('/corrections/HttpE1', 'Editor');
  assert.equal(alt.ticket.id, 'HttpE1');
  const altBoard = await get<{ counts: { registered: number } }>('/editors/corrections', 'Editor');
  assert.equal(altBoard.counts.registered, 1);

  // 评委端匿名材料仍不含更正前后的标题与署名写法。
  const review = await get<{ material: string }>('/reviews/' + openAlias, p.assignments[2].reviewer);
  assert.equal(review.material, '无署名的评阅文本。');
  assert.ok(!JSON.stringify(review).includes('HTTP 校订题名'));
  assert.ok(!JSON.stringify(review).includes('HTTP 署名'));
});

test('勘误台账重启后状态与重放指纹一致，重复操作返回原回执', t => {
  const path = mkdtempSync(join(tmpdir(), 'prize-errata-'));
  const file = join(path, 'errata.sqlite');
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const f = desk(file);
  f.op('submit', 'Lark', 3, submission());
  const p = panel(f).panel;
  score(f, p.assignments[0], 22);
  const request = {
    action: 'raiseErrata' as const, actor: 'Lark', key: 'ErrataPersist', at: 30,
    data: { id: 'PersistE', work: 'ManuscriptA', title: '持久化更正' },
  };
  const receipt = f.store.dispatch(request);
  f.op('confirmErrata', 'Lark', 31, { id: 'PersistE' });
  f.op('reviewErrata', 'Editor', 32, { id: 'PersistE', decision: 'register' });
  const checkpoint = f.state;
  const revision = checkpoint.revision;
  f.close();

  const recovered = new Store(file, samplePolicy);
  try {
    assert.deepEqual(recovered.snapshot(), checkpoint);
    assert.deepEqual(recovered.dispatch(request), { ...receipt, replay: true });
    const replay = recovered.replay('Editor', revision);
    assert.equal(replay.digest, fingerprint(checkpoint));
    const board = errataBoard(recovered.snapshot(), 'Editor');
    assert.equal(board.counts.registered, 1);
    assert.equal(recovered.snapshot().works[0].title, '持久化更正');
  } finally {
    recovered.close();
  }
});
