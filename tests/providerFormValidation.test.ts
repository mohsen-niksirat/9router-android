import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_URL_PLACEHOLDER,
  sanitizeBaseUrlInput,
  validateProviderForm,
} from '../src/lib/providerFormValidation';

test('validateProviderForm: empty Base URL and bare https:// are invalid; placeholder is never used as a value', () => {
  const emptyRes = validateProviderForm({
    name: 'TokenHarbor',
    baseUrl: '',
    modelsInput: '',
  });
  assert.equal(emptyRes.valid, false);
  assert.ok(emptyRes.errors.baseUrl);
  assert.equal(emptyRes.normalized, undefined);

  const bareSchemeRes = validateProviderForm({
    name: 'TokenHarbor',
    baseUrl: 'https://',
    modelsInput: '',
  });
  assert.equal(bareSchemeRes.valid, false);
  assert.ok(bareSchemeRes.errors.baseUrl);

  // Confirm placeholder is a display constant, never auto-filled into validation output
  assert.equal(BASE_URL_PLACEHOLDER, 'https://api.example.com/v1');
  const whitespaceRes = validateProviderForm({
    name: 'TokenHarbor',
    baseUrl: '   ',
  });
  assert.equal(whitespaceRes.valid, false);
  assert.equal(whitespaceRes.normalized, undefined);
});

test('validateProviderForm: valid Base URL with zero models is valid and saves empty models list', () => {
  const res = validateProviderForm({
    name: 'TokenHarbor',
    baseUrl: 'https://tokenharbor.ai/v1/',
    modelsInput: '',
  });

  assert.equal(res.valid, true);
  assert.deepEqual(res.errors, {});
  assert.ok(res.normalized);
  assert.equal(res.normalized.name, 'TokenHarbor');
  assert.equal(res.normalized.baseUrl, 'https://tokenharbor.ai/v1');
  assert.deepEqual(res.normalized.models, []);
  assert.equal(res.normalized.defaultModel, '');
});

test('validateProviderForm: parses optional models and rejects malformed custom headers JSON', () => {
  const withModels = validateProviderForm({
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    modelsInput: 'deepseek/deepseek-chat, google/gemini-2.5-flash, deepseek/deepseek-chat',
    customHeadersInput: '{"HTTP-Referer":"https://9router.app"}',
  });
  assert.equal(withModels.valid, true);
  assert.deepEqual(withModels.normalized?.models, [
    'deepseek/deepseek-chat',
    'google/gemini-2.5-flash',
  ]);
  assert.equal(withModels.normalized?.defaultModel, 'deepseek/deepseek-chat');
  assert.deepEqual(withModels.normalized?.customHeaders, {
    'HTTP-Referer': 'https://9router.app',
  });

  const badHeaders = validateProviderForm({
    name: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    customHeadersInput: '{bad-json',
  });
  assert.equal(badHeaders.valid, false);
  assert.ok(badHeaders.errors.customHeaders);
});

test('validateProviderForm: accepts URLs with or without trailing slash, BiDi chars, and bare hosts', () => {
  const withoutSlash = validateProviderForm({
    name: 'MiaRouter',
    baseUrl: 'https://miarouter.online/v1',
  });
  assert.equal(withoutSlash.valid, true);
  assert.equal(withoutSlash.normalized?.baseUrl, 'https://miarouter.online/v1');

  const withSlash = validateProviderForm({
    name: 'MiaRouter',
    baseUrl: 'https://miarouter.online/v1/',
  });
  assert.equal(withSlash.valid, true);
  assert.equal(withSlash.normalized?.baseUrl, 'https://miarouter.online/v1');

  const withInvisibleChars = validateProviderForm({
    name: 'MiaRouter',
    baseUrl: ' \u200ehttps://miarouter.online/v1\u200b\u200f ',
  });
  assert.equal(withInvisibleChars.valid, true);
  assert.equal(withInvisibleChars.normalized?.baseUrl, 'https://miarouter.online/v1');

  const bareHost = validateProviderForm({
    name: 'MiaRouter',
    baseUrl: 'miarouter.online/v1',
  });
  assert.equal(bareHost.valid, true);
  assert.equal(bareHost.normalized?.baseUrl, 'https://miarouter.online/v1');

  assert.equal(sanitizeBaseUrlInput('localhost:11434/v1'), 'http://localhost:11434/v1');

  const optionalBaseUrl = validateProviderForm({
    name: 'Google Gemini (BYOK)',
    baseUrl: '',
    requireBaseUrl: false,
  });
  assert.equal(optionalBaseUrl.valid, true);
  assert.equal(optionalBaseUrl.normalized?.baseUrl, '');
});
