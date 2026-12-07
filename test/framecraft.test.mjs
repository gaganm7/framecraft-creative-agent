import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { runFalAgent } from '../lib/fal-agent.mjs';
import { createFramecraftServer } from '../server.mjs';

test('demo streams a clarification and an image, then serves a seekable video', async (t) => {
  const server = createFramecraftServer({ env: { FAL_KEY: 'unused', DEMO_MODE: '1' } });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  async function chat(payload) {
    const result = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    assert.equal(result.status, 200);
    assert.match(result.headers.get('Content-Type'), /ndjson/);
    return (await result.text()).trim().split('\n').map((line) => JSON.parse(line));
  }

  assert.deepEqual(await (await fetch(`${base}/api/config`)).json(), { mode: 'demo' });
  const clarification = await chat({ prompt: 'Make something' });
  assert.deepEqual(clarification.map((event) => event.type), ['session', 'question', 'done']);
  const { conversationId } = clarification[0];
  const image = await chat({ conversationId, prompt: 'A blue glass bottle on slate' });
  assert.equal(image[0].conversationId, conversationId);
  assert.deepEqual(image.at(-2), { type: 'media', kind: 'image', url: '/examples/still.jpg' });
  assert.equal(image.at(-1).type, 'done');
  const still = await fetch(`${base}${image.at(-2).url}`, { method: 'HEAD' });
  assert.equal(still.headers.get('Content-Type'), 'image/jpeg');

  const video = await chat({ conversationId, prompt: 'Create a short video of the bottle' });
  assert.equal(video.at(-2).kind, 'video');
  const clip = await fetch(`${base}${video.at(-2).url}`, { headers: { Range: 'bytes=0-15' } });
  assert.equal(clip.status, 206);
  assert.equal(Buffer.from(await clip.arrayBuffer()).subarray(4, 8).toString(), 'ftyp');

  const invalid = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: 'Use this image', referenceUrl: 'https://127.0.0.1/private' }),
  });
  assert.equal(invalid.status, 400);
});

const responseId = 'resp_test';
const conversationId = 'conv_test';

function snapshot(status, phase, sequence, output = [], pending = []) {
  return {
    id: responseId, status, output, error: null, usage: null,
    fal: {
      conversation_id: conversationId, phase, sequence_number: sequence,
      pending_input_ids: pending, final_artifact_ids: [],
    },
  };
}

function message(id, text) {
  return { id, type: 'message', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text }] };
}

const imageArtifact = {
  id: 'img_1', type: 'fal.artifact', kind: 'media', media_type: 'image', revision: 1,
  files: [{ role: 'primary', mime_type: 'image/jpeg', url: 'https://assets.example.com/bottle.jpg' }],
};

test('the pinned fal SDK submits a real-format request and maps snapshots into chat events', async () => {
  const queued = snapshot('queued', 'queued', 0);
  const generating = snapshot('in_progress', 'running', 1, [message('m1', 'Making your still.')]);
  const complete = snapshot('completed', 'finished', 2, [message('m1', 'Making your still. Done.'), imageArtifact]);
  const requests = [];
  const events = [];

  await runFalAgent({ key: 'fake:local', prompt: 'Create a studio still', conversationId,
    referenceUrl: 'https://assets.example.com/ref.jpg', requestId: 'turn-one', emit: (event) => events.push(event) }, {
    fetch: async (url, options) => {
      requests.push({ url: String(url), ...options });
      if (options.method === 'POST' || !String(url).includes('stream=true')) return Response.json(queued);
      const frames = [generating, complete].map((response) =>
        `data: ${JSON.stringify({ type: 'response.snapshot', response_id: responseId, sequence_number: response.fal.sequence_number, response })}\n\n`);
      return new Response(frames.join(''), { headers: { 'Content-Type': 'text/event-stream' } });
    },
  });

  assert.match(requests[0].url, /^https:\/\/fal\.ai\/api\/agent-v2\/sdk\/responses$/);
  assert.equal(new Headers(requests[0].headers).get('Idempotency-Key'), 'turn-one');
  const submitted = JSON.parse(requests[0].body);
  assert.equal(submitted.conversation, conversationId);
  assert.equal(submitted.fal.on_ambiguity, 'ask');
  assert.deepEqual(submitted.input[0].content[1], { type: 'input_image', image_url: 'https://assets.example.com/ref.jpg' });
  assert.deepEqual(events[0], { type: 'session', conversationId });
  assert.deepEqual(events.filter((item) => item.type === 'text').map((item) => item.text), ['Making your still.', ' Done.']);
  assert.deepEqual(events.at(-1), { type: 'media', kind: 'image', url: 'https://assets.example.com/bottle.jpg' });
});

test('clarification answers stay on the original response and do not repeat its earlier text', async () => {
  const input = {
    id: 'input_1', type: 'fal.input_request', status: 'pending', kind: 'clarification',
    prompt: 'Two details first.',
    questions: [
      { id: 'q1', text: 'Which format?', multiple: false, allow_text: false, options: [{ id: 'image', label: 'Image' }] },
      { id: 'q2', text: 'What color?', multiple: false, allow_text: true, options: [] },
    ],
  };
  const intro = message('m1', 'A quick question.');
  const waiting = snapshot('in_progress', 'waiting_for_input', 2, [intro, input], [input.id]);
  const complete = snapshot('completed', 'finished', 3, [intro, { ...input, status: 'answered' },
    message('m2', 'Here is the blue still.'), imageArtifact]);
  const events = [];
  const common = { key: 'fake:local', conversationId, emit: (event) => events.push(event) };

  await runFalAgent({ ...common, prompt: 'Make something' }, { fetch: async () => Response.json(waiting) });
  assert.equal(events.at(-1).questionId, input.id);
  assert.equal(events.at(-1).questions[1].allowText, true);
  events.length = 0;

  await runFalAgent({ ...common, prompt: '', questionId: input.id, responseId, requestId: 'answer-one', answers: [
    { questionId: 'q1', selectedOptionIds: ['image'] },
    { questionId: 'q2', selectedOptionIds: [], text: 'blue' },
  ] }, {
    fetch: async (url, options) => {
      if (options.method === 'GET') return Response.json(waiting);
      assert.ok(String(url).endsWith(`/responses/${responseId}/input`));
      assert.equal(new Headers(options.headers).get('Idempotency-Key'), 'answer-one');
      assert.deepEqual(JSON.parse(options.body), {
        input_request_id: input.id,
        answer: { kind: 'answers', answers: [
          { question_id: 'q1', selected_option_ids: ['image'] },
          { question_id: 'q2', selected_option_ids: [], text: 'blue' },
        ] },
      });
      return Response.json(complete);
    },
  });
  assert.equal(events.find((event) => event.type === 'text').text, 'Here is the blue still.');
  assert.equal(events.filter((event) => event.type === 'media').length, 1);
});
