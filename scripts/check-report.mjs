// R54b: summary of the node:test spec output for scripts/check.mjs (kept separate so it can be verified on its own).
/**
 * R54b: the test summary must explain a non-zero exit. Besides the ✖ lines and tests/pass/fail it keeps the
 * cancelled/skipped/todo counts (a test that hits its own timeout is "cancelled", not "fail") and the reporter's
 * failure block with its error messages and stacks (internal node:/node_modules frames dropped, capped).
 */
export function testReport(out){
 const lines=out.split('\n');
 const summary=lines.filter(l=>/^(?:✖|ℹ (?:tests|pass|fail|cancelled|skipped|todo))|not ok|Error/.test(l));
 const i=lines.findIndex(l=>/^✖ failing tests:/.test(l));
 const detail=i<0?[]:lines.slice(i).filter(l=>!/^\s+at (?:async )?(?:[^(]*\()?(?:node:|[^)]*\/node_modules\/)/.test(l)).slice(0,400);
 return [...summary,...(detail.length?['— failure details —',...detail]:[])].join('\n')+'\n';
}
