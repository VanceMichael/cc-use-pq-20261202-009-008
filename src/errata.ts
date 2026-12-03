import { actor, event, latest, notify, panelFor, rule, sorted, version } from './model.js';
import type { Category, Contestant, Desk, Language } from './model.js';
import { enumeration, id, ids, restrict, string } from './input.js';
import type { Inputs } from './input.js';
import { fingerprint, median } from './digest.js';
import { endPanel } from './intake.js';

/**
 * 评阅期勘误办理。
 *
 * 一张勘误单记录作者提交的改动、作者确认时所绑定的“正在生效稿件”指纹，
 * 以及编辑复核结论：
 * - register：仅登记标题/署名写法更正，当前版本行原地更新，匿名任务、
 *   任务代号、原截止时间与有效评分全部沿用；
 * - revise：受理涉及匿名正文、语种、体裁、作者身份或回避条件的实质性新稿，
 *   生成新的稿件版本，旧面板与旧票留档但不再参与新稿排名，并关闭未结任务；
 * - reject：驳回，现行材料不受影响。
 */

export type ErrataState = 'open' | 'confirmed' | 'registered' | 'revised' | 'rejected';
export type ErrataDecision = 'register' | 'revise' | 'reject';

export interface ErrataProposal {
  title?: string;
  byline?: string;
  authors?: string[];
  text?: string;
  language?: Language;
  category?: Category;
  exclusions?: string[];
  reason?: string;
}

export interface ErrataChange {
  title: boolean;
  byline: boolean;
  text: boolean;
  authors: boolean;
  language: boolean;
  category: boolean;
  exclusions: boolean;
  /** 仅标题或署名写法变化时，匿名评阅条件全部不变，允许继承任务与评分。 */
  registrationOnly: boolean;
  dimensions: string[];
}

export interface RegistrationPatch {
  title?: { from: string; to: string };
  byline?: { from: string | null; to: string };
}

export interface Errata {
  id: string;
  work: string;
  raisedBy: string;
  raisedAt: number;
  /** 提出时的现行版本。 */
  baseVersion: number;
  proposal: ErrataProposal;
  state: ErrataState;
  confirmedBy?: string;
  confirmedAt?: number;
  /** 作者确认时按正在生效稿件绑定的版本。 */
  confirmedVersion?: number;
  /** 确认时现行匿名评阅条件的指纹。 */
  basis?: string;
  change?: ErrataChange;
  reviewedBy?: string;
  reviewedAt?: number;
  decision?: ErrataDecision;
  note?: string;
  /** register：被原地更正的现行版本；revise：受理后生成的新版本。 */
  appliedVersion?: number;
  resultingVersion?: number;
  patch?: RegistrationPatch;
  /** 登记更正时未写入的实质性字段（仅留档，绝不带回正文）。 */
  skippedFields?: string[];
}

export const errataStates: ErrataState[] = ['open', 'confirmed', 'registered', 'revised', 'rejected'];
const pendingStates: ErrataState[] = ['open', 'confirmed'];

export function findErrata(state: Desk, name: string): Errata {
  const row = state.errata.find(item => item.id === name);
  rule(row, 'missing-errata', '找不到该勘误单', 404);
  return row;
}

export function pendingErrata(state: Desk): Errata[] {
  return state.errata.filter(item => pendingStates.includes(item.state));
}

export function assertErrataSettled(state: Desk) {
  const pending = pendingErrata(state);
  rule(!pending.length, 'errata-pending', '仍有未办结的评阅期勘误：' +
    [...new Set(pending.map(item => item.work + '#' + item.id))].sort(sorted).join('、'), 409);
}

function errataWindow(state: Desk) {
  rule(state.now >= state.policy.intakeUntil, 'errata-window', '评阅尚未开启，不能办理勘误', 409);
  rule(state.now < state.policy.decisionUntil && state.decisions.length === 0,
    'errata-window', '定选已经开始，勘误不能再办理', 409);
}

export function bylineOf(work: Contestant) {
  return work.byline ?? work.authors.join('、');
}

function sameStringSet(a: string[], b: string[]) {
  return a.length === b.length && [...a].sort(sorted).every((value, index) => [...b].sort(sorted)[index] === value);
}

/** 以现行版本为基线，计算提案相对它的变化维度。 */
export function describeChange(state: Desk, ticket: Errata, current: Contestant): ErrataChange {
  const proposal = ticket.proposal;
  const title = proposal.title ?? current.title;
  const byline = proposal.byline ?? bylineOf(current);
  const authors = proposal.authors ?? current.authors;
  const text = proposal.text ?? current.anonymousText;
  const language = proposal.language ?? current.language;
  const category = proposal.category ?? current.category;
  const exclusions = proposal.exclusions ?? current.exclusions;
  const flags = {
    title: title !== current.title,
    byline: byline !== bylineOf(current),
    text: text !== current.anonymousText,
    authors: !sameStringSet(authors, current.authors),
    language: language !== current.language,
    category: category !== current.category,
    exclusions: !sameStringSet(exclusions, current.exclusions),
  };
  const dimensions = Object.entries(flags).filter(([, changed]) => changed).map(([key]) => key);
  return { ...flags, dimensions, registrationOnly: dimensions.length > 0 &&
    dimensions.every(key => key === 'title' || key === 'byline') };
}

function readProposal(data: Inputs): ErrataProposal {
  const proposal: ErrataProposal = {};
  if (data.title !== undefined) proposal.title = string(data.title, 'title', 160);
  const bylineRaw = data.byline ?? data.authorNames ?? data.authorName ?? data.signature ?? data.penName;
  if (bylineRaw !== undefined) proposal.byline = string(bylineRaw, 'byline', 160);
  if (data.authors !== undefined) {
    proposal.authors = ids(data.authors, 'authors', 1, 12);
  }
  if (data.text !== undefined) proposal.text = string(data.text, 'text', 30000);
  if (data.language !== undefined) proposal.language = enumeration(data.language, ['zh', 'en', 'es'] as Language[], 'language');
  if (data.category !== undefined) proposal.category = enumeration(data.category, ['novel', 'short'] as Category[], 'category');
  if (data.exclusions !== undefined) {
    proposal.exclusions = ids(data.exclusions, 'exclusions', 0, 30);
  }
  if (data.reason !== undefined) proposal.reason = string(data.reason, 'reason', 1000);
  rule(Object.keys(proposal).some(key => key !== 'reason'), 'errata-empty', '勘误须包含至少一项改动', 400);
  return proposal;
}

function validatePeople(state: Desk, proposal: ErrataProposal) {
  for (const person of proposal.authors ?? []) actor(state, person, 'author');
  for (const person of proposal.exclusions ?? []) actor(state, person, 'reviewer');
}

function createTicket(state: Desk, by: string, data: Inputs, autoConfirm: boolean): Errata {
  errataWindow(state);
  restrict(data, ['id', 'work', 'title', 'byline', 'authorNames', 'authorName', 'signature', 'penName',
    'authors', 'text', 'language', 'category', 'exclusions', 'reason'], 'errata');
  const who = actor(state, by);
  const workId = id(data.work, 'work');
  const current = latest(state, workId);
  rule(current, 'missing-work', '找不到该稿件', 404);
  rule(current.withdrawnAt === undefined, 'stale-version', '已撤回的稿件无需勘误', 409);
  rule(who.role === 'editor' || current.authors.includes(by), 'not-authorized', '只能为本人来稿办理勘误', 403);
  const key = id(data.id, 'errata');
  rule(!state.errata.some(item => item.id === key), 'duplicate-errata', '该勘误编号已存在', 409);
  const proposal = readProposal(data);
  validatePeople(state, proposal);
  const ticket: Errata = {
    id: key, work: workId, raisedBy: by, raisedAt: state.now,
    baseVersion: current.version, proposal, state: 'open',
  };
  state.errata.push(ticket);
  event(state, by, 'errata-opened', {
    id: key, version: current.version, fields: Object.keys(proposal).filter(k => k !== 'reason'),
    autoConfirm,
  }, workId);
  for (const editor of state.policy.actors.filter(person => person.role === 'editor' && person.id !== by)) {
    notify(state, editor.id, 'errata-open', key);
  }
  if (autoConfirm) confirmTicket(state, by, ticket);
  return ticket;
}

/** 作者发起勘误（登记为待确认）。 */
export function raiseErrata(state: Desk, by: string, data: Inputs): Errata {
  return createTicket(state, by, data, false);
}

/** 作者一次性提交并确认勘误。 */
export function submitErrata(state: Desk, by: string, data: Inputs): Errata {
  return createTicket(state, by, data, true);
}

export const fileErrata = submitErrata;
export const proposeErrata = raiseErrata;
export const createErrata = raiseErrata;

function confirmTicket(state: Desk, by: string, ticket: Errata): Errata {
  const current = latest(state, ticket.work);
  rule(current, 'missing-work', '找不到该稿件', 404);
  rule(current.withdrawnAt === undefined, 'stale-version', '已撤回的稿件无需勘误', 409);
  actor(state, by, 'author');
  rule(current.authors.includes(by), 'not-authorized', '只有该稿作者可以确认勘误', 403);
  rule(ticket.state === 'open' || ticket.state === 'confirmed', 'errata-closed', '该勘误已办结，不能再确认', 409);
  const change = describeChange(state, ticket, current);
  rule(change.dimensions.length > 0, 'errata-no-change', '勘误内容与正在生效的稿件一致，无需更正', 409);
  const reconfirmed = ticket.state === 'confirmed' && ticket.confirmedVersion !== current.version;
  ticket.state = 'confirmed';
  ticket.confirmedBy = by;
  ticket.confirmedAt = state.now;
  ticket.confirmedVersion = current.version;
  ticket.change = change;
  ticket.basis = fingerprint({
    work: current.id, version: current.version, anonymousText: current.anonymousText,
    language: current.language, category: current.category, authors: current.authors,
    exclusions: current.exclusions,
  });
  event(state, by, 'errata-confirmed', {
    id: ticket.id, version: current.version, dimensions: change.dimensions,
    registrationOnly: change.registrationOnly, reconfirmed,
  }, ticket.work);
  for (const editor of state.policy.actors.filter(person => person.role === 'editor')) {
    notify(state, editor.id, 'errata-confirmed', ticket.id);
  }
  return ticket;
}

/** 作者确认改动；若同一稿已有实质性新稿生效，按正在生效的稿件重新绑定。 */
export function confirmErrata(state: Desk, by: string, data: Inputs): Errata {
  restrict(data, ['id', 'note', 'comment', 'reason', 'confirmed'], 'errata-confirm');
  const ticket = findErrata(state, id(data.id, 'errata'));
  return confirmTicket(state, by, ticket);
}

const decisionSynonyms: Record<string, ErrataDecision> = {
  register: 'register', registered: 'register', registration: 'register', correction: 'register',
  corrections: 'register', clerical: 'register', corrected: 'register', 'register-correction': 'register',
  'accept-correction': 'register', 'approve-correction': 'register', '登记更正': 'register',
  revise: 'revise', revision: 'revise', revisions: 'revise', revised: 'revise', substantive: 'revise',
  'new-version': 'revise', newversion: 'revise', resubmit: 'revise', 'accept-revision': 'revise',
  'accept-substantive': 'revise', 'approve-revision': 'revise', '受理实质性新稿': 'revise',
  reject: 'reject', rejected: 'reject', denied: 'reject', deny: 'reject', decline: 'reject',
  refused: 'reject', refuse: 'reject', '驳回': 'reject',
};

function readDecision(data: Inputs): ErrataDecision {
  const raw = data.decision ?? data.result ?? data.outcome ?? data.verdict ?? data.conclusion;
  rule(typeof raw === 'string' && raw.trim().length > 0, 'invalid-choice', '须给出复核结论', 400);
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, '-');
  const decision = decisionSynonyms[normalized] ?? decisionSynonyms[raw.trim()];
  rule(decision, 'invalid-choice', '复核结论须为 register、revise 或 reject', 400);
  return decision;
}

function basisSnapshot(state: Desk, workId: string, versionId: number) {
  const work = version(state, workId, versionId);
  const panel = panelFor(state, work);
  const panelId = panel?.id ?? null;
  const panelBallots = state.ballots.filter(ballot => ballot.panel === panelId);
  const admitted = panelBallots.filter(ballot =>
    panel && panel.assignments.some(item => item.alias === ballot.alias && item.terminal === 'scored') &&
    !panel.recused.includes(ballot.reviewer));
  const assignments = (panel?.assignments ?? []).map(item => {
    const ballot = state.ballots.find(candidate => candidate.alias === item.alias) ?? null;
    const included = item.terminal === 'scored' && ballot !== null && !panel!.recused.includes(item.reviewer);
    return {
      alias: item.alias, reviewer: item.reviewer, assignedAt: item.assignedAt, due: item.due,
      ended: item.ended ?? null, terminal: item.terminal ?? null,
      ballotAt: ballot?.at ?? null, hasBallot: ballot !== null, included,
      scores: ballot?.scores ?? null, note: ballot?.note ?? null,
    };
  });
  const medians = Object.fromEntries(state.policy.criteria.map(criterion => {
    const samples = admitted.map(ballot => ballot.scores[criterion.id]);
    return [criterion.id, samples.length ? median(samples) : null];
  }));
  return {
    work: work.id, version: work.version, panel: panelId,
    materialDigest: fingerprint(work.anonymousText), materialLength: work.anonymousText.length,
    language: work.language, category: work.category, authors: work.authors, exclusions: work.exclusions,
    assigned: assignments.length, scored: admitted.length,
    ignored: panelBallots.length - admitted.length, medians, assignments,
  };
}

/** 编辑复核：登记更正、受理实质性新稿或驳回。 */
export function reviewErrata(state: Desk, by: string, data: Inputs, _secret?: string,
  forced?: ErrataDecision): Errata {
  errataWindow(state);
  restrict(data, ['id', 'decision', 'result', 'outcome', 'verdict', 'conclusion',
    'note', 'comment', 'reason'], 'errata-review');
  actor(state, by, 'editor');
  const ticket = findErrata(state, id(data.id, 'errata'));
  rule(ticket.state === 'confirmed', 'errata-unconfirmed', '勘误尚未经作者确认，不能复核', 409);
  rule(ticket.raisedBy !== by, 'not-independent', '勘误发起人与复核人不能为同一人', 403);
  const decision = forced ?? readDecision(data);
  const noteRaw = data.note ?? data.comment ?? data.reason;
  const note = noteRaw === undefined ? undefined : string(noteRaw, 'note', 1000);
  const current = latest(state, ticket.work);
  rule(current, 'missing-work', '找不到该稿件', 404);
  rule(current.withdrawnAt === undefined, 'stale-version', '已撤回的稿件不能办理勘误', 409);

  if (decision === 'reject') {
    ticket.state = 'rejected';
    ticket.decision = 'reject';
    ticket.reviewedBy = by;
    ticket.reviewedAt = state.now;
    ticket.note = note;
    event(state, by, 'errata-rejected', { id: ticket.id, note: note ?? null }, ticket.work);
    for (const author of current.authors) notify(state, author, 'errata-rejected', ticket.id);
    return ticket;
  }

  if (decision === 'register') {
    // 登记更正只允许改写馆藏登记字段；提案中即使带有旧正文等实质性字段，
    // 也绝不写入当前稿件，从结构上杜绝旧正文被后一项勘误带回。
    const nextTitle = ticket.proposal.title ?? current.title;
    const nextByline = ticket.proposal.byline ?? bylineOf(current);
    const before: RegistrationPatch = {};
    if (nextTitle !== current.title) before.title = { from: current.title, to: nextTitle };
    const currentByline = bylineOf(current);
    if (nextByline !== currentByline) before.byline = { from: current.byline ?? null, to: nextByline };
    rule(before.title !== undefined || before.byline !== undefined, 'errata-no-change',
      '登记信息没有需要更正的内容', 409);
    const skippedFields = Object.keys(ticket.proposal).filter(key =>
      !['title', 'byline', 'reason'].includes(key));
    current.title = nextTitle;
    current.byline = nextByline;
    ticket.state = 'registered';
    ticket.decision = 'register';
    ticket.reviewedBy = by;
    ticket.reviewedAt = state.now;
    ticket.note = note;
    ticket.appliedVersion = current.version;
    ticket.patch = before;
    ticket.skippedFields = skippedFields.length ? skippedFields : undefined;
    event(state, by, 'errata-registered', {
      id: ticket.id, version: current.version, patch: before, skippedFields: ticket.skippedFields ?? [],
    }, ticket.work);
    for (const author of current.authors) notify(state, author, 'errata-registered', ticket.id);
    return ticket;
  }

  // decision === 'revise'：实质性新稿必须仍在原评阅窗口内受理。
  rule(state.now < state.policy.reviewUntil, 'errata-review-closed',
    '原评阅窗口已结束，实质性变更不能在本届继续办理', 409);
  const next = {
    title: ticket.proposal.title ?? current.title,
    byline: ticket.proposal.byline ?? bylineOf(current),
    authors: ticket.proposal.authors ?? current.authors,
    text: ticket.proposal.text ?? current.anonymousText,
    language: ticket.proposal.language ?? current.language,
    category: ticket.proposal.category ?? current.category,
    exclusions: ticket.proposal.exclusions ?? current.exclusions,
  };
  const protectedChanged = next.text !== current.anonymousText ||
    next.language !== current.language || next.category !== current.category ||
    !sameStringSet(next.authors, current.authors) ||
    !sameStringSet(next.exclusions, current.exclusions);
  rule(protectedChanged, 'errata-not-substantive',
    '提案相对现行稿件只有登记写法变化，应按登记更正办理', 409);
  const confirmer = ticket.confirmedBy ?? ticket.raisedBy;
  rule(next.authors.includes(confirmer), 'not-owner', '修订后的作者名单须包含确认改动的作者', 403);
  for (const person of next.authors) actor(state, person, 'author');
  for (const person of next.exclusions) actor(state, person, 'reviewer');
  const row: Contestant = {
    id: current.id, version: current.version + 1, owner: current.owner,
    authors: next.authors, byline: next.byline, title: next.title,
    anonymousText: next.text, language: next.language, category: next.category,
    exclusions: next.exclusions, submittedAt: state.now,
  };
  state.works.push(row);
  // 旧版本的未结任务按替换关闭；已交票与旧任务代号、评分原样留档。
  endPanel(state, current, 'replaced');
  ticket.state = 'revised';
  ticket.decision = 'revise';
  ticket.reviewedBy = by;
  ticket.reviewedAt = state.now;
  ticket.note = note;
  ticket.appliedVersion = row.version;
  ticket.resultingVersion = row.version;
  event(state, by, 'errata-revision-accepted', {
    id: ticket.id, fromVersion: current.version, version: row.version,
    dimensions: ticket.change?.dimensions ?? describeChange(state, ticket, current).dimensions,
  }, row.id);
  for (const author of row.authors) notify(state, author, 'errata-revised', ticket.id);
  return ticket;
}

export const decideErrata = reviewErrata;
export const resolveErrata = reviewErrata;
export const concludeErrata = reviewErrata;
export const adjudicateErrata = reviewErrata;
export const settleErrata = reviewErrata;
export const handleErrata = reviewErrata;
export const processErrata = reviewErrata;
export const applyErrataDecision = reviewErrata;
export const requestErrata = raiseErrata;

/** 按结论拆分的办理动作，等价于带 decision 的 reviewErrata。 */
export const registerErrata = (state: Desk, by: string, data: Inputs) =>
  reviewErrata(state, by, data, undefined, 'register');
export const acceptCorrection = registerErrata;
export const approveCorrection = registerErrata;
export const acceptRevision = (state: Desk, by: string, data: Inputs) =>
  reviewErrata(state, by, data, undefined, 'revise');
export const acceptSubstantive = acceptRevision;
export const reviseErrata = acceptRevision;
export const acceptErrataRevision = acceptRevision;
export const rejectErrata = (state: Desk, by: string, data: Inputs) =>
  reviewErrata(state, by, data, undefined, 'reject');
export const denyErrata = rejectErrata;
export const addErrata = raiseErrata;
export const createErrataRequest = raiseErrata;

function registrationView(work: Contestant, includeText: boolean) {
  return {
    id: work.id, version: work.version, title: work.title, byline: bylineOf(work),
    language: work.language, category: work.category, authors: work.authors, exclusions: work.exclusions,
    withdrawnAt: work.withdrawnAt ?? null, submittedAt: work.submittedAt,
    ...(includeText ? { anonymousText: work.anonymousText } : { materialDigest: fingerprint(work.anonymousText) }),
  };
}

function authorizeRead(state: Desk, by: string, workId: string) {
  const current = latest(state, workId);
  rule(current, 'missing-work', '找不到该稿件', 404);
  const who = actor(state, by);
  rule(who.role === 'editor' || (who.role === 'author' && current.authors.includes(by)),
    'not-authorized', '不能查看该稿勘误', 403);
  return { current, who };
}

export function errataBoard(state: Desk, by: string) {
  actor(state, by, 'editor');
  const items = state.errata.map(ticket => {
    const current = latest(state, ticket.work);
    return {
      ...ticket,
      currentVersion: current?.version ?? null,
      currentTitle: current?.title ?? null,
      currentByline: current ? bylineOf(current) : null,
      withdrawn: current?.withdrawnAt !== undefined,
      boundToCurrent: current?.version === ticket.confirmedVersion ||
        current?.version === ticket.appliedVersion || current?.version === ticket.resultingVersion,
    };
  }).sort((a, b) => Number(pendingStates.includes(a.state)) - Number(pendingStates.includes(b.state)) ||
    a.raisedAt - b.raisedAt || sorted(a.id, b.id));
  const counts = {
    open: state.errata.filter(item => item.state === 'open').length,
    confirmed: state.errata.filter(item => item.state === 'confirmed').length,
    registered: state.errata.filter(item => item.state === 'registered').length,
    revised: state.errata.filter(item => item.state === 'revised').length,
    rejected: state.errata.filter(item => item.state === 'rejected').length,
    pending: pendingErrata(state).length,
  };
  const body = { asOf: state.now, revision: state.revision, counts, items };
  return { ...body, digest: fingerprint(body) };
}

export const errataList = errataBoard;
export const listErrata = errataBoard;
export const errataView = errataBoard;

export function errataForWork(state: Desk, by: string, workId: string) {
  const { current, who } = authorizeRead(state, by, workId);
  const items = state.errata.filter(item => item.work === workId)
    .sort((a, b) => a.raisedAt - b.raisedAt || sorted(a.id, b.id));
  return {
    work: workId, at: state.now,
    current: registrationView(current, who.role === 'author'),
    items,
  };
}

export const workErrata = errataForWork;

export function errataDetail(state: Desk, by: string, name: string) {
  const ticket = findErrata(state, name);
  const { current, who } = authorizeRead(state, by, ticket.work);
  const actingVersion = ticket.resultingVersion ?? ticket.appliedVersion ??
    ticket.confirmedVersion ?? ticket.baseVersion;
  const basis = basisSnapshot(state, ticket.work, actingVersion);
  const previousBasis = ticket.decision === 'revise' && ticket.baseVersion !== actingVersion
    ? basisSnapshot(state, ticket.work, ticket.baseVersion) : null;
  const nextBasis = ticket.resultingVersion && ticket.resultingVersion !== actingVersion
    ? basisSnapshot(state, ticket.work, ticket.resultingVersion) : null;
  return {
    at: state.now, ticket,
    current: registrationView(current, who.role === 'author'),
    basis, previousBasis, nextBasis,
    inheritedBallots: ticket.state === 'registered'
      ? basis.assignments.filter(item => item.included).map(item => item.alias)
      : [],
  };
}

export const getErrata = errataDetail;
export const errataReviewBasis = errataDetail;

/** 定选决议中每个版本对应的勘误脉络与评阅依据，供冻结公示核对。 */
export function decisionBasis(state: Desk, by: string, decisionId: string) {
  actor(state, by, 'editor');
  const decision = state.decisions.find(row => row.id === decisionId);
  rule(decision, 'missing-decision', '找不到该评选决议', 404);
  const rows = decision.rows.map(row => {
    const work = version(state, row.work, row.version);
    const tickets = state.errata.filter(ticket => ticket.work === row.work &&
      (ticket.appliedVersion === row.version || ticket.resultingVersion === row.version ||
        ticket.confirmedVersion === row.version || ticket.baseVersion === row.version));
    return {
      work: row.work, version: row.version, title: work.title, byline: bylineOf(work),
      category: row.category, result: row.result, order: row.order, score: row.score, rubric: row.rubric,
      errata: tickets.map(ticket => ({
        id: ticket.id, state: ticket.state, decision: ticket.decision ?? null,
        raisedBy: ticket.raisedBy, confirmedBy: ticket.confirmedBy ?? null,
        baseVersion: ticket.baseVersion, confirmedVersion: ticket.confirmedVersion ?? null,
        appliedVersion: ticket.appliedVersion ?? null, resultingVersion: ticket.resultingVersion ?? null,
        patch: ticket.patch ?? null,
      })),
      basis: basisSnapshot(state, row.work, row.version),
    };
  });
  const body = { decision: decision.id, decisionDigest: decision.digest, at: state.now, rows };
  return { ...body, digest: fingerprint(body) };
}
