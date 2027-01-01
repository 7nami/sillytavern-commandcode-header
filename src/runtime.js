/**
 * SillyTavern host wiring, kept separate from index.js so it can be tested
 * with an in-memory event source and without loading SillyTavern itself.
 */
export function registerRequestHandler({ eventSource, eventTypes, controller, logger = console }) {
    const readyEvent = eventTypes?.CHAT_COMPLETION_SETTINGS_READY;
    if (readyEvent === undefined) {
        logger.error('[CommandCodeHeader] This SillyTavern version does not expose the Chat Completion settings event.');
        return false;
    }

    // Host reference: public/lib/eventemitter.js emit() awaits each listener
    // before sendOpenAIRequest() sends its HTTP request. Awaiting only the save that
    // this request caused gives ST a chance to persist a newly assigned UUID.
    eventSource.makeLast(readyEvent, async generateData => {
        controller.prepareRequest(generateData);
        await controller.waitForPendingSaves();
    });

    if (eventTypes.CHAT_CHANGED !== undefined) {
        eventSource.on(eventTypes.CHAT_CHANGED, () => controller.refresh());
    }
    return true;
}
