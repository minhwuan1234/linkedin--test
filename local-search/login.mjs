import { login } from './search.mjs';

login().catch(error => { console.error(error.message); process.exitCode = 1; });
