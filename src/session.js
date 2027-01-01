/**
 * CommandCode session headers for SillyTavern's Custom Chat Completion source.
 * This module has no SillyTavern or DOM dependencies; YAML handling is injected.
 */

export const HEADER_NAME = 'CommandCode-Session-Id';

/** Only printable ASCII (0x20–0x7E), nonempty, at most 256 characters. */
const SESSION_ID = /^[\x20-\x7E]{1,256}$/;

export function isValidSessionId(value) {
    return typeof value === 'string' && SESSION_ID.test(value);
}

/**
 * Create an RFC 4122 version 4 UUID using a cryptographically secure source.
 * randomUUID is available in SillyTavern's secure browser context; the
 * getRandomValues branch also covers browsers without randomUUID.
 */
export function createSessionId(cryptoSource = globalThis.crypto) {
    if (!cryptoSource) {
        throw new Error('A cryptographically secure random source is unavailable.');
    }
    if (typeof cryptoSource.randomUUID === 'function') {
        const uuid = cryptoSource.randomUUID();
        if (typeof uuid !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uuid)) {
            throw new Error('The random source did not return a UUID v4.');
        }
        return uuid;
    }
    if (typeof cryptoSource.getRandomValues !== 'function') {
        throw new Error('A cryptographically secure random source is unavailable.');
    }
    const bytes = new Uint8Array(16);
    cryptoSource.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function isCommandCodeBaseUrl(value) {
    return typeof value === 'string' && classifyProviderUrl(value).code === 'commandcode';
}

/** Exact official Provider v1 base; tolerate only trailing slashes. */
export function classifyProviderUrl(value) {
    if (value === undefined || value === null) {
        return { code: 'missing', normalized: null };
    }
    if (typeof value !== 'string') {
        return { code: 'other', normalized: null };
    }
    if (!value.trim()) {
        return { code: 'missing', normalized: null };
    }
    let url;
    try {
        url = new URL(value.trim());
    } catch {
        return { code: 'other', normalized: null };
    }
    if (
        url.protocol === 'https:'
        && url.hostname === 'api.commandcode.ai'
        && url.port === ''
        && url.username === ''
        && url.password === ''
        && url.search === ''
        && url.hash === ''
        && /^\/provider\/v1\/*$/.test(url.pathname)
    ) {
        return { code: 'commandcode', normalized: 'https://api.commandcode.ai/provider/v1' };
    }
    return { code: 'other', normalized: null };
}

/**
 * Reproduce the part of SillyTavern's mergeObjectWithYaml that applies to
 * headers: an object is assigned directly; array elements that are objects
 * are assigned in order; scalars are ignored. We do not use a prototype-
 * polluting target: a null-prototype snapshot is only for inspection.
 */
function effectiveHeaders(value) {
    const snapshot = Object.create(null);
    if (Array.isArray(value)) {
        for (const item of value) {
            if (item && typeof item === 'object' && !Array.isArray(item)) {
                Object.assign(snapshot, item);
            }
        }
    } else if (value && typeof value === 'object') {
        Object.assign(snapshot, value);
    }
    return snapshot;
}

function isPlainRecord(value) {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return false;
    }
    const prototype = Object.getPrototypeOf(value);
    return prototype === Object.prototype || prototype === null;
}

function hasOnlyStringMappingKeys(node, yamlLib) {
    if (!node || yamlLib.isAlias?.(node)) {
        return true;
    }
    if (yamlLib.isMap?.(node)) {
        return node.items.every(pair => pair && pair.key
            && yamlLib.isScalar?.(pair.key)
            && typeof pair.key.value === 'string'
            && hasOnlyStringMappingKeys(pair.value, yamlLib));
    }
    if (yamlLib.isSeq?.(node)) {
        return node.items.every(item => hasOnlyStringMappingKeys(item, yamlLib));
    }
    return yamlLib.isScalar?.(node) === true;
}

function existingOfficialHeaders(snapshot) {
    const expected = HEADER_NAME.toLowerCase();
    return Object.keys(snapshot)
        .filter(key => key.toLowerCase() === expected)
        .map(key => ({ key, value: snapshot[key] }));
}

function sameValue(left, right, seen = new WeakMap()) {
    if (Object.is(left, right)) {
        return true;
    }
    if (left === null || right === null || typeof left !== 'object' || typeof right !== 'object') {
        return false;
    }
    if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) {
        return false;
    }
    if (seen.get(left) === right) {
        return true;
    }
    if (seen.has(left)) {
        return false;
    }
    seen.set(left, right);
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length
        && leftKeys.every(key => Object.hasOwn(right, key) && sameValue(left[key], right[key], seen));
}

function mergedHeadersText(rawHeaders, sessionId) {
    // Comments / whitespace only: append a new mapping without rewriting them.
    const prefix = rawHeaders ?? '';
    const separator = prefix === '' || /[\r\n]$/.test(prefix) ? '' : '\n';
    return `${prefix}${separator}${HEADER_NAME}: ${sessionId}\n`;
}

/**
 * Inspect the YAML without changing its text. `injectable` means that we
 * can add one mapping key without replacing anything the server would use.
 * SillyTavern uses yaml.parse and mergeObjectWithYaml; the AST checks below
 * additionally ensure that appending to an empty document produces a map.
 */
export function inspectCustomHeaders(rawHeaders, yamlLib) {
    if (rawHeaders === null || (rawHeaders !== undefined && typeof rawHeaders !== 'string')) {
        return { code: 'invalid', injectable: false, existing: [] };
    }
    if (typeof yamlLib?.parseDocument !== 'function' || typeof yamlLib?.parse !== 'function') {
        return { code: 'yaml-api-unavailable', injectable: false, existing: [] };
    }
    const raw = rawHeaders ?? '';
    let document;
    try {
        document = yamlLib.parseDocument(raw);
    } catch {
        return { code: 'invalid', injectable: false, existing: [] };
    }
    if (!document || document.errors?.length) {
        return { code: 'invalid', injectable: false, existing: [] };
    }
    if (document.contents === null) {
        try {
            const probe = yamlLib.parse(mergedHeadersText(raw, '00000000-0000-4000-8000-000000000000'));
            if (!probe || typeof probe !== 'object' || Array.isArray(probe) || probe[HEADER_NAME] !== '00000000-0000-4000-8000-000000000000') {
                return { code: 'unsupported', injectable: false, existing: [] };
            }
        } catch {
            return { code: 'unsupported', injectable: false, existing: [] };
        }
        return { code: 'empty', injectable: true, existing: [] };
    }
    // The host's JS-merge reads YAML maps as plain records, not YAML Maps.
    // Reject complex/non-string keys and unknown node types before parsing.
    if (!(yamlLib.isMap?.(document.contents) || yamlLib.isSeq?.(document.contents))
        || !hasOnlyStringMappingKeys(document.contents, yamlLib)) {
        return { code: 'unsupported', injectable: false, existing: [] };
    }
    let parsed;
    try {
        parsed = yamlLib.parse(raw);
    } catch {
        return { code: 'invalid', injectable: false, existing: [] };
    }
    if (parsed === null || parsed === undefined || typeof parsed !== 'object') {
        return { code: 'unsupported', injectable: false, existing: [] };
    }
    // The host's JS-merge reads YAML maps as plain records, not YAML Maps.
    // Reject both non-string map keys and duplicate mapping paths.
    if (!(yamlLib.isMap?.(document.contents) && isPlainRecord(parsed))
        && !(yamlLib.isSeq?.(document.contents) && Array.isArray(parsed))) {
        return { code: 'unsupported', injectable: false, existing: [] };
    }
    const snapshot = effectiveHeaders(parsed);
    const existing = existingOfficialHeaders(snapshot);
    if (existing.length) {
        return { code: 'existing', injectable: false, existing };
    }
    return { code: 'mergeable', injectable: true, existing: [] };
}

/**
 * Return request-local YAML for SillyTavern's server. Never mutate the saved
 * Custom Headers. Existing official headers, invalid YAML and unsupported
 * scalar documents are returned verbatim with `changed: false`.
 */
export function addSessionHeader(rawHeaders, sessionId, yamlLib) {
    const unchanged = code => ({ changed: false, code, headers: rawHeaders });
    if (!isValidSessionId(sessionId)) {
        return unchanged('invalid-session-id');
    }
    const info = inspectCustomHeaders(rawHeaders, yamlLib);
    if (info.code === 'existing') {
        return { ...unchanged('existing-header'), existing: info.existing };
    }
    if (!info.injectable) {
        if (info.code === 'unsupported') {
            return unchanged('unsupported-headers');
        }
        return unchanged(info.code === 'yaml-api-unavailable' ? 'yaml-api-unavailable' : 'invalid-headers');
    }

    try {
        const before = info.code === 'empty' ? null : effectiveHeaders(yamlLib.parse(rawHeaders));
        let output;
        if (info.code === 'empty') {
            output = mergedHeadersText(rawHeaders, sessionId);
        } else {
            if (typeof yamlLib.parseDocument !== 'function') {
                return unchanged('yaml-api-unavailable');
            }
            const document = yamlLib.parseDocument(rawHeaders);
            if (document.errors?.length) {
                return unchanged('invalid-headers');
            }
            if (yamlLib.isMap?.(document.contents)) {
                document.set(HEADER_NAME, sessionId);
            } else if (yamlLib.isSeq?.(document.contents)) {
                document.add(document.createNode({ [HEADER_NAME]: sessionId }));
            } else {
                return unchanged('unsupported-headers');
            }
            if (document.errors?.length) {
                return unchanged('yaml-serialization-failed');
            }
            output = document.toString();
        }

        // Verify the actual text that SillyTavern's yaml.parse will receive.
        const reparsed = yamlLib.parse(output);
        if (!reparsed || typeof reparsed !== 'object') {
            return unchanged('yaml-verification-failed');
        }
        const snapshot = effectiveHeaders(reparsed);
        const official = existingOfficialHeaders(snapshot);
        if (official.length !== 1 || official[0].key !== HEADER_NAME || official[0].value !== sessionId) {
            return unchanged('yaml-verification-failed');
        }
        if (before) {
            // Adding the session key must not change any pre-existing header.
            const remaining = Object.assign(Object.create(null), snapshot);
            delete remaining[HEADER_NAME];
            if (!sameValue(before, remaining)) {
                return unchanged('yaml-verification-failed');
            }
        }
        return { changed: true, code: 'injected', headers: output };
    } catch {
        return unchanged('invalid-headers');
    }
}
