// Renders the REFI-QDA export report with sample data, for visual review.
// Open tests/browser/report-preview.html?s=clean or ?s=issues
import { showExportReport } from '../../app/js/components/refi-export.js';

const scenario = new URLSearchParams(location.search).get('s') || 'issues';
const seg = (text) => ({ id: crypto.randomUUID(), text });
const ok = (source, text) => ({ source, seg: seg(text), status: 'exact', newText: text });
const rows = [ok('Interview 1.docx', 'trust is the biggest issue'), ok('Interview 1.docx', 'pay is fine'), ok('Focus group.vtt', 'workload matters too')];
let conversion = { rows, issues: [], totals: {} };
let exportReport = [];
if (scenario === 'issues') {
  conversion.rows.push(
    { source: 'Focus group.vtt', seg: seg('yes, I agree'), status: 'ambiguous', newText: 'yes, I agree' },
    { source: 'Interview 1.docx', seg: seg('a sentence that was later edited out'), status: 'unplaced', newText: '' },
    { source: 'Old survey.pdf', seg: seg('respondents cited unclear priorities'), status: 'unplaced', newText: '', reason: 'missing-document' },
  );
  conversion.issues.push('“Old survey.pdf” wasn’t exported because its file is missing from your project folder. Its coded segment wasn’t exported either.');
  exportReport = [{ level: 'info', message: '2 coded segments use codes you’ve deleted, so they weren’t exported.' }];
}
const state = { set: () => document.getElementById('modal-overlay').classList.remove('hidden') };
showExportReport(state, conversion, [...conversion.issues, ...exportReport.map(r => r.message)], { savedAs: 'Staff wellbeing study.qdpx', downloaded: false });
const headline = document.querySelector('.refi-report-headline');
document.getElementById('result').textContent = headline ? 'PASS' : 'FAIL: report did not render';
