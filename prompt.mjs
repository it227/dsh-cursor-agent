export function textOf(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('');
}

export function latestUserMessage(messages) {
  if (!Array.isArray(messages)) return undefined;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') return message;
  }
  return undefined;
}

export function latestUserText(messages) {
  return textOf(latestUserMessage(messages)?.content);
}

export function buildTranscript(options) {
  const parts = [];
  if (typeof options?.system === 'string' && options.system.trim()) {
    parts.push(options.system.trim());
  }
  for (const message of options?.messages ?? []) {
    const text = textOf(message?.content).trim();
    if (!text) continue;
    const role = typeof message.role === 'string' ? message.role : 'user';
    parts.push(`${role}: ${text}`);
  }
  return parts.join('\n\n');
}

export function buildTurnPrompt(options, resumed) {
  if (resumed) {
    const latest = latestUserText(options?.messages).trim();
    if (latest) return latest;
  }
  const transcript = buildTranscript(options).trim();
  if (transcript) return transcript;
  throw new Error('Cursor agent needs a non-empty prompt.');
}

export function modelSelection(modelId, params) {
  const selected = Array.isArray(params)
    ? params.filter((entry) => typeof entry?.id === 'string' && typeof entry?.value === 'string')
    : [];
  if (modelId === 'auto-smart' && !selected.some((entry) => entry.id === 'optimize_for')) {
    selected.push({ id: 'optimize_for', value: 'balanced' });
  }
  return selected.length ? { id: modelId, params: selected } : { id: modelId };
}
