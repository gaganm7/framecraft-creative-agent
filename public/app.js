const elements = Object.fromEntries([
  'sidebar', 'scrim', 'open-history', 'close-history', 'new-chat', 'history-empty',
  'history', 'thread-title', 'mode', 'scroll-area', 'welcome', 'thread', 'starters',
  'composer', 'prompt', 'reference-field', 'reference-url', 'add-reference',
  'clear-reference', 'send', 'composer-note', 'announcement',
].map((id) => [id, document.getElementById(id)]));

const storageKey = 'framecraft.history.v1';
const startupPrompts = {
  image: 'Create a cinematic product still of an unlabeled cobalt-blue glass fragrance bottle on graphite slate, with cool side lighting and a warm amber reflection.',
  video: 'Create a four-second video with a slow camera push toward an unlabeled cobalt-blue glass fragrance bottle on graphite slate, with cool side lighting and a warm amber reflection.',
  reference: 'Replace the background with a warm amber studio gradient while keeping the subject and framing.',
};

const state = readHistory();
const drafts = new Map();
let mode;
let running;

function readHistory() {
  const empty = { activeId: null, conversations: [] };
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (!Array.isArray(saved?.conversations)) return empty;
    for (const conversation of saved.conversations) {
      if (!Array.isArray(conversation.turns)) return empty;
      for (const turn of conversation.turns) {
        if (!turn.assistant) return empty;
        if (!turn.assistant.complete) {
          turn.assistant.complete = true;
          turn.assistant.error = 'This turn was interrupted. Try again to check for its result.';
        }
      }
    }
    return saved;
  } catch {
    return empty;
  }
}

function saveHistory() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    document.querySelector('.storage-note').textContent = 'History couldn’t be saved in this browser.';
  }
}

function id() {
  return crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
}

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function button(className, text, onClick) {
  const element = node('button', className, text);
  element.type = 'button';
  element.addEventListener('click', onClick);
  return element;
}

function activeConversation() {
  return state.conversations.find((conversation) => conversation.id === state.activeId);
}

function pendingQuestion(conversation) {
  const assistant = conversation?.turns.at(-1)?.assistant;
  if (assistant?.complete && !assistant.error) return assistant.question;
}

function mediaUrl(value) {
  try {
    const url = new URL(value, location.origin);
    if (!url.username && !url.password && (url.protocol === 'https:' || url.origin === location.origin)) return url;
  } catch {
    return undefined;
  }
}

function externalLink(label, url) {
  const anchor = node('a', '', label);
  anchor.href = url.href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function renderHistory() {
  const list = elements.history;
  const history = [...state.conversations].sort((first, second) => second.updatedAt - first.updatedAt);
  elements['history-empty'].hidden = history.length > 0;
  list.replaceChildren();
  for (const conversation of history) {
    const item = node('li');
    const entry = button('', conversation.title, () => selectConversation(conversation.id));
    entry.title = conversation.title;
    if (conversation.id === state.activeId) entry.setAttribute('aria-current', 'true');
    item.append(entry);
    list.append(item);
  }
}

function renderUser(turn) {
  const message = node('article', 'message user-message');
  message.setAttribute('aria-label', 'You');
  const bubble = node('div', 'user-bubble');
  bubble.append(node('p', 'message-text', turn.request.prompt));
  const url = turn.request.referenceUrl && mediaUrl(turn.request.referenceUrl);
  if (url) {
    const link = externalLink('Open reference', url);
    link.className = 'user-reference';
    bubble.append(link);
  }
  message.append(bubble);
  return message;
}

function renderMedia(result, conversation) {
  const url = mediaUrl(result.url);
  if (!url || !['image', 'video'].includes(result.kind)) return;

  const caption = node('figcaption');
  const actions = node('div', 'result-actions');
  actions.append(externalLink('Open original', url));
  if (result.kind === 'image' && url.protocol === 'https:') {
    const reference = button('inline-action', 'Use as reference', () => {
      if (elements.prompt.disabled) return;
      setReferenceVisibility(true);
      elements['reference-url'].value = url.href;
      elements['reference-url'].setCustomValidity('');
      elements.prompt.focus();
    });
    reference.dataset.useReference = 'true';
    actions.append(reference);
  }
  const label = conversation.mode === 'demo' ? `Sample ${result.kind}` : `Generated ${result.kind}`;
  caption.append(node('span', 'result-label', label), actions);

  const preview = node(result.kind === 'image' ? 'img' : 'video');
  preview.src = url.href;
  if (result.kind === 'image') {
    preview.alt = label;
    preview.referrerPolicy = 'no-referrer';
  } else {
    preview.controls = true;
    preview.preload = 'metadata';
    preview.playsInline = true;
    preview.setAttribute('aria-label', label);
  }
  preview.addEventListener('error', () => preview.replaceWith(node('p', 'result-unavailable', 'Preview unavailable. Open the original to check the file.')));

  const figure = node('figure', 'result');
  figure.dataset.url = result.url;
  figure.append(preview, caption);
  return figure;
}

function renderQuestions(fields, disabled) {
  const form = node('form', 'question-form');
  const inputs = fields.map((field, index) => {
    const fieldset = node('fieldset');
    fieldset.disabled = disabled;
    fieldset.append(node('legend', '', field.text));
    const options = (field.options || []).map((option) => {
      const input = node('input');
      input.type = field.multiple ? 'checkbox' : 'radio';
      input.name = `option-${index}`;
      const label = node('label', 'question-option');
      label.append(input, node('span', '', option.label));
      fieldset.append(label);
      return { input, option };
    });
    const custom = node('input', 'question-custom');
    if (field.allowText) {
      custom.type = 'text';
      custom.maxLength = 1000;
      custom.placeholder = options.length ? 'Add your own answer' : 'Your answer';
      custom.setAttribute('aria-label', field.text || 'Your answer');
      fieldset.append(custom);
    }
    form.append(fieldset);
    return { field, options, custom };
  });

  const warning = node('p', 'question-warning');
  warning.setAttribute('role', 'alert');
  const submit = node('button', 'inline-action', 'Send answers');
  submit.type = 'submit';
  submit.disabled = disabled;
  form.append(warning, submit);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const answers = [];
    const summary = [];
    for (const { field, options, custom } of inputs) {
      const selected = options.filter(({ input }) => input.checked).map(({ option }) => option);
      const text = custom.value.trim();
      if (!selected.length && !text) {
        warning.textContent = 'Answer each question to continue.';
        (options[0]?.input || custom).focus();
        return;
      }
      answers.push({ questionId: field.id, selectedOptionIds: selected.map((option) => option.id), ...(text && { text }) });
      summary.push([...selected.map((option) => option.label), text].filter(Boolean).join(', '));
    }
    sendPrompt(summary.join('\n'), { answers });
  });
  return form;
}

function renderQuestion(question, assistantText, interactive) {
  const box = node('div', 'question');
  const body = question.text?.trim();
  if (body && !assistantText.includes(body)) box.append(node('p', 'question-text', body));

  if (question.questions?.length) {
    box.append(renderQuestions(question.questions, !interactive));
  } else if (interactive && question.options?.length) {
    const actions = node('div', 'question-actions');
    for (const label of question.options) {
      actions.append(button('inline-action', label, () => sendPrompt(label)));
    }
    box.append(actions);
  } else if (interactive) {
    box.append(node('p', 'hint', 'Reply below to continue.'));
  }
  return box.hasChildNodes() ? box : null;
}

function renderAssistant(conversation, turn) {
  const message = node('article', 'message assistant-message');
  message.dataset.turnId = turn.request.requestId;
  message.setAttribute('aria-label', 'Framecraft');
  const mark = node('span', 'mark');
  mark.setAttribute('aria-hidden', 'true');
  mark.append(node('i'));
  const content = node('div', 'assistant-content');
  content.append(node('p', 'message-text'), node('p', 'progress'), node('div', 'results'), node('div', 'feedback'));
  message.append(mark, content);
  updateAssistant(message, conversation, turn);
  return message;
}

function updateAssistant(message, conversation, turn) {
  const { assistant } = turn;
  const body = message.querySelector('.message-text');
  body.textContent = assistant.text;
  body.hidden = !assistant.text;

  const progress = message.querySelector('.progress');
  progress.textContent = assistant.status;
  progress.hidden = assistant.complete;

  const results = message.querySelector('.results');
  const urls = new Set([...results.children].map((figure) => figure.dataset.url));
  for (const result of assistant.media) {
    if (urls.has(result.url)) continue;
    const card = renderMedia(result, conversation);
    if (card) results.append(card);
  }

  const feedback = message.querySelector('.feedback');
  feedback.replaceChildren();
  if (!assistant.complete) return;

  const lastTurn = conversation.turns.at(-1) === turn;
  if (assistant.error) {
    const error = node('div', 'error');
    error.append(node('p', '', assistant.error));
    if (lastTurn) {
      const retry = button('inline-action', 'Try again', () => startTurn(conversation, turn));
      retry.disabled = Boolean(running) || (mode && conversation.mode !== mode);
      retry.dataset.retry = 'true';
      error.append(retry);
    }
    feedback.append(error);
  } else if (assistant.question) {
    const question = renderQuestion(assistant.question, assistant.text, lastTurn);
    if (question) feedback.append(question);
  } else if (lastTurn && !assistant.media.length && assistant.text.trim().endsWith('?')) {
    const hint = node('div', 'question');
    hint.append(node('p', 'hint', 'Reply below to continue.'));
    feedback.append(hint);
  }
}

function renderConversation() {
  const conversation = activeConversation();
  elements['thread-title'].textContent = conversation?.title || 'New conversation';
  elements.welcome.hidden = Boolean(conversation);
  elements.thread.hidden = !conversation;
  elements.thread.replaceChildren();
  if (conversation) {
    for (const turn of conversation.turns) {
      elements.thread.append(renderUser(turn), renderAssistant(conversation, turn));
    }
  }
  renderHistory();
  syncComposer();
  scrollToEnd();
}

function selectConversation(conversationId, focusPrompt = false) {
  drafts.set(state.activeId, {
    prompt: elements.prompt.value,
    referenceUrl: elements['reference-url'].value,
    showReference: !elements['reference-field'].hidden,
  });
  state.activeId = conversationId;
  const draft = drafts.get(conversationId);
  elements.prompt.value = draft?.prompt || '';
  elements['reference-url'].value = draft?.referenceUrl || '';
  elements['reference-url'].setCustomValidity('');
  setReferenceVisibility(Boolean(draft?.showReference));
  resizePrompt();
  setSidebar(false);
  renderConversation();
  saveHistory();
  if (focusPrompt) elements.prompt.focus();
}

function scrollToEnd() {
  const area = elements['scroll-area'];
  area.scrollTop = area.scrollHeight;
}

function refreshTurn(conversation, turn) {
  if (conversation.id !== state.activeId) return;
  const area = elements['scroll-area'];
  const atEnd = area.scrollHeight - area.scrollTop - area.clientHeight < 70;
  const message = [...elements.thread.querySelectorAll('.assistant-message')].find((item) => item.dataset.turnId === turn.request.requestId);
  if (message) updateAssistant(message, conversation, turn);
  if (atEnd) scrollToEnd();
}

function setSidebar(open) {
  elements.sidebar.toggleAttribute('data-open', open);
  elements.scrim.hidden = !open;
  elements['open-history'].setAttribute('aria-expanded', String(open));
  if (open) elements['close-history'].focus();
}

function resizePrompt() {
  elements.prompt.style.height = 'auto';
  elements.prompt.style.height = `${elements.prompt.scrollHeight}px`;
}

function setReferenceVisibility(visible) {
  elements['reference-field'].hidden = !visible;
  elements['add-reference'].setAttribute('aria-expanded', String(visible));
}

function clearReference() {
  elements['reference-url'].value = '';
  elements['reference-url'].setCustomValidity('');
  setReferenceVisibility(false);
}

function syncComposer() {
  const conversation = activeConversation();
  const question = pendingQuestion(conversation);
  const mismatch = Boolean(mode && conversation && conversation.mode !== mode);
  const hasForm = Boolean(question?.questions?.length);
  const sameThreadBusy = running === conversation && Boolean(running);
  elements.prompt.disabled = mismatch || hasForm;
  elements['add-reference'].disabled = mismatch || hasForm;
  elements.send.disabled = Boolean(running || mismatch || hasForm);
  elements.send.textContent = sameThreadBusy ? 'Sending…' : 'Send';
  elements.prompt.placeholder = mismatch ? 'Start a new conversation to switch modes.'
    : hasForm ? 'Answer the questions in the conversation.'
      : question ? 'Type your answer…' : 'Describe what you want to make…';
  elements['composer-note'].textContent = running && !sameThreadBusy ? 'Another conversation is running.'
    : 'Enter to send · Shift + Enter for a new line';
  for (const element of elements.thread.querySelectorAll('[data-use-reference]')) {
    element.disabled = mismatch || hasForm;
  }
  for (const retry of elements.thread.querySelectorAll('[data-retry]')) retry.disabled = Boolean(running) || mismatch;
}

async function loadMode() {
  const indicator = elements.mode;
  try {
    const response = await fetch('/api/config', { cache: 'no-store' });
    if (!response.ok) throw new Error('Configuration request failed.');
    const config = await response.json();
    if (!['agent', 'demo'].includes(config.mode)) throw new Error('Unknown service mode.');
    mode = config.mode;
    indicator.dataset.mode = mode;
    indicator.textContent = mode === 'demo' ? 'Demo · Sample media' : 'fal Agent';
    syncComposer();
    return true;
  } catch {
    indicator.dataset.mode = 'offline';
    indicator.textContent = 'Server unavailable';
    return false;
  }
}

function newAssistant() {
  return { text: '', status: 'Connecting…', media: [], complete: false };
}

function handleEvent(event, conversation, turn) {
  const { assistant } = turn;
  switch (event.type) {
    case 'session':
      conversation.providerId = event.conversationId;
      saveHistory();
      break;
    case 'status':
      assistant.status = event.text;
      if (state.activeId === conversation.id) elements.announcement.textContent = event.text;
      break;
    case 'text':
      assistant.text = event.replace ? event.text : assistant.text + event.text;
      break;
    case 'media':
      if (!assistant.media.some((media) => media.url === event.url)) {
        assistant.media.push({ kind: event.kind, url: event.url });
      }
      saveHistory();
      break;
    case 'question':
      assistant.question = event;
      saveHistory();
      break;
    case 'error':
      assistant.error = event.text;
      break;
    case 'done':
      assistant.complete = true;
      if (!assistant.error && !assistant.text && !assistant.media.length && !assistant.question) {
        assistant.error = 'The agent finished without returning a message or media. Try sending your request again.';
      }
      break;
  }
  refreshTurn(conversation, turn);
}

async function consumeStream(response, handle) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value, { stream: !done });
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (line.trim()) handle(JSON.parse(line));
      }
      if (done) {
        if (buffer.trim()) handle(JSON.parse(buffer));
        return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function startTurn(conversation, turn) {
  if (running || mode && conversation.mode !== mode) return;
  running = conversation;
  turn.assistant = newAssistant();
  conversation.updatedAt = Date.now();
  saveHistory();
  renderConversation();

  try {
    const response = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify(turn.request),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      turn.assistant.error = body.error || `The server returned status ${response.status}. Try again.`;
    } else {
      await consumeStream(response, (event) => handleEvent(event, conversation, turn));
      if (!turn.assistant.complete && !turn.assistant.error) {
        turn.assistant.error = 'The connection ended before the turn finished. Try again to check for its result.';
      }
    }
  } catch {
    turn.assistant.error = 'The connection to the agent was interrupted. Try again to check for its result.';
  } finally {
    turn.assistant.complete = true;
    running = undefined;
    saveHistory();
    refreshTurn(conversation, turn);
    syncComposer();
    if (state.activeId === conversation.id) {
      elements.announcement.textContent = turn.assistant.error || (turn.assistant.question ? 'The agent has a question.' : 'Agent response ready.');
    }
  }
}

async function sendPrompt(prompt, extras = {}) {
  if (running || !prompt.trim()) return;
  if (!mode && !await loadMode()) {
    elements.announcement.textContent = 'Framecraft is unavailable. Try again when the server is running.';
    return;
  }
  if (running) return;
  let conversation = activeConversation();
  if (conversation && conversation.mode !== mode) return;
  if (!conversation) {
    conversation = {
      id: id(), mode, title: prompt.trim().replace(/\s+/g, ' ').slice(0, 70), updatedAt: Date.now(), turns: [],
    };
    state.conversations.push(conversation);
    drafts.delete(null);
    state.activeId = conversation.id;
  }
  const question = pendingQuestion(conversation);
  const request = { requestId: id(), prompt: prompt.trim().slice(0, 4000), ...extras };
  if (conversation.providerId) request.conversationId = conversation.providerId;
  if (question?.questionId) request.questionId = question.questionId;
  if (question?.responseId) request.responseId = question.responseId;
  const turn = { request, assistant: newAssistant() };
  conversation.turns.push(turn);
  elements.prompt.value = '';
  clearReference();
  resizePrompt();
  await startTurn(conversation, turn);
}

elements.composer.addEventListener('submit', (event) => {
  event.preventDefault();
  const reference = elements['reference-url'];
  const value = reference.value.trim();
  if (value) {
    const url = mediaUrl(value);
    if (!url || url.protocol !== 'https:') {
      reference.setCustomValidity('Enter an HTTPS address for a public image or video.');
      reference.reportValidity();
      return;
    }
  }
  sendPrompt(elements.prompt.value, value ? { referenceUrl: value } : {});
});

elements.prompt.addEventListener('input', resizePrompt);
elements.prompt.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!elements.send.disabled) elements.composer.requestSubmit();
  }
});

elements.starters.addEventListener('click', (event) => {
  const example = event.target.closest('[data-example]')?.dataset.example;
  if (!example) return;
  elements.prompt.value = startupPrompts[example];
  resizePrompt();
  if (example === 'reference') {
    setReferenceVisibility(true);
    elements['reference-url'].focus();
  } else {
    clearReference();
    elements.prompt.focus();
  }
});

elements['add-reference'].addEventListener('click', () => {
  setReferenceVisibility(true);
  elements['reference-url'].focus();
});
elements['clear-reference'].addEventListener('click', () => {
  clearReference();
  elements['add-reference'].focus();
});
elements['reference-url'].addEventListener('input', (event) => event.target.setCustomValidity(''));
elements['new-chat'].addEventListener('click', () => {
  selectConversation(null, true);
  drafts.delete(null);
  elements.prompt.value = '';
  clearReference();
  resizePrompt();
});
elements['open-history'].addEventListener('click', () => setSidebar(true));
for (const dismiss of [elements['close-history'], elements.scrim]) {
  dismiss.addEventListener('click', () => {
    setSidebar(false);
    elements['open-history'].focus();
  });
}
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && elements.sidebar.hasAttribute('data-open')) {
    setSidebar(false);
    elements['open-history'].focus();
  }
});

renderConversation();
loadMode();
