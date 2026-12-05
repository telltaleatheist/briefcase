import type { AiModelsView } from '@crucible-wire/ai-wire';

/**
 * An options view for specs: the Mac Studio on Crucible 2.0.47: the largest
 * (its pick, the 35B MoE) and the 9B, no upstream configured, unless patched.
 */
export function modelsView(patch: Partial<AiModelsView> = {}): AiModelsView {
  return {
    server: 'owens-mac-studio',
    local: true,
    reach: 'ready',
    unavailable: null,
    upstreams: { anthropic: { configured: false, keyHint: null }, openai: { configured: false, keyHint: null }, ollama: { configured: false, url: null } },
    groups: [{
      kind: 'server',
      label: 'On this Crucible',
      error: null,
      options: [
        { value: 'local:largest', label: 'Largest available (qwen4-35b-a3b)', group: 'server', sizeB: 35, resident: false, serverChoice: true },
        { value: 'local:qwen3.5-9b', label: 'qwen3.5-9b', group: 'server', sizeB: 9, resident: false, serverChoice: false },
      ],
    }],
    analysisDefault: 'local:largest',
    resolved: [],
    ...patch,
  };
}
