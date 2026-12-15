// mgtechdemo's settings (config/sites/mgtechdemo.json) for tests: the two
// spaces the app ran on before settings moved out of the code.
import { readFileSync } from 'node:fs';
import { visitSpacesFrom } from '../../src/field-visit-config.js';

export const MGTECHDEMO = JSON.parse(readFileSync(new URL('../../config/sites/mgtechdemo.json', import.meta.url), 'utf8'));
export const MGTECHDEMO_SPACES = MGTECHDEMO.spaces;
export const MGTECHDEMO_VISIT_SPACES = visitSpacesFrom(MGTECHDEMO_SPACES);
