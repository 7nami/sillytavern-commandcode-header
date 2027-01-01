import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { yaml, BASE, VALID_UUID, OTHER_UUID } from './helpers.mjs';
import {
    HEADER_NAME,
    addSessionHeader,
    classifyProviderUrl,
    createSessionId,
    inspectCustomHeaders,
    isValidSessionId,
} from '../src/session.js';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

test('session IDs accept exactly the documented printable ASCII range', () => {
    const printable = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
    assert.equal(printable.length, 95);
    assert.equal(isValidSessionId(printable), true);
    assert.equal((printable.repeat(2) + printable.slice(0, 66)).length, 256);
    assert.equal(isValidSessionId(printable.repeat(2) + printable.slice(0, 66)), true);
    assert.equal(isValidSessionId('x'.repeat(256)), true);
    assert.equal(isValidSessionId('x'.repeat(257)), false);
    assert.equal(isValidSessionId(''), false);
    for (const forbidden of ['x\n', 'x\r', 'x\t', 'x\u0000', 'x\u007f', '会话', '\u00a0', '😀']) {
        assert.equal(isValidSessionId(forbidden), false, JSON.stringify(forbidden));
    }
    for (const nonString of [undefined, null, 42, {}, [], true, new String('abc')]) {
        assert.equal(isValidSessionId(nonString), false);
    }
});

test('generated IDs are RFC 4122 version 4 UUIDs via either secure browser API', () => {
    assert.match(createSessionId(webcrypto), UUID_V4);
    assert.match(createSessionId({ randomUUID: () => VALID_UUID }), UUID_V4);
    const fallback = createSessionId({ getRandomValues: bytes => bytes.fill(0xff) });
    assert.equal(fallback, 'ffffffff-ffff-4fff-bfff-ffffffffffff');
    assert.match(createSessionId(undefined), UUID_V4, 'undefined uses the default browser crypto');
    for (const missing of [null, {}, { getRandomValues: 1 }]) {
        assert.throws(() => createSessionId(missing), /random source is unavailable/);
    }
    assert.throws(() => createSessionId({ randomUUID: () => 'not-a-uuid' }), /did not return a UUID v4/);
});

test('only the documented HTTPS Provider base is eligible for injection', () => {
    for (const value of [BASE, `${BASE}/`, `${BASE}///`, `  ${BASE}  `, 'https://API.COMMANDCODE.AI/provider/v1/']) {
        assert.deepEqual(classifyProviderUrl(value), { code: 'commandcode', normalized: BASE }, value);
    }
    for (const value of [
        {}, [], true, 'not a url',
        'http://api.commandcode.ai/provider/v1',
        'https://api.commandcode.ai.evil.test/provider/v1',
        'https://evil.test/api.commandcode.ai/provider/v1',
        'https://api.commandcode.ai@evil.test/provider/v1',
        'https://user:pass@api.commandcode.ai/provider/v1',
        'https://api.commandcode.ai:1234/provider/v1',
        'https://api.commandcode.ai/provider/v1?key=abc',
        'https://api.commandcode.ai/provider/v1#fragment',
        `${BASE}/chat/completions`, `${BASE}/models`, 'https://api.commandcode.ai/provider',
        'https://api.commandcode.ai/provider/v2', 'https://commandcode.ai/provider/v1',
    ]) {
        assert.equal(classifyProviderUrl(value).code, 'other', String(value));
    }
    for (const missing of ['', '   ', undefined, null]) {
        assert.equal(classifyProviderUrl(missing).code, 'missing');
    }
});

test('blank / comments-only headers accept a fresh session header without losing comments', () => {
    for (const raw of ['', undefined, '   ', '\n\n', '# keep this\n', '  # keep this']) {
        const result = addSessionHeader(raw, VALID_UUID, yaml);
        assert.equal(result.changed, true, JSON.stringify(raw));
        assert.equal(yaml.parse(result.headers)[HEADER_NAME], VALID_UUID);
        if (typeof raw === 'string' && raw.includes('# keep this')) {
            assert.ok(result.headers.includes('# keep this'));
        }
    }
});

test('ordinary block, quoted, flow YAML and sequences retain pre-existing values', () => {
    const cases = [
        'Authorization: "Bearer existing-token"\nX-Static: "1"\nX-Bool: false\nX-Null: ~\n',
        '# keep header comment\n{ Authorization: "Custom abc", x-test: true, X-Num: 4 }\n',
        '- Authorization: Bearer first\n- X-Unrelated: two\n',
        '[{ Authorization: "Bearer array" }, "ignored scalar", null, [1, 2], { X-Other: 8 }]\n',
        'defaults: &defaults\n  X-From-Alias: kept\n<<: *defaults\nX-Own: value\n',
        'X-Equals: "a = b"\nX-Colons: "Bearer some:token"\nX-Empty: ""\n',
    ];
    for (const raw of cases) {
        const before = yaml.parse(raw);
        const result = addSessionHeader(raw, VALID_UUID, yaml);
        assert.equal(result.changed, true, raw);
        const after = yaml.parse(result.headers);
        assert.equal(result.headers.includes('keep header comment'), raw.includes('keep header comment'));
        if (Array.isArray(before)) {
            const added = after.pop();
            assert.deepEqual(added, { [HEADER_NAME]: VALID_UUID });
            assert.deepEqual(after, before);
        } else {
            assert.deepEqual(after, { ...before, [HEADER_NAME]: VALID_UUID });
        }
    }
});

test('all printable ASCII session IDs survive YAML serialization as the exact string', () => {
    const samples = [
        VALID_UUID,
        ' space at both ends ',
        ' leading',
        'trailing ',
        'a: b # not a comment',
        '"double" and \'single\'',
        '{}[]&*!|>%@`',
        'true',
        'null',
        '~',
        '12345',
        '0x100',
        '\\backslash',
        'x'.repeat(256),
    ];
    for (const id of samples) {
        const result = addSessionHeader('X-Keep: old\n', id, yaml);
        assert.equal(result.changed, true);
        const parsed = yaml.parse(result.headers);
        assert.equal(parsed[HEADER_NAME], id);
        assert.equal(parsed['X-Keep'], 'old');
    }
});

test('existing official headers are preserved with original case, value, and YAML text', () => {
    const cases = [
        [`${HEADER_NAME}: manually-chosen\nX-Keep: one\n`, 'manually-chosen'],
        ['- Authorization: Bearer old\n- commandcode-session-id: lowercase-manual\n', 'lowercase-manual'],
        [`{ "${HEADER_NAME}": "${OTHER_UUID}", X-Bool: true }\n`, OTHER_UUID],
        [`${HEADER_NAME}: " leading and trailing "\n`, ' leading and trailing '],
        [`${HEADER_NAME}: 123\n`, 123],
    ];
    for (const [raw, retained] of cases) {
        const info = inspectCustomHeaders(raw, yaml);
        assert.equal(info.code, 'existing');
        assert.equal(info.injectable, false);
        const result = addSessionHeader(raw, VALID_UUID, yaml);
        assert.equal(result.changed, false);
        assert.equal(result.headers, raw);
        const parsed = yaml.parse(raw);
        const entries = Object.entries(Array.isArray(parsed) ? Object.assign({}, ...parsed) : parsed);
        assert.equal(entries.find(([key]) => key.toLowerCase() === HEADER_NAME.toLowerCase())[1], retained);
    }
});

test('invalid, scalar, unsupported, ambiguous duplicate and unmergeable YAML is never overwritten', () => {
    for (const raw of [
        'headers: [unterminated',
        'x: [unterminated\n',
        `${HEADER_NAME}: first\n${HEADER_NAME}: second\n`,
        `${HEADER_NAME}: first\ncommandcode-session-id: second\n`,
        'just-a-scalar',
        '42\n',
        'true\n',
        '{ unclosed',
        '\u0000',
        '...\n',
        '---\n',
        '? [a, b]\n: non-string-key-map\n',
    ]) {
        const info = inspectCustomHeaders(raw, yaml);
        assert.equal(info.injectable, false, raw);
        const result = addSessionHeader(raw, VALID_UUID, yaml);
        assert.equal(result.changed, false, raw);
        assert.equal(result.headers, raw);
    }
    for (const value of [null, 3, {}, [], true]) {
        assert.equal(inspectCustomHeaders(value, yaml).injectable, false);
        assert.equal(addSessionHeader(value, VALID_UUID, yaml).changed, false);
        assert.equal(addSessionHeader(value, VALID_UUID, yaml).headers, value);
    }
});

test('an invalid session candidate leaves raw headers unchanged', () => {
    const raw = 'X-Keep: original\n';
    for (const candidate of ['', 'line\n', '会话', 'x'.repeat(257), undefined, 123]) {
        const result = addSessionHeader(raw, candidate, yaml);
        assert.equal(result.changed, false);
        assert.equal(result.code, 'invalid-session-id');
        assert.equal(result.headers, raw);
    }
});

test('missing or defective YAML APIs fail closed without writing', () => {
    assert.equal(inspectCustomHeaders('X-A: one\n', {}).code, 'yaml-api-unavailable');
    assert.deepEqual(addSessionHeader('X-A: one\n', VALID_UUID, {}), {
        changed: false, code: 'yaml-api-unavailable', headers: 'X-A: one\n',
    });
    const parseThrows = { parse: () => { throw new Error('boom'); }, parseDocument: yaml.parseDocument };
    assert.equal(addSessionHeader('X-A: one\n', VALID_UUID, parseThrows).changed, false);
    const parseDocumentThrows = { parse: yaml.parse, parseDocument: () => { throw new Error('boom'); } };
    assert.equal(addSessionHeader('X-A: one\n', VALID_UUID, parseDocumentThrows).changed, false);
});
