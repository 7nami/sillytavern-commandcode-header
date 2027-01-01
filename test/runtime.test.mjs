import test from 'node:test';
import assert from 'node:assert/strict';
import { makeContext, makeHarness, memoryLogger } from './helpers.mjs';
import { registerRequestHandler } from '../src/runtime.js';

/** A tiny in-memory event bus with ST's await-every-listener ordering. */
function eventBus() {
    const listeners = new Map();
    return {
        on(event, listener) {
            if (!listeners.has(event)) listeners.set(event, []);
            listeners.get(event).push(listener);
        },
        makeLast(event, listener) {
            if (!listeners.has(event)) listeners.set(event, []);
            listeners.set(event, listeners.get(event).filter(fn => fn !== listener).concat(listener));
        },
        async emit(event, ...args) {
            for (const listener of [...(listeners.get(event) || [])]) {
                await listener(...args);
            }
        },
    };
}

test('request-ready event waits for a newly allocated ID save before the caller can send; reuse does not wait', async () => {
    const bus = eventBus();
    const types = { CHAT_COMPLETION_SETTINGS_READY: 'ready', CHAT_CHANGED: 'changed' };
    const context = makeContext();
    let finishSave;
    let saves = 0;
    context.saveMetadata = () => {
        saves++;
        return new Promise(resolve => { finishSave = resolve; });
    };
    const app = makeHarness({ context });
    let released = false;
    const runtimeLog = memoryLogger();
    assert.equal(registerRequestHandler({
        eventSource: bus, eventTypes: types, controller: app.controller, logger: runtimeLog,
    }), true);
    // Core handler predates the extension. Ours is makeLast, so it sees the
    // final Custom request copy; emit resolves only after our awaited save.
    // Model a host listener registered before ours that mutates the payload.
    bus.on('ready', data => { data.custom_include_headers = '# prepared by host\n' + data.custom_include_headers; });
    const req = { chat_completion_source: 'custom', custom_url: context.chatCompletionSettings.custom_url, custom_include_headers: context.chatCompletionSettings.custom_include_headers };
    const sending = bus.emit('ready', req).then(() => { released = true; return req; });
    assert.equal(saves, 1);
    assert.equal(released, false, 'do not dispatch before the save has resolved');
    finishSave();
    const sent = await sending;
    assert.equal(released, true);
    // Only the request-local header differs from saved settings, so the
    // repeat models a fresh event payload taken from ST's live settings.
    assert.equal(sent.custom_url, 'https://api.commandcode.ai/provider/v1');
    assert.equal(sent.custom_include_headers.includes('# prepared by host'), true);
    const settledReq = { ...req, custom_include_headers: context.chatCompletionSettings.custom_include_headers };
    let blocked = false;
    context.saveMetadata = () => { blocked = true; return new Promise(() => {}); };
    await bus.emit('ready', settledReq);
    assert.equal(blocked, false, 'an existing stable ID needs no save and cannot block the request');
    assert.equal(app.controller.getStatus().code, 'auto');
});

test('a rejected save resolves event dispatch, keeps the in-memory ID, and reports failure without throwing', async () => {
    const bus = eventBus();
    const types = { CHAT_COMPLETION_SETTINGS_READY: 'ready', CHAT_CHANGED: 'changed' };
    const context = makeContext();
    let saveCalls = 0;
    context.saveMetadata = () => {
        saveCalls++;
        return Promise.reject(new Error('disk unavailable'));
    };
    const app = makeHarness({ context });
    let refreshes = 0;
    app.controller.subscribe(() => refreshes++);
    registerRequestHandler({ eventSource: bus, eventTypes: types, controller: app.controller, logger: memoryLogger() });
    const req = { chat_completion_source: 'custom', custom_url: context.chatCompletionSettings.custom_url, custom_include_headers: context.chatCompletionSettings.custom_include_headers };
    await bus.emit('ready', req);
    const first = app.controller.getStatus();
    assert.equal(first.code, 'auto');
    assert.ok(first.warning.includes('未被 SillyTavern 确认'));
    assert.equal(refreshes, 2, 'panel updates after initial assignment and failed save');
    const second = { ...req, custom_include_headers: context.chatCompletionSettings.custom_include_headers };
    await bus.emit('ready', second);
    assert.equal(second.custom_include_headers.includes(first.id), true);
    assert.equal(app.controller.getStatus().id, first.id);
    assert.equal(saveCalls, 1, 'retry reuses the same ID without writing again');
});

test('chat switching only refreshes UI; unsupported events fail registration rather than guessing names', async () => {
    const bus = eventBus();
    const types = { CHAT_COMPLETION_SETTINGS_READY: 'ready', CHAT_CHANGED: 'changed' };
    const context = makeContext();
    const app = makeHarness({ context });
    let refreshes = 0;
    app.controller.subscribe(() => refreshes++);
    registerRequestHandler({ eventSource: bus, eventTypes: types, controller: app.controller, logger: memoryLogger() });
    await bus.emit('changed', 'another');
    assert.equal(refreshes, 1);
    assert.equal(context.saveMetadataCalls, 0);
    assert.equal(Object.hasOwn(context.chatMetadata, 'commandcode_header_session_id'), false);
    assert.equal(registerRequestHandler({ eventSource: bus, eventTypes: {}, controller: app.controller, logger: memoryLogger() }), false);
    const logs = memoryLogger();
    assert.equal(registerRequestHandler({ eventSource: bus, eventTypes: {}, controller: app.controller, logger: logs }), false);
    assert.equal(logs.messages.error.length, 1);
});
