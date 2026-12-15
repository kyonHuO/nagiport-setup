import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { checkConnection } from '../src/check.js';

// Local mock gateway: good key "ngp_good" passes everything;
// "ngp_poor" passes auth but the chat call returns 402;
// anything else gets 401.
function startMock() {
  const server = http.createServer((req, res) => {
    const auth = req.headers.authorization ?? '';
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') {
      if (auth === 'Bearer ngp_good' || auth === 'Bearer ngp_poor') {
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'qwen4-35b-a3b-uncensored-free' }] }));
      } else {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: { message: 'invalid key' } }));
      }
      return;
    }
    if (req.url === '/v1/chat/completions') {
      if (auth === 'Bearer ngp_good') {
        res.end(JSON.stringify({ id: 'x', choices: [{ message: { role: 'assistant', content: 'pong' } }] }));
      } else if (auth === 'Bearer ngp_poor') {
        res.statusCode = 402;
        res.end(JSON.stringify({ error: { message: 'insufficient balance' } }));
      } else {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: { message: 'invalid key' } }));
      }
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, base: `http://127.0.0.1:${server.address().port}/v1` });
    });
  });
}

test('success path: models + free-model chat both OK', async () => {
  const { server, base } = await startMock();
  try {
    const result = await checkConnection('ngp_good', { base });
    assert.equal(result.ok, true);
    assert.equal(result.stage, 'done');
  } finally {
    server.close();
  }
});

test('invalid key -> auth stage', async () => {
  const { server, base } = await startMock();
  try {
    const result = await checkConnection('ngp_wrong', { base });
    assert.equal(result.ok, false);
    assert.equal(result.stage, 'auth');
    assert.equal(result.status, 401);
  } finally {
    server.close();
  }
});

test('402 on chat -> quota stage', async () => {
  const { server, base } = await startMock();
  try {
    const result = await checkConnection('ngp_poor', { base });
    assert.equal(result.ok, false);
    assert.equal(result.stage, 'quota');
    assert.equal(result.at, 'chat');
  } finally {
    server.close();
  }
});

test('unreachable gateway -> network stage', async () => {
  const result = await checkConnection('ngp_good', { base: 'http://127.0.0.1:1/v1', timeoutMs: 3000 });
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'network');
});
