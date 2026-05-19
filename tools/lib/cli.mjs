// Shared CLI helpers: tiny --flag parser, no deps.

export function parseArgs(argv) {
  const result = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      result.help = true;
      continue;
    }
    const match = token.match(/^--([a-z][a-z0-9-]*)(?:=(.*))?$/i);
    if (!match) {
      result._.push(token);
      continue;
    }
    const [, rawName, inline] = match;
    const name = camelCase(rawName);
    const value = inline ?? (argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : true);
    if (inline === undefined && value !== true) i += 1;
    result[name] = value;
  }
  return result;
}

function camelCase(value) {
  return value.replace(/-([a-z])/g, (_, char) => char.toUpperCase());
}
