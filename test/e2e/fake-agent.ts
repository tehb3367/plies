// A scripted agent that drives plies only through the CLI, the way the skill tells real agents to.
export {};
const RV = process.env.PLIES_CMD ?? 'plies';

async function plies(args: string[], stdin?: string) {
  const p = Bun.spawn([RV, ...args], { stdin: stdin ? Buffer.from(stdin) : 'ignore', stdout: 'pipe', stderr: 'pipe' });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { code, out, err, json: out.trim() ? JSON.parse(out) : null };
}

function fail(msg: string): never {
  console.error(`fake-agent: ${msg}`);
  process.exit(1);
}

const cmd = process.argv[2];
if (cmd === 'plan') {
  const review = await plies(['review', '--json', '--patch']);
  if (review.code !== 0) fail(`plies review failed: ${review.err}`);
  type F = { path: string; status: string; hunks: { id: string }[] };
  const files = review.json.files as F[];
  const ids = (pred: (f: F) => boolean) => files.filter(pred).flatMap((f) => f.hunks.map((h) => h.id));
  const ts = ids((f) => /\.tsx?$/.test(f.path) && f.status === 'modified');
  const pyGo = ids((f) => /\.(py|go)$/.test(f.path));
  const mech = ids((f) => !(/\.tsx?$/.test(f.path) && f.status === 'modified') && !/\.(py|go)$/.test(f.path));
  const plan = (drop: boolean) => ({
    version: 1,
    title: 'Cache lookups and polish the UI',
    layers: [
      { id: 'L1', group: 'Core', title: 'Cached API and active rows', why: 'Wraps hot lookups in the cache and marks active rows. Check the cache key per handler.', risk: 'med', hunks: ts },
      { id: 'L2', group: 'Tools', title: 'Report formatting and greeting', why: 'Pretty-printed reports and a friendlier greeting.', risk: 'low', dependsOn: ['L1'], hunks: drop ? pyGo.slice(1) : pyGo },
      { id: 'L3', group: 'Mechanical', title: 'Rename, logo and lockfile', why: 'No logic: a rename, a new logo and the lockfile bump.', risk: 'low', hunks: mech },
    ],
  });
  const bad = await plies(['stack', 'set', '--stdin', '--json'], JSON.stringify(plan(true)));
  if (bad.code !== 2) fail(`expected exit 2 for a plan missing a hunk, got ${bad.code}`);
  const missing = (bad.json.missing as { id: string }[]).map((m) => m.id);
  if (missing.length !== 1 || missing[0] !== pyGo[0]) fail(`expected missing [${pyGo[0]}], got ${JSON.stringify(missing)}`);
  console.log(`rejected plan: missing ${missing[0]}`);
  const good = await plies(['stack', 'set', '--stdin', '--json'], JSON.stringify(plan(false)));
  if (good.code !== 0) fail(`corrected plan rejected: ${good.out}${good.err}`);
  console.log(`plan accepted: ${ts.length + pyGo.length + mech.length} hunks in 3 layers`);
} else if (cmd === 'wait-reply') {
  const w = await plies(['wait', '--timeout', '60', '--json']);
  if (w.code !== 0 || w.json.event !== 'asks') fail(`expected asks, got ${w.out}${w.err}`);
  for (const ask of w.json.asks) {
    console.log(`ask: ${ask.body}`);
    const r = await plies(['reply', '--to', ask.id, '--body', 'Because handler3 is the hot path.', '--json']);
    if (r.code !== 0) fail(`reply failed: ${r.err}`);
  }
} else if (cmd === 'explain-reply') {
  const w = await plies(['wait', '--timeout', '60', '--json']);
  if (w.code !== 0 || w.json.event !== 'asks') fail(`expected asks, got ${w.out}${w.err}`);
  if (w.json.learning !== true) fail('plies wait should report learning mode');
  for (const ask of w.json.asks) {
    if (!ask.learning) fail('the x ask should be marked learning');
    console.log(`explain: ${ask.body.split('\n')[0]}`);
    const r = await plies(['reply', '--to', ask.id, '--body', 'This line brings in tools from another file, like borrowing a book.', '--json']);
    if (r.code !== 0) fail(`reply failed: ${r.err}`);
  }
} else if (cmd === 'plan-workspace') {
  const review = await plies(['review', '--json']);
  if (review.code !== 0 || !review.json.workspace) fail(`expected a workspace review: ${review.out}${review.err}`);
  const ids = (repo: string) => (review.json.files as { repo: string; hunks: { id: string }[] }[]).filter((f) => f.repo === repo).flatMap((f) => f.hunks.map((h) => h.id));
  const plan = {
    version: 1,
    title: 'Cache user lookups across the stack',
    layers: [
      { id: 'L1', group: 'Config', title: 'Turn the cache on', why: 'Enables the cache with a 60 s TTL.', risk: 'med', hunks: ids('config') },
      { id: 'L2', group: 'Backend', title: 'Cached getUser', why: 'Wraps the user lookup in the cache.', risk: 'high', dependsOn: ['L1'], hunks: ids('be') },
      { id: 'L3', group: 'Frontend', title: 'Show the user name', why: 'Renders the name from the new hook.', risk: 'low', dependsOn: ['L2'], hunks: ids('fe') },
    ],
  };
  const r = await plies(['stack', 'set', '--stdin', '--json'], JSON.stringify(plan));
  if (r.code !== 0) fail(`workspace plan rejected: ${r.out}${r.err}`);
  console.log(`workspace plan accepted across ${review.json.repos.length} repos`);
} else if (cmd === 'review-import') {
  // Step 5 of the skill: findings from a review skill, in the /code-review shape.
  const findings = {
    findings: [
      { file: 'src/api.ts', line: 4, severity: 'important', category: 'correctness', short_summary: 'Cache key ignores id',
        summary: 'cache.wrap() is called without a key, so every handler3(id) shares one cached value.',
        failure_scenario: 'handler3("a") then handler3("b") returns the value for "a".' },
      { file: 'src/view.tsx', line: 36, severity: 'nit', summary: 'Row35 switched from div to span; other rows are divs.' },
      { file: 'README.md', line: 1, summary: 'not part of this change' },
    ],
  };
  const r = await plies(['findings', 'import', '--stdin', '--source', 'code-review', '--json'], JSON.stringify(findings));
  if (r.code !== 0) fail(`findings import failed: ${r.out}${r.err}`);
  if (r.json.imported !== 2 || r.json.skipped.length !== 1) fail(`unexpected import result: ${r.out}`);
  console.log(`imported ${r.json.imported} findings, skipped ${r.json.skipped.length}`);
} else fail(`unknown command ${cmd}`);
