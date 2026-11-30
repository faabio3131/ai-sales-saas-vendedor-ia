import {writeFileSync} from 'node:fs';
import {governedFoodFixture} from '../tests/nfcoreGovernedJournalSupport';
if(process.env.NODE_ENV!=='test'||process.argv.length!==3)throw Error('SYNTHETIC_SOURCE_ONLY');
writeFileSync(process.argv[2],JSON.stringify(governedFoodFixture().source),{flag:'wx',mode:0o600});
