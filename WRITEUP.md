# Framecraft

**GoStudio.ai Product Engineering Intern take-home · Gagan Mahajan**

## Version 1

- A prompt-first chat with examples, progress, and inline image and video results.
- Clarifying questions, approvals, and follow-up edits in the same fal Agent conversation. Public media URLs can serve as references.
- Recent chats on the same browser and a clearly labeled demo with bundled media.

## Version 2, in priority order

1. **Persistent runs and history.** Let creators close the tab during a render and pick up on another device.
2. **Local file uploads.** Let creators work from originals that have no public URL.
3. **Spend previews.** Give users a clearer decision before they start a paid generation.
4. **Reusable briefs.** Help teams repeat a creative direction across many assets.

## The user problem

A person making a product visual may know the mood and subject while having little idea which model or input settings to choose. Their first useful result should come from describing the visual in their own words. After that, a request like “keep the bottle and make the light warmer” should carry the context forward. Slow video runs also need a visible status so the user knows their request was accepted.

## What I prioritized

I scoped the prototype around one short loop from brief to first result to revision. Example briefs give a new user a starting point. The thread keeps the request, progress, and output together. I chose local history and public reference links to cover the common iteration path with minimal setup. Dedicated model controls, accounts, file uploads, and saved recipes can follow once the first-use flow is proven.

## What I learned

The fal SDK returns snapshots of a response, so the UI needs to reconcile text and media as the run evolves. A clarification pauses the current response. The next user action answers that response using the original question ID. A follow-up edit creates a new response in the same conversation. Handling those two paths separately preserves both context and the user’s place in the thread.

The local demo and simulated SDK responses cover the flow without credits. A funded fal account with an Agent key is needed to verify real generation and output quality.
