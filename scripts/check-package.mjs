/**
 * Offline packaging and dependency checks. This NEVER loads or connects to
 * SillyTavern. It checks the flattened extension zip under the same nesting
 * as ST's third-party extension route (/scripts/extensions/third-party/<dir>).
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
const packageJson = JSON.parse(read('package.json'));
const lock = JSON.parse(read('package-lock.json'));
const upstreamLicense = createHash('sha256').update(read('LICENSE')).digest('hex');
assert.equal(manifest.js, 'index.js');
assert.equal(manifest.css, 'style.css');
assert.equal(manifest.display_name, 'CommandCode Session Header');
assert.deepEqual(manifest.requires, []);
assert.deepEqual(manifest.optional, []);
assert.equal(manifest.version, packageJson.version);
assert.equal(packageJson.private, true);
assert.equal(packageJson.dependencies, undefined, 'no npm dependency is required by the browser extension');
assert.deepEqual(packageJson.devDependencies, { yaml: '2.8.3' });
assert.equal(lock.packages['node_modules/yaml'].dev, true);
assert.equal(upstreamLicense, '8486a10c4393cee1c25392769ddd3b2d6c242d6ec7928e1414efff7dfb2f07ef');

const entries = [
    '.gitignore',
    'LICENSE',
    'README.md',
    'index.js',
    'manifest.json',
    'package-lock.json',
    'package.json',
    'scripts/check-package.mjs',
    'src/controller.js',
    'src/runtime.js',
    'src/session.js',
    'src/view.js',
    'style.css',
    'test/controller.test.mjs',
    'test/helpers.mjs',
    'test/runtime.test.mjs',
    'test/session.test.mjs',
];
const entryPaths = new Set();
for (const entry of entries) {
    const fileName = path.join(root, entry);
    assert.equal(fs.statSync(fileName).isFile(), true, entry);
    entryPaths.add(path.relative(root, fileName).split(path.sep).join('/'));
}

// Resolve ST-relative module imports statically, without reading or loading
// the host itself. ST serves installed extension scripts at this route even
// when their files live in the current user's data/<user>/extensions folder.
const route = '/scripts/extensions/third-party/sillytavern-commandcode-header';
const resolveHost = relative => new URL(relative, `https://st.invalid${route}/index.js`).pathname;
const visited = new Set();
function checkModule(fileName) {
    assert.equal(entryPaths.has(fileName), true, `extension import must be shipped: ${fileName}`);
    if (visited.has(fileName)) return;
    visited.add(fileName);
    const js = read(fileName);
    const imports = [...js.matchAll(/^\s*import\s+([\s\S]+?)\s+from\s+['"]([^'"]+)['"];?\s*$/gm)];
    assert.equal((js.match(/^\s*import\s/gmu) || []).length, imports.length, `unsupported import style: ${fileName}`);
    for (const [statement, importsFrom] of imports.map(m => [m[0], m[2]])) {
        assert.equal(/^\.\.?\//.test(importsFrom), true, `avoid bare/dynamic dependency imports: ${statement}`);
        if (importsFrom.startsWith('./') || importsFrom.startsWith('../')) {
            // Host singletons are imported only by the entry and only via
            // the exact public module routes. Everything else is source-relative.
            const hostImports = ['../../../../script.js', '../../../extensions.js', '../../../../lib.js'];
            if (fileName !== 'index.js' || !hostImports.includes(importsFrom)) {
                assert.equal(importsFrom.startsWith('./'), true, `relative within shipped source: ${statement}`);
                checkModule(path.posix.normalize(path.posix.join(path.posix.dirname(fileName), importsFrom)).replace(/^\//, ''));
                continue;
            }
            const routeHref = resolveHost(importsFrom);
            const expected = {
                '../../../../script.js': ['/script.js', 'public/script.js', ['eventSource', 'event_types', 'saveSettingsDebounced']],
                '../../../extensions.js': ['/scripts/extensions.js', 'public/scripts/extensions.js', ['extension_settings', 'getContext']],
                '../../../../lib.js': ['/lib.js', 'public/lib.js', ['yaml']],
            }[importsFrom];
            assert.ok(expected, `unexpected host import: ${statement}`);
            assert.equal(routeHref, expected[0], `host module URL: ${statement}`);
            const hostRoot = process.env.ST_REFERENCE_ROOT;
            if (hostRoot) {
                const hostFile = path.join(hostRoot, expected[1]);
                const js = fs.readFileSync(hostFile, 'utf8');
                const directExports = [...js.matchAll(/export\s*\{([^}]+)\}/gm)]
                    .flatMap(match => match[1].split(',').map(name => name.trim().split(/\s+as\s+/).at(-1)));
                for (const name of expected[2]) {
                    const exportRegex = importsFrom === '../../../../lib.js'
                        ? /^\s+yaml,\s*$/mu
                        : new RegExp(`export\\s+(?:const|let|var|(?:async\\s+)?function|class)\\s+${name}\\b`);
                    assert.ok(exportRegex.test(js) || directExports.includes(name), `host export: ${name}`);
                }
            }
        } else {
            assert.equal(importsFrom, 'yaml', 'only the dev/test dependency may be imported by name');
        }
    }
    // No side-loaded scripts, network requests, eval, or hidden dynamic imports.
    assert.equal(/\b(fetch|XMLHttpRequest|WebSocket|eval|Function)\s*\(/.test(js), false, `unexpected executable side path: ${fileName}`);
}
checkModule('index.js');
for (const entry of entries.filter(f => f.endsWith('.js'))) checkModule(entry);

// Parse browser sources without running them (syntax only).
for (const entry of entries.filter(f => f.endsWith('.js'))) {
    execFileSync(process.execPath, ['--check', path.join(root, entry)], { stdio: 'pipe' });
}
const css = read('style.css');
assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length);
const view = read('src/view.js');
const staticTemplateAssignment = 'root.innerHTML = TEMPLATE;';
assert.equal(view.split(staticTemplateAssignment).length, 2, 'exactly one static template assignment');
assert.equal(/\.(innerHTML|outerHTML)\s*=/.test(view.split(staticTemplateAssignment).join('')), false, 'runtime UI never interpolates variable HTML');
assert.equal(/\b(eval|Function|import|src)\s*\(/.test(view), false);
const panelIds = [...view.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
assert.equal(new Set(panelIds).size, panelIds.length);
assert.ok(panelIds.every(id => id.startsWith('commandcode_header_')));

// A separately built archive, when supplied, is unpacked only into a fresh
// temporary directory for byte-for-byte verification. This script creates or
// changes no project files or reference ST files.
if (process.env.COMMANDCODE_ZIP) {
    const zipPath = path.resolve(process.env.COMMANDCODE_ZIP);
    const zipEntries = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).trim().split('\n').sort();
    assert.deepEqual(zipEntries, entries.map(entry => `sillytavern-commandcode-header/${entry}`).sort());
    const extract = fs.mkdtempSync(path.join(os.tmpdir(), 'commandcode-header-package-check-'));
    try {
        execFileSync('unzip', ['-q', zipPath, '-d', extract]);
        for (const entry of entries) {
            assert.equal(fs.readFileSync(path.join(extract, 'sillytavern-commandcode-header', entry), 'utf8'), read(entry), entry);
        }
    } finally {
        fs.rmSync(extract, { recursive: true, force: true });
    }
}

assert.equal(typeof parseYaml('X-Test: ok\n')['X-Test'], 'string');
console.log(`Package checks passed: ${entries.length} delivered files, all host module imports verified statically.`);
