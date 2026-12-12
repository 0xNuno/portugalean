// Make an access code for more questions a day: node portal/worker/new-token.mjs 200 "note"
// Prints the code to give to the person, and the command that stores only its hash.
import { createHash, randomBytes } from 'node:crypto';
const daily = Number(process.argv[2] || 100);
if (!Number.isInteger(daily) || daily < 1) throw new Error('daily must be a whole number of questions');
const note = process.argv[3] || '';
const code = randomBytes(18).toString('base64url');
const hash = createHash('sha256').update(code).digest('hex');
console.log(`code: ${code}`);
console.log(`link: <site>/lei/perguntar.html?codigo=${code}`);
const shell = (v) => `'${v.replace(/'/g, `'\\''`)}'`; // single-quoted for sh
console.log(`store: npx wrangler kv key put --binding TOKENS ${shell(`token:${hash}`)} ${shell(JSON.stringify({ plan: 'premium', daily, note }))}`);
