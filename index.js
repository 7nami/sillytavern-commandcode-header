/**
 * SillyTavern entry point. Derived from sillytavern-opencode-header v2.0.0
 * (dakkidaze), rewritten for CommandCode on 2026-12-23. See README.md.
 */
import { eventSource, event_types, saveSettingsDebounced } from '../../../../script.js';
import { extension_settings, getContext } from '../../../extensions.js';
import { yaml } from '../../../../lib.js';
import { createController, SETTINGS_KEY } from './src/controller.js';
import { registerRequestHandler } from './src/runtime.js';
import { mountPanel } from './src/view.js';

if (!extension_settings[SETTINGS_KEY] || typeof extension_settings[SETTINGS_KEY] !== 'object') {
    extension_settings[SETTINGS_KEY] = { enabled: true };
}

const controller = createController({
    getContext,
    yamlLib: yaml,
    saveSettings: saveSettingsDebounced,
});

function init() {
    try {
        // Register request handling even if the host cannot display settings.
        if (!registerRequestHandler({ eventSource, eventTypes: event_types, controller })) {
            return;
        }

        const host = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
        if (!host) {
            console.error('[CommandCodeHeader] Extension settings container is missing; header injection is active without a panel.');
        } else {
            mountPanel(host, controller);
        }
        console.log('[CommandCodeHeader] loaded.');
    } catch (error) {
        console.error('[CommandCodeHeader] Failed to initialise.', error);
    }
}

jQuery(init);
