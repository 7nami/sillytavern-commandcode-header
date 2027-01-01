import test from 'node:test';
import assert from 'node:assert/strict';
import {
    yaml, BASE, VALID_UUID, OTHER_UUID, makeContext, makeHarness, generation, simulateCustomRequest, headerValues,
} from './helpers.mjs';
import { INTEGRITY_KEY, METADATA_KEY, SETTINGS_KEY } from '../src/controller.js';
import { HEADER_NAME, addSessionHeader } from '../src/session.js';

test('first request creates and saves one chat UUID; retries, swipes and other prompt types reuse it', async () => {
    const context = makeHarness().context;
    const app = makeHarness({ context });
    assert.equal(app.controller.getStatus().code, 'unassigned');
    assert.equal(Object.hasOwn(context.chatMetadata, METADATA_KEY), false);
    const initialRequest = generation(context);
    const result = app.controller.prepareRequest(initialRequest);
    assert.deepEqual(result, { changed: true, code: 'injected', id: VALID_UUID, generated: true });
    assert.equal(context.chatMetadata[METADATA_KEY], VALID_UUID);
    assert.equal(context.saveMetadataCalls, 1);
    assert.equal(context.chatCompletionSettings.custom_include_headers, 'X-Keep: unchanged\n');
    assert.equal(initialRequest.messages.length, 1);
    const wire = simulateCustomRequest(initialRequest);
    assert.equal(wire.endpoint, `${BASE}/chat/completions`);
    assert.deepEqual(headerValues(wire.headers), [[HEADER_NAME, VALID_UUID]]);
    assert.equal(wire.headers['X-Keep'], 'unchanged');
    assert.equal(wire.headers.Authorization, 'Bearer not-a-real-key');
    assert.equal(Object.hasOwn(wire.headers, 'User-Agent'), false);
    for (const type of ['normal', 'swipe', 'regenerate', 'quiet', 'impersonate', 'continue']) {
        const req = generation(context, { type });
        const again = app.controller.prepareRequest(req);
        assert.equal(again.changed, true);
        assert.equal(again.generated, false);
        assert.equal(again.id, VALID_UUID);
        assert.equal(simulateCustomRequest(req).headers[HEADER_NAME], VALID_UUID);
    }
    assert.equal(context.saveMetadataCalls, 1);
    assert.equal(app.controller.getStatus().code, 'auto');
    assert.equal(app.controller.getStatus().id, VALID_UUID);
    assert.equal(app.controller.getStatus().connection, 'ready');
    await app.controller.waitForPendingSaves();
});

test('two chats are independent, switching back reuses the original, and no IDs are generated on switch', () => {
    const first = makeContext({ chatId: 'Alice / first', metadata: { existing: 'keep-me' }, rawHeaders: 'X-Keep: first\n' });
    const second = makeContext({ chatId: 'Bob / second', metadata: {}, rawHeaders: 'X-Keep: second\n' });
    const ids = [VALID_UUID, OTHER_UUID];
    const app = makeHarness({ context: first, cryptoSource: { randomUUID: () => ids.shift() } });
    app.controller.prepareRequest(generation(first));
    app.switchTo(second);
    app.controller.refresh();
    assert.equal(app.controller.getStatus().code, 'unassigned');
    assert.equal(first.chatMetadata[METADATA_KEY], VALID_UUID);
    assert.equal(first.chatMetadata.existing, 'keep-me');
    assert.equal(second.saveMetadataCalls, 0);
    assert.equal(app.controller.prepareRequest(generation(second)).id, OTHER_UUID);
    app.switchTo(first);
    assert.equal(app.controller.prepareRequest(generation(first)).id, VALID_UUID);
    app.switchTo(second);
    assert.equal(app.controller.prepareRequest(generation(second)).id, OTHER_UUID);
    assert.deepEqual(first.chatMetadata, { existing: 'keep-me', [METADATA_KEY]: VALID_UUID });
    assert.deepEqual(second.chatMetadata, { [METADATA_KEY]: OTHER_UUID });
    assert.equal(second.chatCompletionSettings.custom_include_headers, 'X-Keep: second\n');
});

test('a new or cleared chat gets its own ID; restoring a saved metadata snapshot restores its ID', () => {
    const savedFirst = { [METADATA_KEY]: OTHER_UUID, existing: 'kept' };
    const first = makeContext({ chatId: 'chat-1', metadata: { ...savedFirst } });
    const cleared = makeContext({ chatId: 'chat-1', metadata: {} });
    const app = makeHarness({ context: first });
    assert.equal(app.controller.prepareRequest(generation(first)).id, OTHER_UUID);
    assert.equal(first.saveMetadataCalls, 0);
    app.switchTo(cleared);
    assert.equal(app.controller.prepareRequest(generation(cleared)).id, VALID_UUID);
    assert.equal(cleared.chatMetadata[METADATA_KEY], VALID_UUID);
    assert.notEqual(cleared.chatMetadata[METADATA_KEY], OTHER_UUID);
    const restored = makeContext({ chatId: 'chat-1', metadata: JSON.parse(JSON.stringify(savedFirst)) });
    app.switchTo(restored);
    assert.equal(app.controller.prepareRequest(generation(restored)).id, OTHER_UUID);
    assert.equal(restored.saveMetadataCalls, 0);
});

test('only the active live metadata receives a generated ID; stale pre-switch references are not persisted', () => {
    const previous = makeContext({ metadata: {} });
    const current = makeContext({ chatId: 'current', metadata: {} });
    const app = makeHarness({ context: previous });
    app.switchTo(current);
    app.controller.prepareRequest(generation(current));
    assert.equal(Object.hasOwn(previous.chatMetadata, METADATA_KEY), false);
    assert.equal(current.chatMetadata[METADATA_KEY], VALID_UUID);
    assert.equal(previous.saveMetadataCalls, 0);
    assert.equal(current.saveMetadataCalls, 1);
    // Read-only reservation of the snapshot does not overwrite later changes.
    current.chatMetadata[METADATA_KEY] = OTHER_UUID;
    assert.equal(app.controller.prepareRequest(generation(current)).id, OTHER_UUID);
});

test('all non-CommandCode or non-Custom requests are left untouched, even if ID is already assigned', () => {
    const scenarios = [
        { source: 'openai', url: BASE, reason: 'not-custom' },
        { source: 'openrouter', url: BASE, reason: 'not-custom' },
        { source: 'custom', url: 'https://example.test/v1', reason: 'other-provider' },
        { source: 'custom', url: 'http://api.commandcode.ai/provider/v1', reason: 'other-provider' },
        { source: 'custom', url: `${BASE}/chat/completions`, reason: 'other-provider' },
        { source: 'custom', url: `${BASE}?x=proxy`, reason: 'other-provider' },
        { source: 'custom', url: '', reason: 'other-provider' },
    ];
    for (const { source, url, reason } of scenarios) {
        const context = makeContext({ source, url, rawHeaders: '# keep\nX-Keep: unchanged\n' });
        context.chatMetadata[METADATA_KEY] = VALID_UUID;
        const app = makeHarness({ context });
        const req = generation(context);
        const before = structuredClone(req);
        assert.deepEqual(app.controller.prepareRequest(req), { changed: false, code: reason }, `${source} ${url}`);
        assert.deepEqual(req, before);
        assert.equal(context.saveMetadataCalls, 0);
        assert.equal(app.controller.getStatus().connection, source === 'custom' ? 'wrong-url' : 'not-custom');
    }
    const context = makeHarness().context;
    const app = makeHarness({ context });
    for (const request of [null, undefined, {}, { custom_include_headers: 'unsafe', chat_completion_source: 'openai' }]) {
        const before = structuredClone(request);
        assert.equal(app.controller.prepareRequest(request).code, 'not-custom');
        assert.deepEqual(request, before);
    }
    assert.equal(Object.hasOwn(context.chatMetadata, METADATA_KEY), false);
});

test('a manual official header wins, including different casing; original YAML and exact value are untouched', () => {
    let raw = 'Authorization: Bearer keep\n'; // a normal unrelated header below
    for (const variant of [
        `${HEADER_NAME}: my chosen session\nX-Important: unchanged\n`,
        `commandcode-session-id: my chosen session\nX-Important: unchanged\n`,
        `CommandCode-Session-Id: " leading and trailing "\nX-Important: unchanged\n`,
        `CommandCode-Session-Id: 12345\nX-Important: unchanged\n`,
        `CommandCode-Session-Id: ${'z'.repeat(257)}\nX-Important: unchanged\n`,
    ]) {
        const context = makeContext({ rawHeaders: variant });
        const app = makeHarness({ context });
        const req = generation(context, { custom_include_headers: `${variant}\n# request-only trailing comments` });
        const original = req.custom_include_headers;
        const result = app.controller.prepareRequest(req);
        assert.equal(result.changed, false);
        assert.equal(result.code, 'preserved-existing-header');
        assert.equal(req.custom_include_headers, original);
        assert.equal(context.chatCompletionSettings.custom_include_headers, variant);
        assert.equal(context.saveMetadataCalls, 0);
        assert.equal(Object.hasOwn(context.chatMetadata, METADATA_KEY), false);
        assert.equal(app.controller.ensureCurrentSessionId().code, 'preserved-existing-header');
        assert.equal(Object.hasOwn(context.chatMetadata, METADATA_KEY), false);
        assert.equal(new Set(headerValues(simulateCustomRequest(req).headers)).size, 1);
        assert.equal(app.controller.getStatus().code, variant.includes('zzzz') || variant.includes('12345') ? 'existing-header-warning' : 'existing-header');
        assert.equal(app.controller.getStatus().canAssign, false);
    }
    const lower = makeContext({ rawHeaders: 'commandcode-session-id: Manual-ID\nX-Keep: yes\n' });
    const app = makeHarness({ context: lower });
    assert.equal(app.controller.getStatus().code, 'existing-header');
    assert.equal(app.controller.getStatus().id, 'Manual-ID');
    assert.equal(app.controller.getStatus().warning, null);
    assert.equal(raw.trimEnd(), 'Authorization: Bearer keep');
});

test('duplicate case-insensitive headers and invalid or unsupported YAML are left verbatim', () => {
    for (const raw of [
        `${HEADER_NAME}: one\ncommandcode-session-id: two\nX-Keep: old\n`,
        'headers: [unterminated',
        'X-Keep: [unterminated',
        'just a scalar',
        '42\n',
        'true\n',
        '\u0000',
        null, 7, {}, [],
    ]) {
        const context = makeContext({ rawHeaders: raw });
        const app = makeHarness({ context });
        const req = generation(context);
        const before = structuredClone(req);
        const result = app.controller.prepareRequest(req);
        assert.equal(result.changed, false, JSON.stringify(raw));
        assert.deepEqual(req, before);
        assert.equal(context.chatCompletionSettings.custom_include_headers, raw);
        assert.equal(Object.hasOwn(context.chatMetadata, METADATA_KEY), false);
        assert.equal(context.saveMetadataCalls, 0);
        const duplicate = typeof raw === 'string' && raw.startsWith(`${HEADER_NAME}: one`);
        assert.equal(app.controller.ensureCurrentSessionId().code.includes(duplicate ? 'header' : 'headers'), true);
        assert.equal(app.controller.getStatus().code, duplicate ? 'existing-header-warning' : 'invalid-headers');
        assert.equal(app.controller.getStatus().canAssign, false);
        assert.ok(app.controller.getStatus().warning);
    }
});

test('the existing Custom Headers, API authentication, request body and other headers survive every request', () => {
    const raw = '{ Authorization: "Bearer explicit-custom", Connection: "keep-alive", X-Custom-Num: 42, X-Custom-Null: ~ }\n';
    const context = makeContext({ rawHeaders: raw });
    const app = makeHarness({ context });
    const body = [{ role: 'system', content: 'unchanged prompt' }, { role: 'user', content: '你好' }];
    for (let i = 0; i < 3; i++) {
        const req = generation(context, { messages: body, model: 'deepseek/deepseek-v4-flash', stream: true });
        app.controller.prepareRequest(req);
        assert.deepEqual(req.messages, body);
        assert.equal(req.model, 'deepseek/deepseek-v4-flash');
        assert.equal(req.stream, true);
        const wire = simulateCustomRequest(req);
        assert.equal(wire.headers.Authorization, 'Bearer explicit-custom');
        assert.equal(wire.headers['Content-Type'], 'application/json');
        assert.equal(wire.headers.Connection, 'keep-alive');
        assert.equal(wire.headers['X-Custom-Num'], 42);
        assert.equal(wire.headers['X-Custom-Null'], null);
        assert.deepEqual(headerValues(wire.headers), [[HEADER_NAME, VALID_UUID]]);
        assert.equal(Object.keys(wire.headers).filter(k => k.toLowerCase().startsWith('x-opencode-')).length, 0);
        assert.deepEqual(yaml.parse(req.custom_include_headers), {
            Authorization: 'Bearer explicit-custom',
            Connection: 'keep-alive',
            'X-Custom-Num': 42,
            'X-Custom-Null': null,
            [HEADER_NAME]: VALID_UUID,
        });
        assert.equal(context.chatCompletionSettings.custom_include_headers, raw, 'settings YAML is untouched by each request');
    }
});

test('exact official URL with trailing slashes is normalized on the request copy without changing saved URL', () => {
    const context = makeContext({ url: `${BASE}///` });
    const app = makeHarness({ context });
    const req = generation(context);
    assert.equal(app.controller.prepareRequest(req).changed, true);
    assert.equal(req.custom_url, BASE);
    assert.equal(context.chatCompletionSettings.custom_url, `${BASE}///`);
    assert.equal(simulateCustomRequest(req).endpoint, `${BASE}/chat/completions`);
    assert.equal(app.controller.getStatus().connection, 'ready');
});

test('disabling suppresses automatic and manual allocation and preserves any already assigned ID', () => {
    const context = makeContext();
    const snapshots = [];
    const app = makeHarness({ context, saver: saved => snapshots.push(JSON.stringify(saved)) });
    app.controller.setEnabled(false);
    assert.equal(app.saves, 1);
    assert.deepEqual(snapshots, [JSON.stringify(context)]);
    assert.equal(context.extensionSettings[SETTINGS_KEY].enabled, false);
    const req = generation(context);
    const before = structuredClone(req);
    assert.deepEqual(app.controller.prepareRequest(req), { changed: false, code: 'disabled' });
    assert.deepEqual(req, before);
    assert.equal(app.controller.ensureCurrentSessionId().code, 'disabled');
    assert.equal(app.controller.getStatus().code, 'disabled');
    assert.equal(Object.hasOwn(context.chatMetadata, METADATA_KEY), false);
    app.controller.setEnabled(true);
    assert.equal(app.saves, 2);
    assert.equal(app.controller.prepareRequest(req).id, VALID_UUID);
    const id = context.chatMetadata[METADATA_KEY];
    app.controller.setEnabled(false);
    assert.equal(context.chatMetadata[METADATA_KEY], id);
    assert.equal(context.chatCompletionSettings.custom_include_headers, 'X-Keep: unchanged\n');
    app.controller.setEnabled(true);
    assert.equal(context.chatMetadata[METADATA_KEY], id);
    assert.equal(app.controller.prepareRequest(generation(context)).id, id);
    assert.equal(context.saveMetadataCalls, 1);
});

test('invalid stored automatic IDs are repaired, not sent as-is; pristine valid IDs stay stable', () => {
    const ids = [VALID_UUID, OTHER_UUID];
    for (const old of ['', 42, null, 'bad\n', '会话', 'x'.repeat(257), {}]) {
        const context = makeContext();
        context.chatMetadata[METADATA_KEY] = old;
        const app = makeHarness({ context, cryptoSource: { randomUUID: () => ids[0] } });
        if (typeof old === 'string' && old) {
            assert.equal(app.controller.getStatus().code, 'repair');
            assert.equal(app.controller.getStatus().canAssign, true);
            assert.ok(app.controller.getStatus().warning);
        }
        assert.equal(app.controller.prepareRequest(generation(context)).id, VALID_UUID, JSON.stringify(old));
        assert.equal(context.chatMetadata[METADATA_KEY], VALID_UUID);
        assert.equal(context.saveMetadataCalls, 1);
        assert.equal(app.logs.messages.warn.length, old !== undefined && old !== null && old !== '' ? 1 : 0);
    }
    const context = makeContext();
    context.chatMetadata[METADATA_KEY] = 'manual-or-other-client-id';
    const app = makeHarness({ context });
    assert.equal(app.controller.prepareRequest(generation(context)).generated, false);
    assert.equal(context.chatMetadata[METADATA_KEY], 'manual-or-other-client-id');
    assert.equal(context.saveMetadataCalls, 0);
});

test('an already valid opaque printable ID in automatic metadata is reused, not regenerated', () => {
    for (const id of ['ses_outdated', 'a non-UUID session', 'x'.repeat(256)]) {
        const context = makeContext();
        context.chatMetadata[METADATA_KEY] = id;
        const app = makeHarness({ context });
        assert.equal(app.controller.ensureCurrentSessionId().code, 'existing-auto');
        assert.equal(app.controller.prepareRequest(generation(context)).id, id);
        assert.equal(context.chatMetadata[METADATA_KEY], id);
        assert.equal(context.saveMetadataCalls, 0);
    }
});

test('explicit button assigns once, persists, reuses on repeat, and survives disabling', () => {
    const context = makeHarness().context;
    const app = makeHarness({ context });
    assert.equal(app.controller.ensureCurrentSessionId().code, 'generated');
    assert.equal(context.chatMetadata[METADATA_KEY], VALID_UUID);
    assert.equal(context.saveMetadataCalls, 1);
    assert.equal(context.chatCompletionSettings.custom_include_headers, 'X-Keep: unchanged\n');
    assert.equal(app.controller.ensureCurrentSessionId().code, 'existing-auto');
    assert.equal(context.saveMetadataCalls, 1);
    assert.equal(app.controller.prepareRequest(generation(context)).id, VALID_UUID);
    assert.equal(context.saveMetadataCalls, 1);
    app.controller.setEnabled(false);
    assert.equal(app.controller.ensureCurrentSessionId().code, 'disabled');
    assert.equal(context.chatMetadata[METADATA_KEY], VALID_UUID);
});

test('no active chat or missing/invalid metadata never creates a global or unsaved session ID', () => {
    const contexts = [
        makeContext({ chatId: null }),
        makeContext({ chatId: '' }),
        makeContext({ chatId: NaN }),
        makeContext({ metadata: null }),
        makeContext({ metadata: 'invalid' }),
        makeContext({ metadata: [] }),
    ];
    for (const context of contexts) {
        const app = makeHarness({ context });
        const req = generation(context);
        const before = structuredClone(req);
        assert.equal(app.controller.prepareRequest(req).changed, false);
        assert.deepEqual(req, before);
        assert.equal(context.saveMetadataCalls, 0);
        assert.equal(app.controller.getStatus().code, 'no-chat');
        assert.equal(app.controller.ensureCurrentSessionId().code, 'no-chat');
        assert.equal(Object.hasOwn(context.extensionSettings[SETTINGS_KEY] ?? {}, 'sessionId'), false);
    }
    for (const saver of [undefined, null, 'not-a-function']) {
        const context = makeContext();
        context.saveMetadata = saver;
        const app = makeHarness({ context });
        assert.equal(app.controller.prepareRequest(generation(context)).changed, true);
        assert.equal(context.chatMetadata[METADATA_KEY], VALID_UUID);
        assert.equal(app.controller.getStatus().code, 'auto');
        assert.ok(app.controller.getStatus().warning.includes('写入或保存'));
        assert.equal(app.controller.prepareRequest(generation(context)).id, VALID_UUID);
    }
});

test('SillyTavern context fallback ID, debounced saver, and detached request objects work', async () => {
    const context = makeContext({ chatId: null });
    let saved;
    context.saveMetadata = undefined;
    context.saveMetadataDebounced = () => { saved = context.chatMetadata[METADATA_KEY]; };
    context.getCurrentChatId = () => 'fallback-chat';
    const app = makeHarness({ context });
    const req = generation(context);
    req.custom_include_headers = undefined; // JS destructure of an absent optional setting
    const result = app.controller.prepareRequest(req);
    assert.equal(result.changed, true);
    assert.equal(saved, VALID_UUID);
    assert.equal(context.chatCompletionSettings.custom_include_headers, 'X-Keep: unchanged\n');
    assert.equal(yaml.parse(req.custom_include_headers)[HEADER_NAME], VALID_UUID);
    assert.equal(yaml.parse(req.custom_include_headers)['X-Keep'], undefined);
    assert.deepEqual(Object.keys(yaml.parse(req.custom_include_headers)), [HEADER_NAME]);
    delete req.custom_include_headers;
    assert.deepEqual(app.controller.prepareRequest(req), { changed: true, code: 'injected', id: VALID_UUID, generated: false });
    assert.equal(yaml.parse(req.custom_include_headers)[HEADER_NAME], VALID_UUID);
    assert.equal(context.saveMetadataCalls, 0);
    await app.controller.waitForPendingSaves();
});

test('no crypto source, invalid UUID, or throwing getRandomValues fails closed without a save', () => {
    const sources = [
        null,
        {},
        { randomUUID: () => { throw new Error('unavailable'); } },
        { randomUUID: () => 'not-a-uuid' },
        { getRandomValues: () => { throw new Error('unavailable'); } },
    ];
    for (const source of sources) {
        const context = makeContext();
        const app = makeHarness({ context, cryptoSource: source });
        const req = generation(context);
        const before = structuredClone(req);
        assert.deepEqual(app.controller.prepareRequest(req), { changed: false, code: 'session-id-unavailable' });
        assert.deepEqual(req, before);
        assert.equal(context.saveMetadataCalls, 0);
        assert.equal(Object.hasOwn(context.chatMetadata, METADATA_KEY), false);
        assert.equal(app.controller.ensureCurrentSessionId().code, 'session-id-unavailable');
        assert.equal(app.logs.messages.error.length > 0, true);
    }
});

test('metadata write errors and save() exceptions fail closed and do not emit unsaved IDs', async () => {
    const context = makeContext();
    Object.defineProperty(context.chatMetadata, METADATA_KEY, {
        set() { throw new Error('readonly metadata'); },
        configurable: true,
    });
    const app = makeHarness({ context });
    const req = generation(context);
    const before = structuredClone(req);
    assert.deepEqual(app.controller.prepareRequest(req), { changed: false, code: 'metadata-write-failed' });
    assert.deepEqual(req, before);
    assert.equal(context.saveMetadataCalls, 0);
    assert.equal(app.controller.ensureCurrentSessionId().code, 'metadata-write-failed');
    delete context.chatMetadata[METADATA_KEY];
    assert.equal(app.logs.messages.error.length > 0, true);
});

test('async save failure shows a warning, keeps in-memory ID stable, and clears warning on a successful save', async () => {
    let settle;
    let attempts = 0;
    const context = makeContext();
    context.saveMetadata = () => {
        attempts++;
        if (attempts === 1) {
            return new Promise((resolve, reject) => { settle = { resolve, reject }; });
        }
    };
    const app = makeHarness({ context });
    let notifications = 0;
    const unsubscribe = app.controller.subscribe(() => notifications++);
    assert.equal(app.controller.prepareRequest(generation(context)).id, VALID_UUID);
    assert.equal(attempts, 1);
    assert.equal(app.controller.getStatus().warning, null);
    settle.reject(new Error('disk full'));
    await app.controller.waitForPendingSaves();
    assert.ok(app.controller.getStatus().warning.includes('写入或保存'));
    assert.ok(app.logs.messages.warn.length > 0);
    assert.ok(notifications > 0);
    // This would overwrite the UUID if the extension mistakenly retried generation.
    assert.equal(app.controller.prepareRequest(generation(context)).id, VALID_UUID);
    assert.equal(attempts, 1, 'existing IDs are not re-saved on every request');
    context.chatMetadata[METADATA_KEY] = undefined;
    assert.equal(app.controller.prepareRequest(generation(context)).id, VALID_UUID);
    assert.equal(attempts, 2);
    settle.resolve();
    await app.controller.waitForPendingSaves();
    assert.equal(app.controller.getStatus().warning, null);
    unsubscribe();
});

test('unexpected getContext exception is contained and leaves no partial request update', () => {
    const context = makeContext();
    let fail = false;
    const app = makeHarness({ context });
    const controller = app.controller;
    const req = generation(context);
    const before = structuredClone(req);
    // A getter that throws models a damaged/live host object. prepareRequest
    // must not propagate errors into ST's event loop or alter saved YAML.
    context.extensionSettings = new Proxy(context.extensionSettings, {
        get() { throw new Error('broken settings'); },
    });
    fail = true;
    assert.equal(controller.prepareRequest(req).changed, false);
    assert.deepEqual(req, before);
    assert.equal(fail, true);
    assert.equal(app.logs.messages.error.length, 1);
});

test('refreshing with a broken UI listener does not interrupt requests or other listeners', () => {
    const context = makeHarness().context;
    const app = makeHarness({ context });
    let other = 0;
    app.controller.subscribe(() => { throw new Error('broken panel'); });
    app.controller.subscribe(() => other++);
    assert.equal(app.controller.prepareRequest(generation(context)).changed, true);
    assert.equal(other, 1);
    assert.ok(app.logs.messages.warn.length > 0);
    assert.equal(app.controller.prepareRequest(generation(context)).id, VALID_UUID);
});

test('a native branch/checkpoint with inherited metadata gets its own ID; reloading either keeps its own ID', async () => {
    const parent = makeContext({ chatId: 'parent', metadata: { integrity: 'parent-integrity', existing: 'keep' } });
    const ids = [VALID_UUID, OTHER_UUID];
    const app = makeHarness({ context: parent, cryptoSource: { randomUUID: () => ids.shift() } });
    assert.equal(app.controller.prepareRequest(generation(parent)).id, VALID_UUID);
    assert.equal(parent.chatMetadata[METADATA_KEY], VALID_UUID);
    assert.equal(parent.chatMetadata[INTEGRITY_KEY], 'parent-integrity');
    // Public saveChat({withMetadata:{main_chat,integrity}}) merges inherited
    // metadata from the parent; the child receives a new integrity slug.
    const branch = makeContext({
        chatId: 'branch',
        metadata: { ...parent.chatMetadata, main_chat: 'parent', integrity: 'branch-integrity' },
    });
    app.switchTo(branch);
    app.controller.refresh();
    assert.equal(app.controller.getStatus().code, 'repair');
    assert.equal(app.controller.getStatus().id, null);
    assert.equal(app.controller.getStatus().canAssign, true);
    const result = app.controller.prepareRequest(generation(branch));
    assert.equal(result.id, OTHER_UUID);
    assert.equal(result.generated, true);
    assert.ok(app.logs.messages.warn.some(args => args[0].includes('branch or checkpoint')));
    assert.equal(branch.chatMetadata[METADATA_KEY], OTHER_UUID);
    assert.equal(branch.chatMetadata[INTEGRITY_KEY], 'branch-integrity');
    assert.equal(parent.chatMetadata[METADATA_KEY], VALID_UUID);
    // Parent and reloaded child reuse their own stable IDs.
    assert.equal(app.controller.prepareRequest(generation(branch)).generated, false);
    app.switchTo(parent);
    assert.equal(app.controller.prepareRequest(generation(parent)).id, VALID_UUID);
    const reloadedBranch = makeContext({
        chatId: 'branch',
        metadata: structuredClone(branch.chatMetadata),
    });
    app.switchTo(reloadedBranch);
    assert.equal(app.controller.getStatus().code, 'auto');
    assert.equal(app.controller.prepareRequest(generation(reloadedBranch)).id, OTHER_UUID);
    assert.equal(app.controller.prepareRequest(generation(reloadedBranch)).generated, false);
    assert.equal(app.controller.getStatus().id, OTHER_UUID);
    await app.controller.waitForPendingSaves();
});

test('legacy automatic metadata with no recorded integrity stays reusable; explicit Custom Headers remain untouched', () => {
    const legacy = makeContext({ metadata: { integrity: 'fresh-slug', [METADATA_KEY]: VALID_UUID } });
    const app = makeHarness({ context: legacy });
    assert.equal(app.controller.getStatus().code, 'auto');
    assert.equal(app.controller.prepareRequest(generation(legacy)).generated, false);
    assert.equal(Object.hasOwn(legacy.chatMetadata, INTEGRITY_KEY), false, 'a reused legacy ID does not rewrite metadata');
    for (const metadata of [
        { integrity: new Date().toISOString() },
        { integrity: { value: 'nested' } },
        { integrity: '' },
        { integrity: null },
        { [INTEGRITY_KEY]: '', integrity: 'fresh-slug', [METADATA_KEY]: VALID_UUID },
        { [INTEGRITY_KEY]: 42, integrity: 'fresh-slug', [METADATA_KEY]: VALID_UUID },
    ]) {
        const context = makeContext({ metadata });
        const candidate = makeHarness({ context });
        assert.equal(candidate.controller.prepareRequest(generation(context)).id, VALID_UUID, JSON.stringify(metadata));
        assert.equal(candidate.saves, 0);
    }
    const manual = makeContext({
        rawHeaders: 'CommandCode-Session-Id: chosen-by-user\n',
        metadata: { integrity: 'checkpoint', [INTEGRITY_KEY]: 'parent', [METADATA_KEY]: OTHER_UUID },
    });
    const chosen = makeHarness({ context: manual });
    const req = generation(manual);
    assert.equal(chosen.controller.prepareRequest(req).code, 'preserved-existing-header');
    assert.equal(chosen.controller.ensureCurrentSessionId().code, 'preserved-existing-header');
    assert.equal(req.custom_include_headers, manual.chatCompletionSettings.custom_include_headers);
    assert.equal(manual.chatMetadata[METADATA_KEY], OTHER_UUID);
    assert.equal(manual.saveMetadataCalls, 0);
});

test('integrity ownership reacts to in-place restoration and optional marker failure does not emit an unsaved draft', () => {
    const parent = makeContext({ metadata: { integrity: 'parent' } });
    const ids = [VALID_UUID, OTHER_UUID, VALID_UUID];
    const app = makeHarness({ context: parent, cryptoSource: { randomUUID: () => ids.shift() } });
    app.controller.prepareRequest(generation(parent));
    // Stable for all subsequent requests with the same identity.
    parent.chatMetadata.integrity = 'parent';
    assert.equal(app.controller.prepareRequest(generation(parent)).generated, false);
    parent.chatMetadata.integrity = 'new';
    assert.equal(app.controller.prepareRequest(generation(parent)).id, OTHER_UUID);
    parent.chatMetadata.integrity = 'parent';
    assert.equal(app.controller.getStatus().code, 'repair');
    assert.equal(app.controller.prepareRequest(generation(parent)).id, VALID_UUID);
    assert.equal(parent.chatMetadata[INTEGRITY_KEY], 'parent');
    // If only the optional ownership marker cannot be stored, valid ID can
    // still be used in memory. If the ID itself cannot be stored, nothing
    // is injected and no save is started.
    const context = makeContext({ metadata: { integrity: 'parent' } });
    Object.defineProperty(context.chatMetadata, INTEGRITY_KEY, {
        set() { throw new Error('optional marker not writable'); },
        configurable: true,
    });
    const guarded = makeHarness({ context });
    assert.equal(guarded.controller.prepareRequest(generation(context)).changed, true);
    assert.equal(context.chatMetadata[METADATA_KEY], VALID_UUID);
    assert.ok(guarded.logs.messages.warn.some(args => args[0].includes('branch isolation')));
    const req = generation(context);
    const before = structuredClone(req);
    Object.defineProperty(context.chatMetadata, METADATA_KEY, {
        set() { throw new Error('ID not writable'); },
        configurable: true,
    });
    assert.equal(guarded.controller.prepareRequest(req).code, 'metadata-write-failed');
    assert.deepEqual(req, before);
    assert.equal(guarded.saves, 0);
});
