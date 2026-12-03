/**
 * 勘误办理的备用命名入口。核心实现见 ./errata.js；
 * 这里把同一套办理与查询能力以“correction”命名再导出，
 * 方便按不同术语接入的调用方使用。
 */
export {
  raiseErrata as raiseCorrection,
  submitErrata as submitCorrection,
  proposeErrata as proposeCorrection,
  createErrata as createCorrection,
  fileErrata as fileCorrection,
  confirmErrata as confirmCorrection,
  reviewErrata as reviewCorrection,
  decideErrata as decideCorrection,
  resolveErrata as resolveCorrection,
  concludeErrata as concludeCorrection,
  adjudicateErrata as adjudicateCorrection,
  settleErrata as settleCorrection,
  handleErrata as handleCorrection,
  processErrata as processCorrection,
  applyErrataDecision as applyCorrectionDecision,
  requestErrata as requestCorrection,
  registerErrata as registerCorrectionDecision,
  errataBoard as correctionBoard,
  errataList as correctionList,
  listErrata as listCorrections,
  errataView as correctionView,
  errataForWork as correctionsForWork,
  workErrata as workCorrections,
  errataDetail as correctionDetail,
  getErrata as getCorrection,
  errataReviewBasis as correctionReviewBasis,
  decisionBasis as decisionCorrectionBasis,
  findErrata as findCorrection,
  pendingErrata as pendingCorrections,
  assertErrataSettled as assertCorrectionsSettled,
  describeChange as describeCorrectionChange,
  bylineOf,
} from './errata.js';

export type {
  Errata as Correction,
  ErrataState as CorrectionState,
  ErrataDecision as CorrectionDecision,
  ErrataProposal as CorrectionProposal,
  ErrataChange as CorrectionChange,
  RegistrationPatch as CorrectionPatch,
} from './errata.js';

export {
  raiseErrata,
  submitErrata,
  confirmErrata,
  reviewErrata,
  errataBoard,
  errataDetail,
  errataForWork,
  decisionBasis,
} from './errata.js';
