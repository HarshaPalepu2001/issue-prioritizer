// Instrumentation exercises the current production page, not a stale copy.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { TECHNICIAN_PAGE_HTML } from '../../src/technician-page.js';
const directory = process.argv[2];
if (!directory) throw new Error('Pass the generated test-assets directory.');
mkdirSync(directory, { recursive: true });
writeFileSync(join(directory, 'technician.html'), TECHNICIAN_PAGE_HTML);
