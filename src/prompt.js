// Prompt for a secret on the terminal with echo disabled.
// The value is never printed back, logged, or included in errors.

export class PromptAbortedError extends Error {
  constructor() {
    super('入力がキャンセルされました');
    this.name = 'PromptAbortedError';
  }
}

// Prompt for one line of non-secret input (e.g. a menu choice).
// Resolves with the trimmed line; on EOF resolves with what was read.
export function promptLine(question, { input = process.stdin, output = process.stdout } = {}) {
  return new Promise((resolve, reject) => {
    output.write(question);
    let buf = '';
    let settled = false;
    const cleanup = () => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      if (typeof input.pause === 'function') input.pause();
    };
    const finish = (value) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(value);
    };
    const onData = (chunk) => {
      buf += chunk;
      const idx = buf.search(/\r?\n/);
      if (idx >= 0) finish(buf.slice(0, idx).trim());
    };
    const onEnd = () => finish(buf.trim());
    input.setEncoding('utf8');
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', reject);
    if (typeof input.resume === 'function') input.resume();
  });
}

export function promptHidden(question, { input = process.stdin, output = process.stdout } = {}) {
  if (!input.isTTY) {
    // Non-interactive stdin (pipe / redirect): read a single line.
    // Used by scripts and tests; the caller chose this input channel.
    return new Promise((resolve, reject) => {
      let buf = '';
      input.setEncoding('utf8');
      input.on('data', (chunk) => {
        buf += chunk;
      });
      input.on('end', () => resolve(buf.split(/\r?\n/, 1)[0].trim()));
      input.on('error', reject);
      output.write(question);
    });
  }

  return new Promise((resolve, reject) => {
    output.write(question);
    let value = '';
    const wasRaw = input.isRaw;
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');

    const cleanup = () => {
      input.setRawMode(wasRaw);
      input.pause();
      input.removeListener('data', onData);
    };
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\n' || ch === '\r' || ch === '\u0004') {
          cleanup();
          output.write('\n');
          resolve(value.trim());
          return;
        }
        if (ch === '\u0003') {
          // Ctrl+C
          cleanup();
          output.write('\n');
          reject(new PromptAbortedError());
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          value = value.slice(0, -1);
          continue;
        }
        if (ch >= ' ' && ch !== '\u001b') {
          value += ch;
        }
      }
    };
    input.on('data', onData);
  });
}
