#!/usr/bin/env node
// Runs the IndexNow notice from the consuming site's cwd, after its build.
// See scripts/indexnow.mjs.
import { main } from '../scripts/indexnow.mjs';

await main();
