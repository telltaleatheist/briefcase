/**
 * THE PROVIDER MAPPING AND THE BODY RULES (migration plan §6.1), pinned as pure
 * functions: what every Briefcase `provider:model` means to Crucible, and what
 * may cross the wire with it. Above all: no sampling parameter, ever, to
 * anthropic/ or openai/.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  buildChatBody,
  CLOUD_FORBIDDEN_KEYS,
  crucibleTargetOf,
  CrucibleTargetError,
  responseFormatFor,
  storedChoice,
} from '../../src/crucible/llm/target';
import { tempDir } from './helpers';

const SCHEMA = { type: 'object', properties: { quote: { type: 'string' } }, required: ['quote'] };

describe('crucibleTargetOf: Briefcase provider:model → Crucible model', () => {
  it.each([
    ['claude', 'claude-sonnet-5', 'anthropic/claude-sonnet-5', 'upstream', 'anthropic'],
    ['openai', 'gpt-5.1', 'openai/gpt-5.1', 'upstream', 'openai'],
    ['ollama', 'qwen3.5:4b', 'ollama/qwen3.5:4b', 'upstream', 'ollama'],
    ['local', 'qwen3.5-9b', 'qwen3.5-9b', 'local', null],
    ['crucible', 'qwen3.5-9b', 'qwen3.5-9b', 'local', null],
    [undefined, 'qwen3.5-9b', 'qwen3.5-9b', 'local', null],
    [undefined, 'claude:claude-haiku-5', 'anthropic/claude-haiku-5', 'upstream', 'anthropic'],
    [undefined, 'ollama:qwen3.8:27b', 'ollama/qwen3.8:27b', 'upstream', 'ollama'],
    [undefined, 'local:qwen3.5-4b', 'qwen3.5-4b', 'local', null],
    ['claude', 'anthropic/claude-x', 'anthropic/claude-x', 'upstream', 'anthropic'],
    ['ollama', 'openai/gpt-x', 'openai/gpt-x', 'upstream', 'openai'],
  ])('%s + %s → %s', (provider, model, crucible, route, upstream) => {
    const target = crucibleTargetOf(provider, model);
    expect(target).toMatchObject({ model: crucible, route, upstream });
  });

  it('the largest: local:largest (any spelling) is the server\'s pick, never a catalog id; a legacy size ceiling reads as it', () => {
    const largest = { model: 'largest', route: 'local', upstream: null, bareModel: 'largest', largest: true };
    for (const [provider, model] of [['local', 'largest'], [undefined, 'local:largest'], [undefined, 'largest'], ['crucible', 'largest'], ['local', 'max-27b'], [undefined, 'local:max-9.5b']] as const) {
      expect(crucibleTargetOf(provider, model)).toEqual(largest);
    }
    // A model id a server names is that one model.
    expect(crucibleTargetOf('local', 'qwen4-35b-a3b')).toEqual({ model: 'qwen4-35b-a3b', route: 'local', upstream: null, bareModel: 'qwen4-35b-a3b' });
  });

  it('storedChoice: a legacy size ceiling is the largest; everything else, a named model too, is kept as stored', () => {
    for (const [provider, model] of [['local', 'max-27b'], ['', 'local:max-27b'], ['crucible', 'max-9b'], ['local', 'local:largest'], ['local', 'largest']]) {
      expect(storedChoice({ provider, model })).toEqual({ provider: 'local', model: 'largest' });
    }
    for (const choice of [
      { provider: 'local', model: 'qwen3.5-9b' },
      { provider: 'local', model: 'qwen4-35b-a3b' },
      { provider: 'ollama', model: 'qwen3.8:27b' },
      { provider: 'claude', model: 'claude-sonnet-5' },
      { provider: 'ollama', model: 'local:max-27b' },
      { provider: 'local', model: 'max-27b-extra' },
    ]) {
      expect(storedChoice(choice)).toBe(choice);
    }
    // Other fields of a config ride along.
    expect(storedChoice({ provider: 'local', model: 'max-27b', apiKey: 'k' })).toEqual({ provider: 'local', model: 'largest', apiKey: 'k' });
  });

  it('a local model given a response format thinks only when the caller says so (Qwen4 thinks by default)', () => {
    const local = crucibleTargetOf('local', 'qwen4-35b-a3b');
    const messages = [{ role: 'user' as const, content: 'x' }];
    expect(buildChatBody(local, { messages, format: 'json' })['chat_template_kwargs']).toEqual({ enable_thinking: false });
    expect(buildChatBody(local, { messages, format: { type: 'object' }, thinking: true })['chat_template_kwargs']).toEqual({ enable_thinking: true });
    expect(buildChatBody(local, { messages })).not.toHaveProperty('chat_template_kwargs');
    expect(buildChatBody(crucibleTargetOf('ollama', 'qwen3.5:9b'), { messages, format: 'json' })).not.toHaveProperty('chat_template_kwargs');
  });

  it('refuses an empty model and an unknown provider by name', () => {
    expect(() => crucibleTargetOf('claude', '')).toThrow(/No model/);
    expect(() => crucibleTargetOf('gemini', 'x')).toThrow(/not an AI provider/);
  });
});

describe('buildChatBody: what crosses, per target', () => {
  const everything = {
    messages: [{ role: 'user' as const, content: 'hi' }],
    temperature: 0.15,
    maxTokens: 900,
    format: SCHEMA as Record<string, unknown>,
  };

  it.each(['anthropic/claude-sonnet-5', 'openai/gpt-5.1', 'openai/o4-mini'])(
    'NO sampling, NO max_tokens and NO response_format to %s, whatever the caller asked',
    (model) => {
      for (const format of ['json', SCHEMA] as const) {
        const body = buildChatBody(crucibleTargetOf(undefined, model), { ...everything, format: format as never });
        for (const key of CLOUD_FORBIDDEN_KEYS) expect(body).not.toHaveProperty(key);
        expect(body).not.toHaveProperty('response_format');
        expect(body).toEqual({ model, messages: [{ role: 'user', content: 'hi' }], stream: false });
      }
    },
  );

  it('ollama/ keeps its pinned temperature, gets response_format, and no max_tokens or thinking', () => {
    const body = buildChatBody(crucibleTargetOf('ollama', 'qwen3.5:4b'), { ...everything, format: 'json' });
    expect(body['temperature']).toBe(0.15);
    expect(body['response_format']).toEqual({ type: 'json_object' });
    expect(body).not.toHaveProperty('max_tokens');
    expect(body).not.toHaveProperty('chat_template_kwargs');
  });

  it('a local model gets temperature, max_tokens only when asked, and the schema as json_schema', () => {
    const target = crucibleTargetOf('local', 'qwen3.5-9b');
    const body = buildChatBody(target, { ...everything, schemaName: 'flags' });
    expect(body).toMatchObject({ temperature: 0.15, max_tokens: 900, response_format: { type: 'json_schema', json_schema: { name: 'flags', schema: SCHEMA } } });
    // Beside a schema, thinking is off unless the caller says otherwise.
    expect(body['chat_template_kwargs']).toEqual({ enable_thinking: false });
    const bare = buildChatBody(target, { messages: everything.messages });
    expect(bare).toEqual({ model: 'qwen3.5-9b', messages: everything.messages, stream: false });
  });

  it('response_format: json → json_object, schema → json_schema, none for cloud or when not asked', () => {
    const local = crucibleTargetOf('local', 'm');
    expect(responseFormatFor(local, 'json')).toEqual({ type: 'json_object' });
    expect(responseFormatFor(local, SCHEMA, 'tags')).toEqual({ type: 'json_schema', json_schema: { name: 'tags', schema: SCHEMA } });
    expect(responseFormatFor(local, undefined)).toBeNull();
    expect(responseFormatFor(crucibleTargetOf('claude', 'c'), 'json')).toBeNull();
    expect(responseFormatFor(crucibleTargetOf('openai', 'g'), SCHEMA)).toBeNull();
  });
});

describe('buildChatBody: native tools (Crucible 2.0.30+)', () => {
  const TOOLS = [{ type: 'function', function: { name: 'add_marker', description: 'Mark a passage.', parameters: { type: 'object', properties: {} } } }];
  const CONVERSATION = [
    { role: 'system' as const, content: 'S' },
    { role: 'user' as const, content: 'Mark Trump.' },
    { role: 'assistant' as const, content: '', toolCalls: [{ id: 'toolu_01', name: 'add_marker', arguments: '{"title":"Trump"}' }, { id: 'toolu_02', name: 'add_marker', arguments: '{}' }] },
    { role: 'tool' as const, toolCallId: 'toolu_01', content: 'placed' },
    { role: 'tool' as const, toolCallId: 'toolu_02', content: 'not found' },
    { role: 'assistant' as const, content: 'Here you go.', toolCalls: [{ id: 'c3', name: 'add_marker', arguments: '{}' }] },
  ];

  it.each([
    ['claude', 'claude-sonnet-5'],
    ['openai', 'gpt-5.1'],
    ['ollama', 'qwen3.5:9b'],
    ['local', 'qwen3.5-9b'],
  ])('%s: tools and tool_choice cross, the assistant\'s calls as tool_calls (content null without text), each result as a tool message', (provider, model) => {
    const body = buildChatBody(crucibleTargetOf(provider, model), { messages: CONVERSATION, tools: TOOLS, temperature: 0.3 });
    expect(body['tools']).toEqual(TOOLS);
    expect(body['tool_choice']).toBe('auto');
    expect((body['messages'] as unknown[]).slice(2)).toEqual([
      {
        role: 'assistant', content: null, tool_calls: [
          { id: 'toolu_01', type: 'function', function: { name: 'add_marker', arguments: '{"title":"Trump"}' } },
          { id: 'toolu_02', type: 'function', function: { name: 'add_marker', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'toolu_01', content: 'placed' },
      { role: 'tool', tool_call_id: 'toolu_02', content: 'not found' },
      { role: 'assistant', content: 'Here you go.', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'add_marker', arguments: '{}' } }] },
    ]);
  });

  it('a cloud body with tools still carries no sampling key', () => {
    const body = buildChatBody(crucibleTargetOf('claude', 'claude-sonnet-5'), { messages: CONVERSATION, tools: TOOLS, temperature: 0.3, maxTokens: 9 });
    for (const key of CLOUD_FORBIDDEN_KEYS) expect(body).not.toHaveProperty(key);
  });

  it('no tools: no tools key, no tool_choice; a stated tool_choice crosses as said', () => {
    const local = crucibleTargetOf('local', 'qwen3.5-9b');
    const plain = buildChatBody(local, { messages: [{ role: 'user', content: 'x' }], tools: [] });
    expect(plain).not.toHaveProperty('tools');
    expect(plain).not.toHaveProperty('tool_choice');
    expect(buildChatBody(local, { messages: [{ role: 'user', content: 'x' }], tools: TOOLS, toolChoice: 'none' })['tool_choice']).toBe('none');
  });

  it('tools beside a response format are refused before anything is sent (Crucible refuses tools_with_response_format)', () => {
    expect(() => buildChatBody(crucibleTargetOf('local', 'qwen3.5-9b'), { messages: [{ role: 'user', content: 'x' }], tools: TOOLS, format: 'json' })).toThrow(CrucibleTargetError);
  });
});
