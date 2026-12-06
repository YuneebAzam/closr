// call-rules.js: which finished calls are saved (FR-023, UC-USER-07). Pure, so the rule is testable.
'use strict';

// A call with at least two turns is saved, with or without a client (deal_id stays null when none was
// chosen). Fewer than two turns is never saved. `reason` says why not, for the response message.
function shouldSaveCall({ turns }) {
  const n = Array.isArray(turns) ? turns.length : 0;
  if (n < 2) return { save: false, reason: 'too-short' };
  return { save: true, reason: null };
}

module.exports = { shouldSaveCall };
