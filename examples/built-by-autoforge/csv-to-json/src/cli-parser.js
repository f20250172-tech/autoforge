export function parseArgs(argv = []) {
  let inputFile = null;
  const filters = [];
  let selectCols = null;
  let pretty = false;
  let outFile = null;
  let help = false;
  let version = false;
  let parseError = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--version' || arg === '-v') {
      version = true;
    } else if (arg === '--pretty') {
      pretty = true;
    } else if (arg === '--out') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        parseError = 'Missing value for --out flag';
        break;
      }
      outFile = argv[++i];
    } else if (arg.startsWith('--out=')) {
      outFile = arg.slice(6);
    } else if (arg === '--select') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        parseError = 'Missing value for --select flag';
        break;
      }
      const val = argv[++i];
      selectCols = val.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg.startsWith('--select=')) {
      selectCols = arg.slice(9).split(',').map((s) => s.trim()).filter(Boolean);
    } else if (arg === '--filter') {
      if (i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
        parseError = 'Missing value for --filter flag';
        break;
      }
      const val = argv[++i];
      const eqIdx = val.indexOf('=');
      if (eqIdx === -1) {
        filters.push({ column: val.trim(), value: '' });
      } else {
        filters.push({
          column: val.slice(0, eqIdx).trim(),
          value: val.slice(eqIdx + 1)
        });
      }
    } else if (arg.startsWith('--filter=')) {
      const val = arg.slice(9);
      const eqIdx = val.indexOf('=');
      if (eqIdx === -1) {
        filters.push({ column: val.trim(), value: '' });
      } else {
        filters.push({
          column: val.slice(0, eqIdx).trim(),
          value: val.slice(eqIdx + 1)
        });
      }
    } else if (arg.startsWith('-')) {
      parseError = `Unknown option: ${arg}`;
    } else {
      if (inputFile === null) {
        inputFile = arg;
      }
    }
  }

  return {
    inputFile,
    filters,
    selectCols,
    pretty,
    outFile,
    help,
    version,
    parseError
  };
}
