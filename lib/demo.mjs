import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

const videoWords = /\b(video|clip|animate|animated|animation|motion|loop)\b/i;
const videoUrl = /\.(mp4|webm|mov)($|[?#])/i;
const genericPrompt = /^(?:(?:can you|could you|please)\s+)?(?:(?:make|create|design|generate|show me)\s+)?(?:(?:me|a|an|some)\s+)?(?:something(?:\s+(?:cool|nice|good))?|(?:cool|nice|good)\s+)?(?:image|photo|picture|video|clip|animation)?[?.!\s]*$/i;

export async function runDemo({ prompt, conversationId, referenceUrl, emit, signal }) {
  const sessionId = conversationId?.startsWith('demo-') ? conversationId : `demo-${randomUUID()}`;
  emit({ type: 'session', conversationId: sessionId });

  if (!referenceUrl && genericPrompt.test(prompt)) {
    emit({ type: 'question', text: 'What should the image or short video show? A subject and a setting are enough to start.' });
    return;
  }

  const isVideo = videoWords.test(prompt) || videoUrl.test(referenceUrl ?? '');
  const kind = isVideo ? 'video' : 'image';
  emit({ type: 'status', text: `Loading a sample ${kind}…` });
  await wait(450, undefined, { signal });
  emit({ type: 'text', text: `Here’s a sample ${kind} from Framecraft’s demo library.` });
  if (referenceUrl) {
    emit({ type: 'text', text: ' Custom references are available in live agent mode.' });
  }
  emit({ type: 'media', kind, url: isVideo ? '/examples/clip.mp4' : '/examples/still.jpg' });
}
