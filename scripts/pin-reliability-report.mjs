// Prints the internal report on pin reliability from a local file:
//   node scripts/pin-reliability-report.mjs <daily-counts.json>
// The file is a JSON list of daily counts (src/lib/pin-metrics.js
// aggregateVisits). Anything else in it is refused, and what was found is not
// repeated. This script reads no site and sends nothing: nobody has approved
// a way to take real counts out of an installation yet.
import { readFileSync } from 'node:fs';
import { renderReport } from '../src/lib/pin-metrics.js';

/** The text of the file as a report; throws with words of this app only. */
function reportOf(path) {
  if (!path) throw new Error('Usage: node scripts/pin-reliability-report.mjs <daily-counts.json>');
  let text, days;
  try { text = readFileSync(path, 'utf8'); } catch { throw new Error('That file could not be read.'); }
  try { days = JSON.parse(text); } catch { throw new Error('That file is not JSON.'); }
  return renderReport(days);
}

try {
  console.log(reportOf(process.argv[2]));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
