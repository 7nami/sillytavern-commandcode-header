import {
    HEADER_NAME,
    addSessionHeader,
    classifyProviderUrl,
    createSessionId,
    inspectCustomHeaders,
    isValidSessionId,
} from './session.js';

export const SETTINGS_KEY = 'commandcode_header';
export const METADATA_KEY = 'commandcode_header_session_id';
export const INTEGRITY_KEY = 'commandcode_header_chat_integrity';

/**
 * All state is read from the live SillyTavern context. The generated UUID
 * belongs to the chat's metadata, not to extension-wide settings or a
 * message. No network, storage or DOM access happens here.
 */
export function createController({
    getContext,
    yamlLib,
    saveSettings = () => {},
    cryptoSource = globalThis.crypto,
    logger = console,
}) {
    const listeners = new Set();
    const pendingSaves = new Set();
    const storageFailures = new WeakSet();

    const refresh = () => {
        for (const listener of listeners) {
            try {
                listener();
            } catch (error) {
                logger.warn('[CommandCodeHeader] Could not refresh the settings panel.', error);
            }
        }
    };

    const subscribe = listener => {
        listeners.add(listener);
        return () => listeners.delete(listener);
    };

    const isEnabled = () => {
        const settings = getContext().extensionSettings?.[SETTINGS_KEY];
        return settings?.enabled !== false;
    };

    const setEnabled = enabled => {
        const context = getContext();
        const settings = context.extensionSettings;
        if (!settings || typeof settings !== 'object') {
            logger.error('[CommandCodeHeader] Extension settings are unavailable.');
            return;
        }
        // Only this extension's namespaced entry is touched.
        if (!settings[SETTINGS_KEY] || typeof settings[SETTINGS_KEY] !== 'object') {
            settings[SETTINGS_KEY] = { enabled: true };
        }
        settings[SETTINGS_KEY].enabled = Boolean(enabled);
        try {
            saveSettings();
        } catch (error) {
            logger.error('[CommandCodeHeader] Could not save the enable switch.', error);
        }
        refresh();
    };

    const currentChatId = context => {
        const id = context?.chatId;
        if ((typeof id === 'string' && id.length > 0) || (typeof id === 'number' && Number.isFinite(id))) {
            return String(id);
        }
        try {
            const fallback = context?.getCurrentChatId?.();
            if ((typeof fallback === 'string' && fallback.length > 0) || (typeof fallback === 'number' && Number.isFinite(fallback))) {
                return String(fallback);
            }
        } catch {
            // Treated as no active chat below.
        }
        return null;
    };

    const canUseChatMetadata = context => currentChatId(context) !== null
        && context?.chatMetadata !== null
        && typeof context?.chatMetadata === 'object'
        && !Array.isArray(context.chatMetadata);

    const chatIntegrity = metadata => typeof metadata.integrity === 'string' && metadata.integrity.length > 0
        ? metadata.integrity
        : null;
    // ST's native branches/checkpoints give the copied chat a new integrity
    // slug while retaining inherited metadata. A different slug means a new
    // conversation, not a reload of the one that owns the automatic ID.
    const belongsToAnotherChat = metadata => {
        const bound = metadata[INTEGRITY_KEY];
        const current = chatIntegrity(metadata);
        return current !== null && typeof bound === 'string' && bound.length > 0 && bound !== current;
    };

    const persist = (context, metadata) => {
        try {
            const saver = typeof context.saveMetadata === 'function'
                ? context.saveMetadata
                : context.saveMetadataDebounced;
            if (typeof saver !== 'function') {
                throw new Error('The host has no metadata save function.');
            }
            const result = saver.call(context);
            if (result && typeof result.then === 'function') {
                const tracked = Promise.resolve(result)
                    .then(() => {
                        if (storageFailures.has(metadata)) {
                            storageFailures.delete(metadata);
                            refresh();
                        }
                    })
                    .catch(error => {
                        storageFailures.add(metadata);
                        logger.warn('[CommandCodeHeader] The session ID is still active in memory, but SillyTavern could not save chat metadata.', error);
                        refresh();
                    })
                    .finally(() => pendingSaves.delete(tracked));
                pendingSaves.add(tracked);
            }
        } catch (error) {
            storageFailures.add(metadata);
            logger.warn('[CommandCodeHeader] The session ID is still active in memory, but SillyTavern could not save chat metadata.', error);
        }
    };

    // Select an ID without writing anything yet. In particular, a generated
    // candidate is committed only after the request header has validated.
    const selectSessionId = context => {
        if (!canUseChatMetadata(context)) {
            return null;
        }
        const metadata = context.chatMetadata;
        let id = metadata[METADATA_KEY];
        let generated = false;
        if (!isValidSessionId(id) || belongsToAnotherChat(metadata)) {
            try {
                if (belongsToAnotherChat(metadata)) {
                    logger.warn('[CommandCodeHeader] This chat has a new integrity marker (a branch or checkpoint). Assigning its own automatic session ID.');
                } else if (id !== undefined && id !== null && id !== '') {
                    logger.warn('[CommandCodeHeader] Replacing an invalid automatic session ID stored in chat metadata.');
                }
                id = createSessionId(cryptoSource);
                generated = true;
            } catch (error) {
                logger.error('[CommandCodeHeader] Could not generate a secure session ID; the request was not changed.', error);
                return null;
            }
        }
        return { id, generated };
    };

    const commitGenerated = (context, id) => {
        const metadata = context.chatMetadata;
        try {
            metadata[METADATA_KEY] = id;
            storageFailures.delete(metadata);
            if (chatIntegrity(metadata) !== null) {
                try {
                    metadata[INTEGRITY_KEY] = chatIntegrity(metadata);
                } catch (error) {
                    // The ID remains valid and stable in memory. This optional
                    // marker is only needed to recognise native chat branches.
                    logger.warn('[CommandCodeHeader] Could not record the chat connection marker for branch isolation.', error);
                }
            }
        } catch (error) {
            storageFailures.add(metadata);
            logger.error('[CommandCodeHeader] Could not store the session ID in chat metadata; the request was not changed.', error);
            return false;
        }
        persist(context, metadata);
        return true;
    };

    /**
     * Synchronous CHAT_COMPLETION_SETTINGS_READY listener. Only the newly
     * generated request object is changed. All failures are contained so
     * SillyTavern can still send its original request.
     */
    const prepareRequest = generateData => {
        const unchanged = code => ({ changed: false, code });
        try {
            if (!isEnabled()) {
                return unchanged('disabled');
            }
            if (!generateData || typeof generateData !== 'object' || generateData.chat_completion_source !== 'custom') {
                return unchanged('not-custom');
            }
            const providerUrl = classifyProviderUrl(generateData.custom_url);
            if (providerUrl.code !== 'commandcode') {
                return unchanged('other-provider');
            }
            const raw = generateData.custom_include_headers;
            const info = inspectCustomHeaders(raw, yamlLib);
            if (info.code === 'existing') {
                return { ...unchanged('preserved-existing-header'), existing: info.existing };
            }
            if (!info.injectable) {
                logger.warn('[CommandCodeHeader] Custom Headers are not an editable YAML object or sequence of objects. The request was left unchanged.');
                return unchanged(info.code === 'unsupported' ? 'unsupported-headers' : 'invalid-headers');
            }
            const context = getContext();
            if (!canUseChatMetadata(context)) {
                logger.warn('[CommandCodeHeader] No active chat metadata is available. The request was left unchanged.');
                return unchanged('no-chat');
            }
            const session = selectSessionId(context);
            if (!session) {
                return unchanged('session-id-unavailable');
            }
            const merged = addSessionHeader(raw, session.id, yamlLib);
            if (!merged.changed) {
                logger.warn(`[CommandCodeHeader] Could not safely merge Custom Headers (${merged.code}). The request was left unchanged.`);
                return unchanged(merged.code);
            }
            if (session.generated && !commitGenerated(context, session.id)) {
                return unchanged('metadata-write-failed');
            }
            generateData.custom_include_headers = merged.headers;
            // ST appends /chat/completions itself. Normalize only this request
            // copy so a harmless extra trailing slash cannot create // there.
            if (generateData.custom_url !== providerUrl.normalized) {
                generateData.custom_url = providerUrl.normalized;
            }
            if (session.generated) {
                refresh();
            }
            return { changed: true, code: 'injected', id: session.id, generated: session.generated };
        } catch (error) {
            logger.error('[CommandCodeHeader] Unexpected error while preparing headers; the request was left unchanged.', error);
            return unchanged('error');
        }
    };

    /** Explicit UI action; never allocates when an official custom header exists. */
    const ensureCurrentSessionId = () => {
        try {
            if (!isEnabled()) {
                return { code: 'disabled' };
            }
            const context = getContext();
            const raw = context.chatCompletionSettings?.custom_include_headers;
            const info = inspectCustomHeaders(raw, yamlLib);
            if (info.code === 'existing') {
                return { code: 'preserved-existing-header', existing: info.existing };
            }
            if (!info.injectable) {
                return { code: info.code === 'unsupported' ? 'unsupported-headers' : 'invalid-headers' };
            }
            const session = selectSessionId(context);
            if (!session) {
                return { code: canUseChatMetadata(context) ? 'session-id-unavailable' : 'no-chat' };
            }
            if (session.generated) {
                if (!commitGenerated(context, session.id)) {
                    return { code: 'metadata-write-failed' };
                }
                refresh();
            }
            return { code: session.generated ? 'generated' : 'existing-auto', id: session.id, generated: session.generated };
        } catch (error) {
            logger.error('[CommandCodeHeader] Unexpected error while allocating a session ID.', error);
            return { code: 'error' };
        }
    };

    /** Read-only model used to render the extension settings panel. */
    const getStatus = () => {
        const context = getContext();
        const enabled = isEnabled();
        const raw = context.chatCompletionSettings?.custom_include_headers;
        const info = inspectCustomHeaders(raw, yamlLib);
        const meta = canUseChatMetadata(context) ? context.chatMetadata : null;
        const stored = meta ? meta[METADATA_KEY] : undefined;
        const chatSelected = currentChatId(context) !== null;
        const source = context.chatCompletionSettings?.chat_completion_source;
        const url = context.chatCompletionSettings?.custom_url;
        let connection = 'unknown';
        if (source !== undefined) {
            connection = source === 'custom'
                ? (classifyProviderUrl(url).code === 'commandcode' ? 'ready' : 'wrong-url')
                : 'not-custom';
        }

        let code;
        let id = null;
        let warning = null;
        if (!enabled) {
            code = 'disabled';
        } else if (info.code === 'existing') {
            // Per the Provider docs, HTTP header names are case-insensitive.
            const valid = info.existing.length === 1
                && isValidSessionId(info.existing[0].value);
            code = valid ? 'existing-header' : 'existing-header-warning';
            if (valid) {
                id = info.existing[0].value;
            } else if (info.existing.length !== 1) {
                warning = '检测到多个名称仅大小写不同的官方会话头。本扩展不会覆盖；请在 Custom Headers 中只保留一个。';
            } else {
                warning = `Custom Headers 中的 ${HEADER_NAME} 值不符合官方要求（1–256 个可打印 ASCII 字符）。本扩展不会覆盖，请手动修正。`;
            }
        } else if (!info.injectable) {
            code = 'invalid-headers';
            warning = 'Custom Headers 不是可安全追加的 YAML 对象，或包含无法解析的内容。本扩展不会覆盖，请先在 SillyTavern 中修复。';
        } else if (!meta) {
            code = 'no-chat';
        } else if (stored !== undefined && stored !== null && stored !== '') {
            if (isValidSessionId(stored) && !belongsToAnotherChat(meta)) {
                code = 'auto';
                id = stored;
            } else if (isValidSessionId(stored)) {
                code = 'repair';
                warning = '当前聊天带有另一个聊天的自动会话 ID（例如 SillyTavern 创建的分支或检查点）。下次发送实际请求或点击下方按钮时，将为当前聊天分配独立的新 ID。';
            } else {
                code = 'repair';
                warning = '已保存的自动会话 ID 无效。下次发送实际请求时将重新生成；也可以在下方按钮手动重新分配。';
            }
        } else {
            code = 'unassigned';
        }
        if (meta && storageFailures.has(meta)) {
            const detail = code === 'auto'
                ? '当前页面内存中的自动 ID 仍会继续复用，稍后保存聊天时通常可一并保存。'
                : '如果聊天 metadata 无法写入，下一次请求会保持原样，不会发送未保存的新 ID。';
            warning = `${warning ? `${warning} ` : ''}最近一次会话 ID 写入或保存聊天存档失败或未被 SillyTavern 确认。${detail}`;
        }
        return {
            enabled,
            code,
            id,
            warning,
            connection,
            canAssign: enabled && meta !== null && info.injectable && (code === 'unassigned' || code === 'repair'),
        };
    };

    const waitForPendingSaves = async () => {
        await Promise.allSettled([...pendingSaves]);
    };

    return {
        prepareRequest,
        ensureCurrentSessionId,
        getStatus,
        isEnabled,
        setEnabled,
        subscribe,
        refresh,
        waitForPendingSaves,
    };
}
