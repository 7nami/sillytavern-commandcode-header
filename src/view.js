const TEMPLATE = `
<div class="commandcode-header-title">
    <i class="fa-solid fa-plug" aria-hidden="true"></i>
    <span>CommandCode Session Header</span>
</div>
<label class="commandcode-header-toggle" for="commandcode_header_enabled">
    <input id="commandcode_header_enabled" type="checkbox">
    <span>为 CommandCode Provider 自动添加官方会话头</span>
</label>
<p class="commandcode-header-hint">
    仅作用于 Chat Completion → Custom (OpenAI-compatible)。每个聊天首次实际请求时分配一个 UUID，并随该聊天复用。不会发送旧的 OpenCode 请求头或伪装 User-Agent。
</p>
<div class="commandcode-header-status" data-tone="info">
    <div class="commandcode-header-status-line">
        <span class="commandcode-header-source" id="commandcode_header_source"></span>
        <code class="commandcode-header-id" id="commandcode_header_id" hidden></code>
    </div>
    <p class="commandcode-header-warning" id="commandcode_header_warning" role="alert" hidden></p>
</div>
<p class="commandcode-header-connection" id="commandcode_header_connection"></p>
<button id="commandcode_header_assign" type="button" class="menu_button">
    <i class="fa-solid fa-fingerprint" aria-hidden="true"></i>
    <span>查看 / 分配当前聊天的 ID</span>
</button>
<p class="commandcode-header-hint">
    Custom Headers 中已有的官方会话头原样优先，本扩展不会覆盖或删除它。关闭开关只会停用自动注入，不改动已保存的请求头。
</p>
`;

const STATUS_TEXT = {
    disabled: '已关闭自动注入；SillyTavern 原有请求头不受影响。',
    'existing-header': 'Custom Headers（已有官方会话头，手动配置优先）',
    'existing-header-warning': 'Custom Headers（已有官方会话头，但需要检查；本扩展不会覆盖）',
    'invalid-headers': '无法安全追加（请先修复 Custom Headers；本扩展不会覆盖）',
    'no-chat': '请先选择或新建一个聊天。',
    auto: '自动会话 ID（保存在当前聊天的 metadata 中）',
    repair: '待重新分配（已保存的自动 ID 无效，或这个聊天继承了另一个聊天的 ID）',
    unassigned: '尚未分配；首次实际请求时自动生成，不会在切换聊天时预生成。',
};

const CONNECTION_TEXT = {
    ready: '连接检查：当前 Custom 地址是 CommandCode 官方 Provider v1 基础地址。',
    'wrong-url': '连接检查：当前地址不是 CommandCode 官方 Provider v1 基础地址；本扩展不会向其他服务注入会话头。',
    'not-custom': '连接检查：当前不是 Custom Chat Completion 来源；本扩展不会注入。',
    unknown: '连接检查：无法读取当前 Chat Completion 配置。',
};

/** DOM-only view. User-controlled header text is only written with textContent. */
export function mountPanel(host, controller, documentObject = globalThis.document) {
    if (!host || !documentObject) {
        return null;
    }
    if (host.querySelector('#commandcode_header_settings')) {
        return null;
    }
    const root = documentObject.createElement('div');
    root.id = 'commandcode_header_settings';
    root.className = 'commandcode-header-settings';
    root.innerHTML = TEMPLATE;
    host.append(root);

    const byId = id => root.querySelector(`#${id}`);
    const enabled = byId('commandcode_header_enabled');
    const source = byId('commandcode_header_source');
    const idElement = byId('commandcode_header_id');
    const warning = byId('commandcode_header_warning');
    const connection = byId('commandcode_header_connection');
    const assign = byId('commandcode_header_assign');
    const status = root.querySelector('.commandcode-header-status');

    const render = () => {
        const current = controller.getStatus();
        enabled.checked = current.enabled;
        source.textContent = STATUS_TEXT[current.code] ?? STATUS_TEXT['invalid-headers'];
        idElement.hidden = !current.id;
        idElement.textContent = current.id ?? '';
        warning.hidden = !current.warning;
        warning.textContent = current.warning ?? '';
        status.dataset.tone = current.warning ? 'warning' : 'info';
        connection.textContent = CONNECTION_TEXT[current.connection] ?? CONNECTION_TEXT.unknown;
        connection.dataset.tone = current.connection === 'ready' ? 'ok' : 'warning';
        assign.disabled = !current.canAssign;
    };

    enabled.addEventListener('change', () => {
        controller.setEnabled(enabled.checked);
        render();
    });
    assign.addEventListener('click', () => {
        controller.ensureCurrentSessionId();
        render();
    });
    const unsubscribe = controller.subscribe(render);
    render();
    return unsubscribe;
}
