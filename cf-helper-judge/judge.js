'use strict';

// cf-helper-judge: sandboxed code execution service.
//
// POST /run { language, code, stdin, timeLimitSec, diagnose }
//   -> { verdict, stdout, stderr, timeMs, signal, error: {line, message} }
//
// Every run: prlimit (address space, CPU, pids, file size, file count)
// + hard wall-clock timeout + execution as the unprivileged `judge` user.
// diagnose=true builds C++ with ASan+UBSan so out-of-bounds / UB is caught
// with an exact line number (stricter than real CF judges, which only
// report a crash if the process dies).

const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PORT = parseInt(process.env.PORT || '8080', 10);
const TOKEN = process.env.JUDGE_TOKEN || '';
if (TOKEN.length < 16) {
  console.error('JUDGE_TOKEN missing or too short');
  process.exit(1);
}
const EXPECTED = Buffer.from(TOKEN, 'utf8');

const WORK_ROOT = '/work';
const RUN_USER = 'judge';
const RUN_UID = 10001;
const MAX_CODE = 64 * 1024;
const MAX_STDIN = 1024 * 1024;
const MAX_OUTPUT = 64 * 1024;
const COMPILE_TIMEOUT_MS = 30_000;
const MB = 1024 * 1024;

// asBytes = virtual address-space cap. JVM/V8 reserve large virtual ranges,
// so Java/Node get higher caps with heap limits enforced via -Xmx flags.
const LANGS = {
  cpp: {
    file: 'main.cpp',
    compile: 'g++ -O2 -std=c++17 main.cpp -o main',
    compileDiagnose: 'g++ -O1 -g -std=c++17 -fsanitize=address,undefined main.cpp -o main',
    run: './main',
    asBytes: 256 * MB,
  },
  python: { file: 'main.py', run: 'python3 main.py', asBytes: 512 * MB },
  java: {
    file: 'Main.java',
    compile: 'javac Main.java',
    run: 'java -Xmx256m Main',
    asBytes: 2 * 1024 * MB,
  },
  javascript: {
    file: 'main.js',
    run: 'node --max-old-space-size=256 main.js',
    asBytes: 2 * 1024 * MB,
  },
};

// Exit code 128+n -> signal n. The usual CP suspects:
const SIGNALS = {
  134: 'SIGABRT',
  136: 'SIGFPE',   // integer division by zero
  137: 'SIGKILL',
  138: 'SIGBUS',
  139: 'SIGSEGV',  // out-of-bounds / bad pointer, when it actually crashes
  152: 'SIGXCPU',  // CPU-time limit
};

const SIGNAL_HINTS = {
  SIGSEGV: 'invalid memory access (e.g. array index out of bounds, bad pointer, stack overflow from deep recursion)',
  SIGFPE: 'arithmetic error (e.g. division or modulo by zero, INT_MIN / -1)',
  SIGABRT: 'program aborted (e.g. failed assert, uncaught C++ exception, bad_alloc)',
  SIGBUS: 'misaligned or invalid memory access',
};

const OOM_PATTERN = /bad_alloc|MemoryError|OutOfMemoryError|Cannot allocate memory/;

function truncate(s) {
  return s.length > MAX_OUTPUT ? s.slice(0, MAX_OUTPUT) + '\n... [truncated]' : s;
}

// Spawn a shell command with a hard kill of the whole process group on timeout.
function exec(cmd, cwd, stdin, timeoutMs) {
  return new Promise((resolve) => {
    const started = Date.now();
    const proc = spawn('sh', ['-c', cmd], { cwd, detached: true });
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const killer = setTimeout(() => {
      timedOut = true;
      try {
        process.kill(-proc.pid, 'SIGKILL'); // kill the whole tree
      } catch {
        /* already dead */
      }
    }, timeoutMs);

    proc.stdout.on('data', (d) => { if (stdout.length < MAX_OUTPUT) stdout += d; });
    proc.stderr.on('data', (d) => { if (stderr.length < MAX_OUTPUT) stderr += d; });
    proc.on('error', (e) => {
      clearTimeout(killer);
      resolve({ code: -1, stdout: '', stderr: String(e), timedOut, ms: Date.now() - started });
    });
    proc.on('close', (code) => {
      clearTimeout(killer);
      resolve({ code, stdout: truncate(stdout), stderr: truncate(stderr), timedOut, ms: Date.now() - started });
    });

    if (stdin) proc.stdin.write(stdin);
    proc.stdin.end();
  });
}

// Wrap a command in resource limits + non-root demotion.
// Wall-clock time is enforced by the Node side (process-group kill), so the
// timedOut flag is always accurate; prlimit covers memory/procs/file size.
// asBytes = 0 skips the address-space cap (diagnose mode: ASan reserves
// ~30TB of virtual shadow on aarch64; physical RAM stays cgroup-capped).
function sandboxed(cmd, asBytes, stdinFile) {
  const input = stdinFile ? ` < ${stdinFile}` : '';
  const asFlag = asBytes > 0 ? ` --as=${asBytes}` : '';
  return (
    `prlimit${asFlag} --nproc=32 --fsize=${32 * MB} --nofile=64 ` +
    `runuser -u ${RUN_USER} -- sh -c '${cmd}${input}'`
  );
}

function classify(code, timedOut, stderr) {
  if (timedOut) return { verdict: 'TLE', signal: null };
  if (code === 0) return { verdict: 'OK', signal: null };
  const signal = SIGNALS[code] || null;
  if (code === 137) return { verdict: 'MLE', signal }; // OOM-killed
  if (code === 152) return { verdict: 'TLE', signal }; // CPU limit
  if (OOM_PATTERN.test(stderr)) return { verdict: 'MLE', signal };
  return { verdict: 'RE', signal };
}

// Best-effort extraction of { line, message } from compiler/runtime output.
function parseError(language, phase, stderr) {
  if (!stderr) return null;
  let m;
  switch (language) {
    case 'cpp':
      if (phase === 'compile') {
        m = stderr.match(/main\.cpp:(\d+):\d+: (?:fatal )?error: ([^\n]+)/);
        if (m) return { line: +m[1], message: m[2] };
      }
      m = stderr.match(/runtime error: ([^\n]+)/); // UBSan
      if (m) {
        const loc = stderr.match(/main\.cpp:(\d+)/);
        return { line: loc ? +loc[1] : null, message: m[1] };
      }
      m = stderr.match(/ERROR: (?:AddressSanitizer|UndefinedBehaviorSanitizer): ([^\n]+)/); // ASan
      if (m) {
        const loc = stderr.match(/#\d+ \S+ in \S+ [^\n]*main\.cpp:(\d+)/) || stderr.match(/main\.cpp:(\d+)/);
        return { line: loc ? +loc[1] : null, message: m[1] };
      }
      break;
    case 'python': {
      const frames = [...stderr.matchAll(/File "(?:[^"]*\/)?main\.py", line (\d+)/g)];
      const lines = stderr.trim().split('\n');
      const message = lines[lines.length - 1];
      if (frames.length) return { line: +frames[frames.length - 1][1], message };
      break;
    }
    case 'java': {
      const lines = stderr.trim().split('\n');
      const exc = lines.find((l) => /Exception|Error/.test(l));
      m = stderr.match(/Main\.java:(\d+)/);
      if (exc || m) return { line: m ? +m[1] : null, message: exc || lines[0] };
      break;
    }
    case 'javascript':
      m = stderr.match(/main\.js:(\d+)/);
      {
        const lines = stderr.trim().split('\n');
        const errLine = lines.find((l) => /\w*Error[: ]/.test(l)) || lines[0];
        if (m || errLine) return { line: m ? +m[1] : null, message: errLine };
      }
      break;
  }
  return null;
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '128kb' }));

let busy = false; // one execution at a time

app.post('/run', async (req, res) => {
  const provided = Buffer.from(req.get('x-judge-token') || '', 'utf8');
  if (provided.length !== EXPECTED.length || !crypto.timingSafeEqual(provided, EXPECTED)) {
    return res.status(401).json({ error: 'unauthorized' });
  }

  const body = req.body || {};
  const { language, code } = body;
  const stdin = typeof body.stdin === 'string' ? body.stdin : '';
  const timeLimitSec =
    typeof body.timeLimitSec === 'number' && body.timeLimitSec > 0
      ? Math.min(body.timeLimitSec, 30)
      : 2;
  const diagnose = body.diagnose === true;
  // Mirrors real judges (Codeforces defines ONLINE_JUDGE): skips templates'
  // freopen/debug blocks. Toggleable per request; default on.
  const onlineJudge = body.onlineJudge !== false;

  if (typeof code !== 'string' || code.length === 0 || code.length > MAX_CODE) {
    return res.status(400).json({ error: 'invalid code' });
  }
  if (stdin.length > MAX_STDIN) return res.status(400).json({ error: 'stdin too large' });
  if (!Object.prototype.hasOwnProperty.call(LANGS, language)) {
    return res.status(400).json({ error: 'unsupported language' });
  }
  if (busy) return res.status(429).json({ error: 'busy' });

  busy = true;
  const cfg = LANGS[language];
  const jobDir = fs.mkdtempSync(path.join(WORK_ROOT, 'job-'));
  try {
    const codePath = path.join(jobDir, cfg.file);
    fs.writeFileSync(codePath, code, { mode: 0o644 });
    if (stdin) fs.writeFileSync(path.join(jobDir, 'input.txt'), stdin, { mode: 0o644 });
    fs.chownSync(jobDir, RUN_UID, RUN_UID);
    fs.chownSync(codePath, RUN_UID, RUN_UID);
    if (stdin) fs.chownSync(path.join(jobDir, 'input.txt'), RUN_UID, RUN_UID);

    const asBytes = diagnose ? 0 : cfg.asBytes; // diagnose: no --as cap (ASan shadow), cgroup still caps physical RAM

    // Compile phase (C++/Java)
    let compileCmd = diagnose ? cfg.compileDiagnose || cfg.compile : cfg.compile;
    if (compileCmd && onlineJudge && language === 'cpp') {
      compileCmd = compileCmd.replace(/^g\+\+ /, 'g++ -DONLINE_JUDGE ');
    }
    if (compileCmd) {
      const c = await exec(
        `prlimit --as=${4 * 1024 * MB} --cpu=25 runuser -u ${RUN_USER} -- sh -c '${compileCmd}'`,
        jobDir, '', COMPILE_TIMEOUT_MS
      );
      if (c.code !== 0 || c.timedOut) {
        return res.json({
          verdict: 'CE', stdout: '', stderr: c.timedOut ? 'compilation timed out' : c.stderr,
          timeMs: c.ms, signal: null,
          error: parseError(language, 'compile', c.stderr),
        });
      }
    }

    // Run phase. Wall clock per language (interpreted langs get CF-style
    // slack); Node-side group kill makes the TLE verdict unambiguous.
    const wallMs =
      language === 'cpp'
        ? Math.min(timeLimitSec * 2 + 2, 20) * 1000
        : language === 'java'
          ? Math.min(timeLimitSec * 3 + 3, 30) * 1000
          : Math.min(timeLimitSec * 5 + 3, 30) * 1000;
    const run = await exec(
      sandboxed(cfg.run, asBytes, stdin ? 'input.txt' : null),
      jobDir, '', wallMs
    );

    let { verdict, signal } = classify(run.code, run.timedOut, run.stderr);
    // Sanitizers report but don't always abort: any sanitizer finding = RE.
    if (verdict === 'OK' && /Sanitizer|runtime error:/.test(run.stderr)) {
      verdict = 'RE';
    }
    let error = parseError(language, 'run', run.stderr);
    if (!error && signal) {
      error = { line: null, message: SIGNAL_HINTS[signal] || `process died with ${signal}` };
    }

    res.json({
      verdict, stdout: run.stdout, stderr: run.stderr,
      timeMs: run.ms, signal, error,
    });
  } finally {
    busy = false;
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
});

app.get('/health', (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log(`cf-helper-judge listening on ${PORT}`));
