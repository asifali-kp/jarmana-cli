import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/**
 * Strip the contents of single- and double-quoted strings so shell-level checks
 * do not trigger on text inside commit messages, grep patterns, or echo args.
 * Heredoc bodies are intentionally left intact.
 */
function stripQuotedContents(cmd) {
  let out = '';
  let i = 0;
  const n = cmd.length;
  while (i < n) {
    const ch = cmd[i];
    if (ch === '\\' && i + 1 < n) {
      out += ch + cmd[i + 1];
      i += 2;
      continue;
    }
    if (ch === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end === -1) {
        out += cmd.slice(i);
        break;
      }
      out += "''";
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (cmd[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (cmd[j] === '"') {
          closed = true;
          break;
        }
        j += 1;
      }
      if (!closed) {
        out += cmd.slice(i);
        break;
      }
      out += '""';
      i = j + 1;
      continue;
    }
    out += ch;
    i += 1;
  }
  return out;
}

const WRAPPER_PREFIXES = new Set([
  'sudo',
  'command',
  'xargs',
  'env',
  'time',
  'nohup',
  'nice',
  'timeout',
  'stdbuf',
  'exec',
]);

const WRAPPER_ARG_FLAGS = {
  xargs: new Set(['-I', '-i', '-n', '-P', '-L', '-d', '-s', '-E']),
  sudo: new Set(['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U']),
  env: new Set(['-u', '-C', '-S']),
  nice: new Set(['-n']),
  timeout: new Set(['-k', '-s']),
  stdbuf: new Set(['-i', '-o', '-e']),
  exec: new Set(['-a']),
};

const SHELL_NAMES = new Set(['bash', 'sh', 'zsh', 'dash']);
const NODE_NAMES = new Set(['node']);
const PYTHON_NAMES = new Set(['python', 'python3', 'py']);
const PWSH_NAMES = new Set(['pwsh', 'powershell']);
const ALLOWED_REDIRECT_TARGETS = /^(\/dev\/null|nul|\$null|&\d+|&-)$/i;
const MAX_NESTED_DEPTH = 3;

function normalizeCmdName(token) {
  const base = token.replace(/^.*[\\/]/, '');
  return base.replace(/\.exe$/i, '').toLowerCase();
}

/**
 * Skip leading env assignments and wrapper commands (with their options and
 * option arguments) to find the index of the wrapped command token.
 */
function skipWrappers(tokens, getValue = (t) => t, getCmdSource = (t) => t) {
  let idx = 0;
  while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(getValue(tokens[idx]))) {
    idx += 1;
  }
  while (idx < tokens.length && WRAPPER_PREFIXES.has(normalizeCmdName(getCmdSource(tokens[idx])))) {
    const wrapper = normalizeCmdName(getCmdSource(tokens[idx]));
    const argFlags = WRAPPER_ARG_FLAGS[wrapper];
    idx += 1;
    while (idx < tokens.length) {
      const tok = getValue(tokens[idx]);
      if (tok === '--') {
        idx += 1;
        break;
      }
      if (/^-/.test(tok)) {
        idx += 1;
        if (argFlags && argFlags.has(tok) && idx < tokens.length) {
          idx += 1;
        }
        continue;
      }
      if ((wrapper === 'env' || wrapper === 'sudo') && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tok)) {
        idx += 1;
        continue;
      }
      break;
    }
    if (wrapper === 'timeout' && idx < tokens.length) {
      idx += 1;
    }
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(getValue(tokens[idx]))) {
      idx += 1;
    }
  }
  return idx;
}

function parseSegment(seg) {
  const tokens = seg.trim().split(/\s+/).filter(Boolean);
  const idx = skipWrappers(tokens);
  if (idx >= tokens.length) return null;
  const cmd = normalizeCmdName(tokens[idx]);
  const argsTokens = tokens.slice(idx + 1);
  return { cmd, argsTokens, args: argsTokens.join(' ') };
}

/**
 * Split the unstripped command into segments on shell separators outside quotes,
 * keeping fd-duplication and &> / >| redirection operators intact.
 */
function splitRawSegments(cmd) {
  const segments = [];
  let cur = '';
  let i = 0;
  const n = cmd.length;
  while (i < n) {
    const ch = cmd[i];
    if (ch === '\\' && i + 1 < n) {
      cur += ch + cmd[i + 1];
      i += 2;
      continue;
    }
    if (ch === "'") {
      const end = cmd.indexOf("'", i + 1);
      if (end === -1) {
        cur += ch;
        i += 1;
        continue;
      }
      cur += cmd.slice(i, end + 1);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let closed = false;
      while (j < n) {
        if (cmd[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (cmd[j] === '"') {
          closed = true;
          break;
        }
        j += 1;
      }
      if (!closed) {
        cur += ch;
        i += 1;
        continue;
      }
      cur += cmd.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '>') {
      const rest = cmd.slice(i);
      const fdDup = rest.match(/^>&(?:\d+|-)/);
      if (fdDup) {
        cur += fdDup[0];
        i += fdDup[0].length;
        continue;
      }
      if (rest.startsWith('>|') && !rest.startsWith('>||')) {
        cur += '>|';
        i += 2;
        continue;
      }
    }
    if (ch === '&') {
      const rest = cmd.slice(i);
      const ampRedir = rest.match(/^&>>?/);
      if (ampRedir) {
        cur += ampRedir[0];
        i += ampRedir[0].length;
        continue;
      }
    }
    if ((ch === '&' && cmd[i + 1] === '&') || (ch === '|' && cmd[i + 1] === '|')) {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 2;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '&' || ch === '(' || ch === ')' || ch === '\n') {
      if (cur.trim()) segments.push(cur.trim());
      cur = '';
      i += 1;
      continue;
    }
    cur += ch;
    i += 1;
  }
  if (cur.trim()) segments.push(cur.trim());
  return segments;
}

/**
 * Tokenize a raw segment into { raw, value, quoted } entries, preserving quotes
 * for unquoted-value extraction while keeping raw text for path normalization.
 */
function tokenizeRawSegment(seg) {
  const tokens = [];
  let i = 0;
  const n = seg.length;
  while (i < n) {
    while (i < n && /\s/.test(seg[i])) i += 1;
    if (i >= n) break;
    const start = i;
    let value = '';
    let quoted = false;
    while (i < n && !/\s/.test(seg[i])) {
      const ch = seg[i];
      if (ch === '\\' && i + 1 < n) {
        value += seg[i + 1];
        i += 2;
        continue;
      }
      if (ch === "'") {
        quoted = true;
        const end = seg.indexOf("'", i + 1);
        if (end === -1) {
          value += seg.slice(i + 1);
          i = n;
          break;
        }
        value += seg.slice(i + 1, end);
        i = end + 1;
        continue;
      }
      if (ch === '"') {
        quoted = true;
        i += 1;
        while (i < n && seg[i] !== '"') {
          if (seg[i] === '\\' && i + 1 < n) {
            const next = seg[i + 1];
            if (next === '"' || next === '\\' || next === '$' || next === '`') {
              value += next;
            } else {
              value += '\\' + next;
            }
            i += 2;
            continue;
          }
          value += seg[i];
          i += 1;
        }
        if (i < n && seg[i] === '"') i += 1;
        continue;
      }
      value += ch;
      i += 1;
    }
    tokens.push({ raw: seg.slice(start, i), value, quoted });
  }
  return tokens;
}

function formatNestedReason(reason) {
  return reason.startsWith('nested shell:') ? reason : `nested shell: ${reason}`;
}

function checkNestedShell(rawSeg, depth) {
  const tokens = tokenizeRawSegment(rawSeg);
  const cmdIdx = skipWrappers(
    tokens,
    (t) => t.value,
    (t) => (t.quoted ? t.value : t.raw),
  );
  if (cmdIdx >= tokens.length) return null;

  const cmdTok = tokens[cmdIdx];
  const cmd = normalizeCmdName(cmdTok.quoted ? cmdTok.value : cmdTok.raw);
  const rest = tokens.slice(cmdIdx + 1);

  if (SHELL_NAMES.has(cmd)) {
    let j = 0;
    while (j < rest.length) {
      const tok = rest[j].value;
      if (tok === '--') break;
      if (tok.startsWith('-') && !tok.startsWith('--')) {
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(tok)) {
          let payloadIdx = j + 1;
          if (payloadIdx < rest.length && rest[payloadIdx].value === '--') payloadIdx += 1;
          if (payloadIdx < rest.length) {
            const inner = checkCommand(rest[payloadIdx].value, depth + 1);
            if (inner.blocked) return formatNestedReason(inner.reason);
          }
          break;
        }
        if (tok === '-o' || tok === '-O') {
          j += 2;
          continue;
        }
        j += 1;
        continue;
      }
      if (tok.startsWith('--')) {
        if (tok === '--rcfile' || tok === '--init-file') {
          j += 2;
          continue;
        }
        j += 1;
        continue;
      }
      break;
    }
  } else if (cmd === 'cmd') {
    let j = 0;
    while (j < rest.length) {
      const tok = rest[j].value;
      if (/^\/c$/i.test(tok)) {
        const tail = rest.slice(j + 1);
        if (tail.length > 0) {
          const payload = tail.map((t) => (t.quoted ? t.value : t.raw)).join(' ');
          const inner = checkCommand(payload, depth + 1);
          if (inner.blocked) return formatNestedReason(inner.reason);
        }
        break;
      }
      if (/^[\/-]/.test(tok)) {
        j += 1;
        continue;
      }
      break;
    }
  } else if (PWSH_NAMES.has(cmd)) {
    let j = 0;
    while (j < rest.length) {
      const tok = rest[j].value;
      if (/^-(?:e|en|enc|enco|encod|encode|encoded|encodedc|encodedco|encodedcom|encodedcomm|encodedcomma|encodedcomman|encodedcommand)$/i.test(tok)) {
        return 'encoded PowerShell command cannot be checked';
      }
      if (/^-(?:c|co|com|comm|comma|comman|command)$/i.test(tok)) {
        const tail = rest.slice(j + 1);
        if (tail.length > 0) {
          const payload = tail.map((t) => (t.quoted ? t.value : t.raw)).join(' ');
          const inner = checkCommand(payload, depth + 1);
          if (inner.blocked) return formatNestedReason(inner.reason);
        }
        break;
      }
      if (/^-(?:ep|ex|executionpolicy|f|file|if|inputformat|of|outputformat|v|version|w|windowstyle|wd|workingdirectory|settingsfile|configurationname|config)$/i.test(tok)) {
        j += 2;
        continue;
      }
      if (tok.startsWith('-')) {
        j += 1;
        continue;
      }
      break;
    }
  }

  return null;
}

function checkRedirection(stripped) {
  // Remove bash [[ ... ]] conditional expressions so > inside them is not treated as redirection.
  const cleaned = stripped.replace(/\[\[[\s\S]*?\]\]/g, ' ');
  const re = /(?<![-=|<>])(?:\d+|&|\*)?(?:>>|>(?:\|(?!\|))?)(?![>=])(\s*(?:(?:&\d+|&-)(?=[\s;|&()<>]|$)|&?[^\s;|&()<>]+))?/g;
  let match;
  while ((match = re.exec(cleaned)) !== null) {
    const target = (match[1] || '').trim();
    if (!target) continue;
    if (!ALLOWED_REDIRECT_TARGETS.test(target)) {
      return 'output redirection to a file';
    }
  }
  return null;
}

function checkGit(argsTokens) {
  let i = 0;
  while (i < argsTokens.length && argsTokens[i].startsWith('-')) {
    const flag = argsTokens[i];
    i += 1;
    if ((flag === '-C' || flag === '-c' || flag === '--git-dir' || flag === '--work-tree') && i < argsTokens.length) {
      i += 1;
    }
  }
  const sub = (argsTokens[i] || '').toLowerCase();
  const rest = argsTokens.slice(i + 1);
  const restStr = rest.join(' ');

  if (sub === 'apply') return 'git apply changes files';
  if (sub === 'am') return 'git am changes files';
  if (sub === 'restore') return 'git restore changes files';
  if (sub === 'clean') return 'git clean deletes files';
  if (sub === 'merge') return 'git merge changes files';
  if (sub === 'rebase') return 'git rebase changes files';
  if (sub === 'cherry-pick') return 'git cherry-pick changes files';
  if (sub === 'revert') return 'git revert changes files';
  if (sub === 'pull') return 'git pull changes files';
  if (sub === 'checkout' && rest.includes('--')) return 'git checkout -- changes files';
  if (sub === 'stash' && /^(pop|apply)$/i.test(rest[0] || '')) return `git stash ${rest[0].toLowerCase()} changes files`;
  if (sub === 'reset' && /(?:^|\s)--hard(?:\s|$)/.test(restStr)) return 'git reset --hard changes files';
  return null;
}

function checkSegment(parsed) {
  const { cmd, argsTokens, args } = parsed;

  if (cmd === 'tee') return 'tee writes to files';
  if (cmd === 'sed' && /(?:^|\s)-(?:[a-zA-Z]*i|--in-place)\b/.test(args)) return 'sed -i edits files in place';
  if (cmd === 'perl' && /(?:^|\s)-[a-zA-Z]*i/.test(args)) return 'perl -i edits files in place';
  if ((cmd === 'awk' || cmd === 'gawk') && /(?:^|\s)-i\s+inplace\b/.test(args)) return 'awk -i inplace edits files in place';
  if (cmd === 'dd' && /(?:^|\s)of=/.test(args)) return 'dd of= writes to a file';
  if (cmd === 'truncate') return 'truncate modifies files';
  if (cmd === 'touch') return 'touch creates or modifies files';
  if (cmd === 'patch') return 'patch modifies files';
  if (cmd === 'install') return 'install writes files';
  if (cmd === 'cp') return 'cp copies files';
  if (cmd === 'mv') return 'mv moves or renames files';
  if (cmd === 'ln') return 'ln creates links';
  if (cmd === 'rsync') return 'rsync syncs files';
  if (cmd === 'rm') return 'rm deletes files';

  if (cmd === 'git') return checkGit(argsTokens);

  if (cmd === 'set-content' || cmd === 'sc') return 'Set-Content writes files';
  if (cmd === 'add-content' || cmd === 'ac') return 'Add-Content writes files';
  if (cmd === 'out-file') return 'Out-File writes files';
  if (cmd === 'copy-item') return 'Copy-Item copies files';
  if (cmd === 'move-item') return 'Move-Item moves files';
  if (cmd === 'remove-item') return 'Remove-Item deletes files';
  if (cmd === 'rename-item') return 'Rename-Item renames files';
  if (cmd === 'new-item' || cmd === 'ni') {
    const isDir = /-(?:itemtype|type)\s+dir(?:ectory)?\b/i.test(args);
    if (!isDir && (/-(?:itemtype|type)\s+file\b/i.test(args) || args.trim().length > 0)) {
      return 'New-Item creates files';
    }
  }

  return null;
}

function checkInlineSegment(cmd, args, targetText) {
  const isNode = NODE_NAMES.has(cmd);
  const isPython = PYTHON_NAMES.has(cmd);
  const isPwsh = PWSH_NAMES.has(cmd);
  const hasHeredoc = /<</.test(args);

  const isInline =
    (isNode && (/(?:^|\s)-(?:e|p|pe|ep|-eval|-print)\b/.test(args) || hasHeredoc)) ||
    (isPython && (/(?:^|\s)-c\b/.test(args) || hasHeredoc)) ||
    (isPwsh && /(?:^|\s)-(?:c|-?command)\b/i.test(args));

  if (!isInline) return null;

  if (
    /\b(writeFileSync|appendFileSync|createWriteStream|copyFileSync|cpSync|renameSync|rmSync|unlinkSync|truncateSync)\b/.test(
      targetText,
    )
  ) {
    return 'inline code writes files';
  }
  if (/\bfs\.write(?:File|Sync)?\b/.test(targetText)) {
    return 'inline code writes files (fs.write)';
  }
  if (
    /\b(?:fs\.)?promises\.(?:writeFile|appendFile|copyFile|cp|rename|rm|unlink|truncate)\b/.test(targetText) ||
    (isNode && /\bwriteFile\s*\(/.test(targetText))
  ) {
    return 'inline code writes files (fs.promises)';
  }
  if (isPython) {
    if (/\bopen\s*\([^)]*(?:['"][wa]\+?b?['"]|mode\s*=\s*['"][wa])/.test(targetText)) {
      return 'python -c open() writes files';
    }
    if (/\bshutil\.(?:copy(?:2|file|fileobj|mode|stat|tree)?|move|rmtree)\b/.test(targetText)) {
      return 'python -c shutil writes or deletes files';
    }
    if (/\bos\.(?:remove|rename|replace|unlink)\b/.test(targetText)) {
      return 'python -c os.remove/rename modifies files';
    }
  }
  if (/\bPath\s*\([^)]*\)\s*\.\s*write_(?:text|bytes)\b/.test(targetText)) {
    return 'Path.write_text/write_bytes writes files';
  }
  return null;
}

/**
 * Check whether a shell command attempts to write or modify project files.
 * @param {string} command
 * @param {number} [depth]
 * @returns {{ blocked: boolean, reason: string|null }}
 */
export function checkCommand(command, depth = 0) {
  if (typeof command !== 'string' || !command.trim()) {
    return { blocked: false, reason: null };
  }
  if (depth > MAX_NESTED_DEPTH) {
    return { blocked: true, reason: 'nested shell depth limit exceeded' };
  }

  const stripped = stripQuotedContents(command);

  const redirReason = checkRedirection(stripped);
  if (redirReason) return { blocked: true, reason: redirReason };

  if (/\[(?:System\.)?IO\.File\]::Write/i.test(stripped)) {
    return { blocked: true, reason: '[IO.File]::Write writes files' };
  }

  const rawSegments = splitRawSegments(command);
  for (const rawSeg of rawSegments) {
    const nestedReason = checkNestedShell(rawSeg, depth);
    if (nestedReason) return { blocked: true, reason: nestedReason };

    const strippedSeg = stripQuotedContents(rawSeg);
    const parsed = parseSegment(strippedSeg);
    if (!parsed) continue;
    const inlineReason = checkInlineSegment(
      parsed.cmd,
      parsed.args,
      /<</.test(strippedSeg) ? command : rawSeg,
    );
    if (inlineReason) return { blocked: true, reason: inlineReason };
  }

  const segReady = stripped.replace(/(?:\d*>&(?:\d+|-)|&>>?)/g, ' ');
  const segments = segReady.split(/(?:&&|\|\||[;|&()\n])+/).filter((s) => s.trim());

  for (const seg of segments) {
    const parsed = parseSegment(seg);
    if (!parsed) continue;
    const reason = checkSegment(parsed);
    if (reason) return { blocked: true, reason };
  }

  return { blocked: false, reason: null };
}

function main() {
  try {
    const input = readFileSync(0, 'utf8');
    let parsed;
    try {
      parsed = JSON.parse(input);
    } catch {
      process.exit(0);
    }
    const command = parsed?.tool_input?.command || '';
    const { blocked, reason } = checkCommand(command);
    if (blocked) {
      process.stderr.write(
        `Blocked by Jarmana: ${reason}. In Jarmana, Claude never writes files. Hand the change to a Gemini agent (mcp__jarmana__run_agents, mode "accept-edits"), then review and merge it with merge_job.\n`,
      );
      process.exit(2);
    }
    process.exit(0);
  } catch {
    process.exit(0);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
