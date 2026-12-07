import { createFalClient } from '@fal-ai/client';

const TIMEOUT_MS = 5 * 60 * 1000;
const STOPPED_WITHOUT_COMPLETION = new Set(['failed', 'incomplete', 'cancelled']);

function visibleError(message) {
  return Object.assign(new Error(message), { publicMessage: message });
}

function requestText(output) {
  return output.filter((item) => item.type === 'message').map((message) => {
    const text = message.content.filter((part) => part.type === 'output_text').map((part) => part.text).join('');
    const blocks = message.content.filter((part) => part.type === 'fal.block').map((part) => part.fallback_text);
    return [text, ...blocks].filter(Boolean).join('\n\n');
  }).filter(Boolean).join('\n\n');
}

function mediaFiles(response) {
  return response.artifacts.flatMap((artifact) => {
    const kind = artifact.media_type;
    if (kind !== 'image' && kind !== 'video') return [];
    const files = (artifact.files ?? []).filter((file) => file.mime_type.startsWith(`${kind}/`)
      && file.url.startsWith('https://'));
    const file = files.find((candidate) => ['primary', 'output', 'original'].includes(candidate.role)) ?? files[0];
    return file ? [{ id: artifact.id, kind, url: file.url }] : [];
  });
}

function questionEvent(input, responseId) {
  const event = { type: 'question', questionId: input.id, responseId, text: input.prompt };
  if (input.kind === 'approval') {
    return { ...event, options: input.accepted_answers.map((answer) => answer === 'approve' ? 'Approve' : 'Reject') };
  }
  return {
    ...event,
    questions: input.questions.map(({ id, text, multiple, allow_text, options }) => ({
      id, text, multiple, allowText: allow_text, options,
    })),
  };
}

function clarificationAnswer(question, answer) {
  const selected = answer?.selectedOptionIds ?? [];
  const text = answer?.text?.trim();
  if (!answer || (!selected.length && !text) || (text && !question.allow_text)
      || (selected.length > 1 && !question.multiple)
      || new Set(selected).size !== selected.length
      || selected.some((id) => !question.options.some((option) => option.id === id))) {
    throw visibleError('Answer each question using its available choices or text field.');
  }
  return { question_id: question.id, selected_option_ids: selected, ...(text && { text }) };
}

function answerFor(input, prompt, answers) {
  if (input.kind === 'approval') {
    const decision = prompt.toLowerCase();
    if (!input.accepted_answers.includes(decision)) {
      throw visibleError('Choose one of the approval actions above to continue.');
    }
    return { kind: 'approval', decision };
  }

  if (!answers?.length && input.questions.length === 1) {
    const question = input.questions[0];
    const choice = question.options.find((option) => option.label.toLowerCase() === prompt.toLowerCase());
    answers = [{ questionId: question.id, selectedOptionIds: choice ? [choice.id] : [], text: choice ? '' : prompt }];
  }
  if (answers?.length !== input.questions.length) {
    throw visibleError('Answer each question to continue.');
  }
  return {
    kind: 'answers',
    answers: input.questions.map((question) => clarificationAnswer(
      question,
      answers.find((answer) => answer.questionId === question.id),
    )),
  };
}

function progressText(response) {
  const operation = response.output.findLast((item) => item.type === 'fal.operation'
    && (item.status === 'queued' || item.status === 'in_progress'));
  if (operation?.progress?.message) return operation.progress.message;
  if (operation) return operation.status === 'queued' ? 'Media generation queued…' : 'Generating media…';
  if (response.status === 'queued') return 'Waiting for fal Agent…';
  return response.fal.phase === 'running' ? 'Working on your brief…' : '';
}

function startInput(prompt, referenceUrl) {
  if (!referenceUrl) return prompt;
  const content = [{ type: 'input_text', text: prompt }];
  const extension = new URL(referenceUrl).pathname.split('.').at(-1).toLowerCase();
  const videoMime = { mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' }[extension];
  content.push(videoMime
    ? { type: 'input_file', file_url: referenceUrl, mime_type: videoMime }
    : { type: 'input_image', image_url: referenceUrl });
  return [{ role: 'user', content }];
}

function providerError(error) {
  if (error.publicMessage) return error;
  switch (error.status) {
    case 401:
    case 403:
      return visibleError('fal Agent could not authenticate. Check the server’s FAL_KEY and its AGENT permission.');
    case 402:
      return visibleError('fal reported a billing issue. Check the account’s available credits.');
    case 404:
      return visibleError('This fal run is no longer available. Start a new conversation to try again.');
    case 409:
      return visibleError('This fal conversation or question changed. Wait for the current run, then try again.');
    case 429:
      return visibleError('fal is busy. Wait a moment before retrying this request.');
    default:
      return visibleError('The connection to fal Agent ended. Retry to reconnect to the same request.');
  }
}

export async function runFalAgent({
  key, prompt, conversationId, referenceUrl, questionId, responseId, answers, requestId, emit, signal,
}, { fetch } = {}) {
  const { agent } = createFalClient({ credentials: key, ...(fetch && { fetch }) });
  const observe = { signal, timeoutMs: TIMEOUT_MS };
  const mutate = { ...observe, ...(requestId && { idempotencyKey: requestId }) };
  let final;
  try {
    let previousOutput = [];
    if (questionId && responseId) {
      const baseline = await agent.responses.retrieve(responseId, observe);
      if (conversationId && conversationId !== baseline.fal.conversation_id) {
        throw visibleError('This question does not belong to the current conversation.');
      }
      const index = baseline.output.findIndex((item) => item.type === 'fal.input_request' && item.id === questionId);
      if (index < 0) throw visibleError('This question is no longer available.');
      previousOutput = baseline.output.slice(0, index);
      final = await agent.responses.answer(responseId, {
        input_request_id: questionId,
        answer: answerFor(baseline.output[index], prompt, answers),
      }, mutate);
    } else {
      final = await agent.responses.create({
        ...(conversationId && { conversation: conversationId }),
        input: startInput(prompt, referenceUrl),
        fal: { on_ambiguity: 'ask' },
      }, mutate);
    }

    emit({ type: 'session', conversationId: final.fal.conversation_id });
    const baselineText = requestText(previousOutput);
    const seen = new Set(previousOutput.map((item) => item.id));
    let displayed = '';
    let previousProgress = '';
    let mediaCount = 0;

    function show(snapshot) {
      const progress = progressText(snapshot);
      if (progress && progress !== previousProgress) emit({ type: 'status', text: progress });
      previousProgress = progress;

      const text = requestText(snapshot.output);
      const current = text.startsWith(baselineText) ? text.slice(baselineText.length).trimStart() : text;
      if (current !== displayed) {
        emit(current.startsWith(displayed)
          ? { type: 'text', text: current.slice(displayed.length) }
          : { type: 'text', text: current, replace: true });
        displayed = current;
      }
      for (const { id, kind, url } of mediaFiles(snapshot)) {
        if (seen.has(id)) continue;
        seen.add(id);
        mediaCount += 1;
        emit({ type: 'media', kind, url });
      }
    }

    show(final);
    if (!STOPPED_WITHOUT_COMPLETION.has(final.status) && final.status !== 'completed'
        && final.fal.phase !== 'waiting_for_input' && !final.fal.pending_submission) {
      for await (const snapshot of agent.responses.stream(final.id, observe)) {
        final = snapshot;
        show(snapshot);
      }
    }

    if (final.fal.pending_submission) {
      throw visibleError('fal saved your answer but could not continue. Retry to resume the same answer.');
    }
    const pending = final.pending_inputs[0];
    if (pending) emit(questionEvent(pending, final.id));
    if (STOPPED_WITHOUT_COMPLETION.has(final.status)) {
      throw visibleError('fal Agent stopped before finishing. Any media already shown is still available.');
    }
    if (!pending && !displayed && mediaCount === 0) {
      emit({ type: 'text', text: 'The agent returned no image or video. Try a brief that names one subject and one output format.' });
    }
  } catch (error) {
    if (signal?.aborted) throw error;
    throw providerError(error);
  }
}
