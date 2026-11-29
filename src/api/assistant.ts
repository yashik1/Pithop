// Client for the trip assistant proxy (api/assistant.ts).
//
// The model provider is never called from the browser — see the proxy for why.
// If the deployment has no API key, hasAssistant() resolves false and the app
// hides the assistant entirely rather than offering a chat box that cannot
// answer.

import type { AssistantContext } from '../lib/assistant';

let available: boolean | null = null;

export async function hasAssistant(): Promise<boolean> {
  if (available !== null) return available;
  try {
    const res = await fetch('/api/assistant');
    // A static host answers an unknown path with the SPA's index.html, so a
    // 200 alone proves nothing — require the JSON handshake.
    available = res.ok && (await res.json()).configured === true;
  } catch {
    available = false;
  }
  return available;
}

/** Why a question could not be answered, as a key the UI can translate. */
export type AskError = 'rateLimited' | 'timeout' | 'failed';

export class AskFailed extends Error {
  constructor(readonly code: AskError) {
    super(code);
    this.name = 'AskFailed';
  }
}

/**
 * The model's reply, exactly as it came back.
 *
 * Deliberately `unknown` for actions: they are only meaningful once checked
 * against the trip state, which is the caller's job via parseReply(). Typing
 * them here would invite trusting them here.
 */
export interface RawReply {
  answer: unknown;
  actions: unknown;
}

export async function askAssistant(question: string, context: AssistantContext): Promise<RawReply> {
  let res: Response;
  try {
    res = await fetch('/api/assistant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, context }),
    });
  } catch {
    throw new AskFailed('failed');
  }
  if (res.status === 429) throw new AskFailed('rateLimited');
  if (res.status === 504) throw new AskFailed('timeout');
  if (!res.ok) throw new AskFailed('failed');
  try {
    const data = await res.json();
    return { answer: data?.answer, actions: data?.actions };
  } catch {
    throw new AskFailed('failed');
  }
}
