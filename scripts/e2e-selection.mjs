// Shared CLI selection. Catalogs are data so --list never launches or touches scratch state.
export function selectSteps(catalog, argv = process.argv.slice(2)) {
  const positional = [];
  const groups = [];
  let from, list = false, help = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--list') list = true;
    else if (arg === '--help' || arg === '-h') help = true;
    else if (arg === '--group' || arg === '--from') {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      if (arg === '--group') groups.push(...value.split(','));
      else from = value;
    } else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    else positional.push(arg);
  }
  const loneStep = positional.length === 1 && !/[\\/:.]/.test(positional[0]);
  const scratchArg = loneStep ? undefined : positional[0];
  const only = loneStep ? positional[0] : positional[1];
  if (positional.length > 2 || [!!only, !!from, !!groups.length].filter(Boolean).length > 1) {
    throw new Error('Use [scratch-dir] [step], --group tags, or --from step');
  }
  if ((only && !catalog[only]) || (from && !catalog[from])) throw new Error(`Unknown step: ${only ?? from}`);
  const names = Object.keys(catalog);
  for (const [name, spec] of Object.entries(catalog)) {
    if (!spec.tags.length) throw new Error(`Missing tags: ${name}`);
    for (const dep of spec.needs) {
      if (!catalog[dep] || names.indexOf(dep) >= names.indexOf(name)) throw new Error(`Invalid earlier dependency: ${name} -> ${dep}`);
    }
  }
  for (const tag of groups) if (!names.some(n => catalog[n].tags.includes(tag))) throw new Error(`Unknown group: ${tag}`);
  if (help || list) {
    if (help) console.log('Usage: [scratch-dir] [step] | [scratch-dir] --group tag[,tag] | [scratch-dir] --from step\n--list lists steps without launching. --from preserves and resumes the previous scratch run.');
    else for (const [name, spec] of Object.entries(catalog)) console.log(`${name}\t[${spec.tags.join(', ')}]${spec.needs.length ? ` needs: ${spec.needs.join(', ')}` : ''}`);
    process.exit(0);
  }
  const selected = new Set();
  const include = name => {
    if (selected.has(name)) return;
    selected.add(name);
    for (const dep of catalog[name].needs) include(dep);
  };
  if (groups.length) {
    for (const name of names) if (catalog[name].tags.some(tag => groups.includes(tag))) include(name);
  } else if (only) selected.add(only); // Keep positional mode's cheap-prerequisites-only contract.
  else for (const name of names) if (!from || names.indexOf(name) >= names.indexOf(from)) selected.add(name);
  for (const name of names) if (catalog[name].always) selected.add(name);
  return { scratchArg, only, from, catalog, selected };
}
