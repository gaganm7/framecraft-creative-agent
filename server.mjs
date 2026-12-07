import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { runDemo } from './lib/demo.mjs';

const MAX_BODY_BYTES = 32_768;
const MAX_PROMPT_LENGTH = 4_000;
const MAX_REFERENCE_LENGTH = 2_048;
const MAX_QUESTIONS = 12;
const MAX_OPTIONS_PER_QUESTION = 15;
const MAX_ANSWER_LENGTH = 1_000;
const RUN_TIMEOUT_MS = 5 * 60_000;

const publicFiles = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/favicon.ico', ['favicon.ico', 'image/x-icon']],
  ['/examples/still.jpg', ['examples/still.jpg', 'image/jpeg']],
  ['/examples/clip.mp4', ['examples/clip.mp4', 'video/mp4']],
]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(body));
}

function checkOrigin(request) {
  const host = request.headers.host;
  const origin = request.headers.origin;
  const loopback = /^(localhost|127\.0\.0\.1)(:\d+)?$/i;
  if (!host || !loopback.test(host) || (origin && origin !== `http://${host}`)) {
    throw new RequestError(403, 'Open Framecraft directly to send a prompt.');
  }
}

async function readChatInput(request) {
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'Send the prompt as JSON.');
  }

  if (Number(request.headers['content-length']) > MAX_BODY_BYTES) {
    throw new RequestError(413, 'The request is too large. Shorten your prompt or reference URL.');
  }

  const chunks = [];
  let length = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) {
      throw new RequestError(413, 'The request is too large. Shorten your prompt or reference URL.');
    }
    chunks.push(chunk);
  }

  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError(400, 'The prompt request could not be read.');
  }

  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new RequestError(400, 'Send a JSON object with a prompt.');
  }

  const conversationId = readOptionalId(input.conversationId, 'conversation');
  const responseId = readOptionalId(input.responseId, 'response');
  const questionId = readOptionalId(input.questionId, 'question');
  if (Boolean(responseId) !== Boolean(questionId)) {
    throw new RequestError(400, 'Send both the response and the question when answering the agent.');
  }
  const answers = readAnswers(input.answers, questionId);
  const prompt = typeof input.prompt === 'string' ? input.prompt.trim() : '';
  if ((input.prompt !== undefined && typeof input.prompt !== 'string')
    || (!prompt && !answers) || prompt.length > MAX_PROMPT_LENGTH) {
    throw new RequestError(400, `Enter a prompt between 1 and ${MAX_PROMPT_LENGTH} characters.`);
  }

  return {
    prompt,
    conversationId,
    responseId,
    questionId,
    answers,
    requestId: readOptionalId(input.requestId, 'request'),
    referenceUrl: readReferenceUrl(input.referenceUrl),
  };
}

function isValidId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,160}$/.test(value);
}

function readOptionalId(value, name) {
  if (value === undefined) return undefined;
  if (!isValidId(value)) throw new RequestError(400, `The ${name} ID is invalid.`);
  return value;
}

function readAnswers(value, questionId) {
  if (value === undefined) return undefined;
  if (!questionId || !Array.isArray(value) || value.length === 0 || value.length > MAX_QUESTIONS) {
    throw new RequestError(400, 'Send answers for the current question.');
  }

  const seen = new Set();
  return value.map((answer) => {
    if (!answer || !isValidId(answer.questionId) || seen.has(answer.questionId)
      || !Array.isArray(answer.selectedOptionIds)
      || answer.selectedOptionIds.length > MAX_OPTIONS_PER_QUESTION
      || !answer.selectedOptionIds.every(isValidId)
      || (answer.text !== undefined && (typeof answer.text !== 'string' || answer.text.length > MAX_ANSWER_LENGTH))) {
      throw new RequestError(400, 'One or more of the question answers are invalid.');
    }

    seen.add(answer.questionId);
    return {
      questionId: answer.questionId,
      selectedOptionIds: [...new Set(answer.selectedOptionIds)],
      text: answer.text?.trim(),
    };
  });
}

function readReferenceUrl(value) {
  if (value === undefined) return undefined;

  const error = new RequestError(400, 'Enter a public HTTPS link to an image or video.');
  if (typeof value !== 'string' || value.length > MAX_REFERENCE_LENGTH) throw error;

  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw error;
  }

  const hostname = url.hostname.replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || isIP(hostname)
    || !hostname.includes('.') || /\.(localhost|local|internal|test|invalid)$/.test(hostname)) {
    throw error;
  }

  return url.href;
}

async function streamChat(request, response, runner, key) {
  checkOrigin(request);
  const input = await readChatInput(request);
  const client = new AbortController();
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error('Run timed out')), RUN_TIMEOUT_MS);
  timer.unref();

  const signal = AbortSignal.any([client.signal, deadline.signal]);
  const disconnect = () => client.abort();
  response.once('close', disconnect);

  response.writeHead(200, {
    'Content-Type': 'application/x-ndjson; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
  });
  response.flushHeaders();

  function emit(event) {
    if (!client.signal.aborted && !response.writableEnded) {
      response.write(`${JSON.stringify(event)}\n`);
    }
  }

  try {
    const interrupted = once(signal, 'abort').then(() => signal.throwIfAborted());
    await Promise.race([runner({ ...input, key, emit, signal }), interrupted]);
  } catch (error) {
    if (client.signal.aborted) return;

    let message = 'The agent could not finish this run. Please try again.';
    if (deadline.signal.aborted) {
      message = 'This run timed out. You can retry when you are ready.';
    } else if (typeof error?.publicMessage === 'string') {
      message = error.publicMessage;
    }
    emit({ type: 'error', text: message });
  } finally {
    clearTimeout(timer);
    response.removeListener('close', disconnect);
    if (!client.signal.aborted && !response.writableEnded) {
      emit({ type: 'done' });
      response.end();
    }
  }
}

function byteRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!match || (!match[1] && !match[2])) return null;

  const start = match[1] ? Number(match[1]) : Math.max(size - Number(match[2]), 0);
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  if (!Number.isSafeInteger(start) || start > end) return null;
  return { start, end };
}

async function sendFile(request, response, [name, type]) {
  const path = new URL(`./public/${name}`, import.meta.url);
  let properties;
  try {
    properties = await stat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return sendJson(response, 404, { error: 'File not found.' });
    throw error;
  }

  const range = request.headers.range && type === 'video/mp4';
  const bytes = range && byteRange(request.headers.range, properties.size);
  if (range && !bytes) {
    response.writeHead(416, { 'Content-Range': `bytes */${properties.size}` });
    response.end();
    return;
  }

  const headers = { 'Content-Type': type, 'Content-Length': properties.size };
  if (type === 'video/mp4') headers['Accept-Ranges'] = 'bytes';
  if (bytes) {
    headers['Content-Range'] = `bytes ${bytes.start}-${bytes.end}/${properties.size}`;
    headers['Content-Length'] = bytes.end - bytes.start + 1;
  }
  response.writeHead(bytes ? 206 : 200, headers);

  if (request.method === 'HEAD') {
    response.end();
    return;
  }
  await pipeline(createReadStream(path, bytes || undefined), response);
}

async function defaultAgentRunner(args) {
  const { runFalAgent } = await import('./lib/fal-agent.mjs');
  return runFalAgent(args);
}

export function createFramecraftServer({ env = process.env, agentRunner = defaultAgentRunner } = {}) {
  const key = env.FAL_KEY?.trim();
  const mode = key && env.DEMO_MODE !== '1' ? 'agent' : 'demo';
  const runner = mode === 'agent' ? agentRunner : runDemo;

  return createServer({ requestTimeout: 30_000, headersTimeout: 15_000 }, async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');

    try {
      const { pathname } = new URL(request.url, 'http://localhost');
      if (pathname === '/api/config' && request.method === 'GET') {
        return sendJson(response, 200, { mode });
      }
      if (pathname === '/api/chat' && request.method === 'POST') {
        return await streamChat(request, response, runner, key);
      }
      const file = publicFiles.get(pathname);
      if (file && (request.method === 'GET' || request.method === 'HEAD')) {
        return await sendFile(request, response, file);
      }
      sendJson(response, 404, { error: 'Page not found.' });
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      if (!request.complete) response.setHeader('Connection', 'close');
      if (error instanceof RequestError) return sendJson(response, error.status, { error: error.message });
      sendJson(response, 500, { error: 'Framecraft could not complete the request.' });
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.loadEnvFile();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const port = Number(process.env.PORT || 3000);
  const server = createFramecraftServer();
  server.listen(port, '127.0.0.1', () => {
    console.log(`Framecraft is available at http://127.0.0.1:${server.address().port}`);
  });
}
