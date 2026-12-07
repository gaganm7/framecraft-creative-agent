# Framecraft

## Version 1

- Start with a brief or an example and see fal Agent’s reply and generation progress in one chat.
- Answer clarifying questions or respond to approvals in the thread. Play videos and open images as they arrive.
- Refine a result in the same conversation or add a public HTTPS reference. This build supports image URLs and direct `.mp4`, `.webm`, and `.mov` links.
- Return to recent chats on the same browser. Review the complete interface with bundled samples in demo mode.

## Version 2, in priority order

1. **Resume across devices and after disconnects.** Persist runs and outputs so someone can close the tab while a render finishes and come back later.
2. **Upload originals from the composer.** Let creators work from private and local reference files directly.
3. **Preview spend before generation.** Show estimated costs and let users approve each paid generation or batch.
4. **Save reusable briefs.** Help teams repeat the same creative direction across product launches.

## Run locally

Requires Node.js 22.22+ and npm. Run these commands from this repository.

```sh
npm ci
npm start
```

Open <http://127.0.0.1:3000>. With the default configuration, **Demo mode** displays bundled media and demonstrates the conversation flow. It works offline after install. The sample clip is a four-second camera push into the sample still.

### Live fal Agent

Copy `.env.example` to `.env`. Set `FAL_KEY` to a fal key with the `AGENT` preset and keep it on the server. Ensure `DEMO_MODE=0`, then restart. Use an account with credits for model runs. The [fal Agent SDK quickstart](https://fal.ai/docs/documentation/agent/sdk/quickstart) covers key setup and the alpha release.

| Variable | Default | Purpose |
| --- | --- | --- |
| `FAL_KEY` | Empty | Optional for demo. Required for live generation. |
| `DEMO_MODE` | `0` | Set to `1` to force demo mode even with a key. |
| `PORT` | `3000` | Local server port. |

Start with “Create one landscape product photograph of a cobalt-blue perfume bottle on graphite slate with cool side lighting.” Then try “Make the lighting warmer and keep the same bottle.” Ask for one short video after the image flow works. The browser shows the same fal conversation as you follow up. Gallery links are the provider’s URLs and can expire.

## How it works

The browser sends one chat turn to `POST /api/chat`, then reads newline-delimited JSON for progress, text, questions, and media. The server creates a fal Agent response with `@fal-ai/client@1.11.0-alpha.4` and observes its snapshots. Follow-ups carry the fal conversation ID. Clarifications and approvals answer the pending input on the same fal response. Retries reuse the request’s idempotency key. Browser storage keeps recent threads and media links. The server binds to loopback for individual local evaluation.

```sh
npm test
```

Tests exercise the demo HTTP flow and the installed SDK against simulated provider responses. Live generation with a billable key has not been verified. Read the [one-page product write-up](WRITEUP.md).

### Sample media

The still was created with built-in ImageGen. The clip uses a slow digital push on that still, encoded with FFmpeg.

> Photorealistic luxury product photograph for a creative studio sample. One unlabeled rectangular deep cobalt-blue glass perfume bottle with a short obsidian cylindrical cap, standing upright on graphite slate. Dark charcoal seamless backdrop, an angled blade of cool light from upper left, subtle glass caustic and warm amber edge reflection. Composition centered in a horizontal 3:2 frame, bottle and shadow fully visible with breathing room. Fine material detail and plausible optical glass, quiet high-end fragrance campaign. No text, lettering, logo, watermark, hands, or other objects.
