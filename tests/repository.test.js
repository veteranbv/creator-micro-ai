'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const root=path.join(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
test('actions are SHA-pinned',()=>{
 for(const name of fs.readdirSync(path.join(root,'.github/workflows'))){
  const yaml=read('.github/workflows/'+name);
  for(const match of yaml.matchAll(/uses:\s*([^\s#]+)/g))assert.match(match[1],/@[0-9a-f]{40}$/);
 }
});
test('trusted review gate runs the default-branch evaluator with a read-only token',()=>{
 const gate=read('.github/workflows/review-gate-trusted.yml');
 assert.match(gate,/^on:\n(?:  #[^\n]*\n)*  pull_request_target:  # zizmor: ignore\[dangerous-triggers\]\n    types: \[opened, synchronize\]\n\n/m);
 assert.match(gate,/^permissions: \{\}\n/m);
 assert.match(gate,/^jobs:\n  review-gate:\n/m);
 assert.match(gate,/timeout-minutes: 5\n/);
 assert.equal([...gate.matchAll(/uses:\s*actions\/checkout@/g)].length,1);
 assert.match(gate,/ref: \$\{\{ github\.sha \}\}\n\s+path: trusted\n\s+persist-credentials: false\n/);
 assert.match(gate,/sparse-checkout: \|\n\s+\.github\/scripts\/review_qualification\.py\n\s+\.github\/scripts\/review_contract\.py\n/);
 assert.doesNotMatch(gate,/pull_request\.(?:head|base)\.(?:sha|ref)\s*\}\}\n\s+path:/);
 assert.doesNotMatch(gate,/: write\b/);
 assert.match(gate,/python3 -I "\$script"/);
 assert.ok(!fs.existsSync(path.join(root,'.github/workflows/review-gate.yml')),'legacy pull_request gate');
 for(const legacy of ['review_gate.py','test_review_gate.py'])assert.ok(!fs.existsSync(path.join(root,'.github/scripts',legacy)),legacy);
});
test('docs-only and workflow-only pull requests run these tests',()=>{
 const job=read('.github/workflows/ci.yml').split(/^  content-safety:\n/m)[1].split(/^  \S/m)[0];
 assert.match(job,/^        run: node --test tests\/\*\.test\.js$/m);
 assert.match(job,/^          fetch-depth: 0$/m);
 assert.doesNotMatch(job,/^ *(?:- )?(?:if|needs|continue-on-error):/m);
});
test('review retrigger admits only the Codex bot and never checks out code',()=>{
 const retrigger=read('.github/workflows/review-gate-retrigger.yml');
 assert.doesNotMatch(retrigger,/uses:\s*actions\/checkout/);
 const logins=[...retrigger.matchAll(/user\.login == '([^']+)'/g)].map(m=>m[1]);
 assert.deepEqual(logins,['chatgpt-codex-connector[bot]']);
 assert.equal([...retrigger.matchAll(/user\.type == 'Bot'/g)].length,1);
 assert.match(retrigger,/^on:\n(?:  #[^\n]*\n)*  issue_comment:/m);
 assert.doesNotMatch(retrigger,/^  pull_request_review:/m);
 assert.match(retrigger,/select\(\.name == "review-gate"\)/);
});
test('published Markdown links resolve within this repository',()=>{
 const files=fs.readdirSync(root).filter(n=>n.endsWith('.md')).concat(fs.readdirSync(path.join(root,'docs')).filter(n=>n.endsWith('.md')).map(n=>'docs/'+n));
 for(const file of files)for(const m of read(file).matchAll(/\]\(([^)]+)\)/g)){
  if(/^(https?:|#)/.test(m[1]))continue;
  assert.ok(fs.existsSync(path.resolve(root,path.dirname(file),m[1].split('#')[0])),`${file}: broken ${m[1]}`);
 }
});
test('source-equivalent acceptance checkpoints are reachable from this branch',()=>{
 const checkpoints=[...read('docs/verification.md').matchAll(/reachable source-equivalent revision(?: after icon-metadata cleanup)? is `([a-f0-9]{40})`/g)];
 assert.equal(checkpoints.length,2,'Document both acceptance checkpoints');
 for(const [,revision] of checkpoints)
  assert.doesNotThrow(()=>execFileSync('/usr/bin/git',['--no-replace-objects','merge-base','--is-ancestor',revision,'HEAD'],{cwd:root,stdio:'pipe'}),`Unreachable acceptance checkpoint: ${revision}`);
});
test('layout documents all physical positions without capturing input',()=>{
 const html=read('docs/layout.html');
 assert.match(html,/const controls=/);
 assert.match(html,/Copy response/);assert.match(html,/Select all/);assert.match(html,/Control\+Shift\+D/);
 assert.doesNotMatch(html,/fetch\(|localStorage|navigator\.clipboard|WebSocket/);
});
test('README opens the hosted layout instead of HTML source',()=>{
 assert.match(read('README.md'),/\[interactive side-by-side layout\]\(https:\/\/veteranbv\.github\.io\/creator-micro-ai\/\)/);
 assert.ok(fs.existsSync(path.join(root,'docs/.nojekyll')));
 assert.match(read('docs/index.html'),/url=layout\.html/);
 assert.match(read('docs/index.html'),/href="layout\.html"/);
 assert.match(read('docs/layout.html'),/href="https:\/\/github\.com\/veteranbv\/creator-micro-ai\/blob\/main\/docs\/gotchas\.md"/);
});
test('user documentation names only the supported Control shortcuts',()=>{
 const supported=new Set(['Control+1','Control+3','Control+Shift+D','Control+Shift+M']);
 for(const file of ['README.md','docs/setup.md','docs/gotchas.md','docs/layout.html','docs/verification.md']){
  for(const [shortcut] of read(file).matchAll(/Control\+(?:Shift\+)?[A-Z0-9]\b/g))
   assert.ok(supported.has(shortcut),`${file}: shortcut needs an implemented control`);
 }
});

test('dictation documentation describes a tool-independent toggle contract',()=>{
 assert.match(read('README.md'),/not a universal standard/);
 assert.match(read('README.md'),/Superwhisper is my choice/);
 assert.match(read('docs/setup.md'),/preferred dictation tool's global start\/stop shortcut/);
 assert.match(read('docs/setup.md'),/not a required dependency/);
 assert.match(read('docs/layout.html'),/configure your dictation tool/i);
 assert.doesNotMatch(read('README.md'),/wide key toggles Superwhisper/);
});

test('app opening cannot activate before the stale-generation guard',()=>{
 const source=read('helper/Sources/main.swift');
 assert.match(source,/configuration\.activates = false/);
 assert.doesNotMatch(source,/configuration\.activates = true/);
 assert.match(source,/guard generation == activationGeneration else \{ return \}\s+app\.activate/);
});

test('every selector uses complete traversal and guards read failures before pressing',()=>{
 const source=read('helper/Sources/ControllerActions.swift');
 assert.match(source,/ControllerTargetPolicy\.completeDescendants\(root, limit: limit, children: children\)/);
 assert.match(source,/guard let all = reads\.descendants\(window\) else/);
 assert.match(source,/if reads\.complete, let target, press\(target, app: app, window: window\)/);
 assert.match(source,/else if reads\.complete && attempts > 1/);
 assert.doesNotMatch(source,/\?\? \[\]/);
});

test('approval discovery preserves predicate read failures until selection finishes',()=>{
 const source=read('helper/Sources/ControllerActions.swift');
 const approval=source.slice(source.indexOf('private func approvalTarget'));
 assert.match(approval,/guard reads\.complete else \{ return nil \}/);
 assert.match(approval,/return reads\.complete \? target : nil/);
 const workspace=read('helper/Sources/main.swift').split('private func workspaceControls')[1].split('private func detectMode')[0];
 assert.match(workspace,/ControllerTargetPolicy\.childValues\(status: status, values: raw as\? \[AXUIElement\]\)/);
 assert.doesNotMatch(workspace,/\?\? \[\]/);
});

test('delayed approval stays bound to the original window and control',()=>{
 const source=read('helper/Sources/ControllerActions.swift');
 const receive=source.slice(source.indexOf('private func receive'),source.indexOf('private func value'));
 assert.ok(receive.indexOf('let window = focusedWindow(app)') < receive.indexOf('DispatchQueue.main.asyncAfter'));
 assert.ok(receive.indexOf('let originalTarget =') < receive.indexOf('DispatchQueue.main.asyncAfter'));
 assert.match(receive,/CFEqual\(currentWindow, window\)/);
 assert.match(receive,/CFEqual\(originalTarget, currentTarget\)/);
 assert.match(receive,/approval && originalTarget == nil/);
 const press=source.slice(source.indexOf('private func press'),source.indexOf('private func parent'));
 assert.ok(press.indexOf('CFEqual(currentWindow, window)') < press.indexOf('AXUIElementPerformAction'));
});

test('fixed app shortcuts return before any conversation traversal',()=>{
 const source=read('helper/Sources/ControllerActions.swift').split('private func perform')[1];
 const traversal=source.indexOf('let reads = ControllerAccessibility()');
 const shortcut=source.slice(0,traversal);
 assert.match(shortcut,/ControllerTargetPolicy\.fixedShortcut\(actionID: id, bundleID: bundleID\)/);
 assert.match(shortcut,/CFEqual\(currentWindow, window\)/);
 assert.match(shortcut,/frontmostApplication\?\.processIdentifier == app\.processIdentifier/);
 assert.match(shortcut,/postToPid\(app\.processIdentifier\)/);
 assert.match(shortcut,/if antigravity \{/);
 assert.match(shortcut,/return\s+\}/);
 assert.doesNotMatch(shortcut,/descendants\(/);
});

test('helper enforces single instance, screen-lock pause and sleep/wake recovery',()=>{
 const mainSource=read('helper/Sources/main.swift');
 assert.match(mainSource,/exitIfAlreadyRunning\(\)/);
 assert.match(mainSource,/com\.apple\.screenIsLocked/);
 assert.match(mainSource,/com\.apple\.screenIsUnlocked/);
 assert.match(mainSource,/didActivateApplicationNotification/);
 const bridgeSource=read('helper/Sources/DeviceBridge.swift');
 assert.match(bridgeSource,/willSleepNotification/);
 assert.match(bridgeSource,/didWakeNotification/);
 assert.match(bridgeSource,/bridge\.pauseForSleep\(\)/);
 assert.match(bridgeSource,/bridge\.resumeAfterWake\(shouldRestart:/);
});

test('vendor children get one environment allowlist, not the parent shell',()=>{
 const allowlist=read('helper/Sources/VendorChild.swift');
 const keys=[...allowlist.matchAll(/"([A-Z_]+)":/g)].map(match=>match[1]).sort();
 assert.deepEqual(keys,['ELECTRON_RUN_AS_NODE','HOME','PATH','TMPDIR']);
 assert.match(allowlist,/PATH": "\/usr\/bin:\/bin:\/usr\/sbin:\/sbin"/);
 for(const file of ['helper/Sources/DeviceBridge.swift','helper/Sources/SetupDeviceOperation.swift']){
  const source=read(file);
  assert.ok(source.includes('task.environment = VendorChild.environment()'),`${file}: call VendorChild.environment()`);
  assert.ok(!/task\.environment = \[/.test(source),`${file}: do not inline a child environment`);
 }
 const shell=read('scripts/device.sh');
 const lines=shell.split('\n');
 const execAt=lines.findIndex(line=>line.startsWith('exec '));
 assert.equal(lines[execAt],'exec /usr/bin/env -i '+String.fromCharCode(92),'scripts/device.sh: start from env -i, not the parent shell');
 const assigned=lines.slice(execAt+1).map(line=>line.trim().split('=')[0]).filter(key=>/^[A-Z_]+$/.test(key)).sort();
 assert.deepEqual(assigned,keys,'scripts/device.sh: pass only VendorChild.environment() keys');
 assert.ok(!shell.includes('exec env ELECTRON_RUN_AS_NODE=1'),'scripts/device.sh: env without -i keeps parent secrets');
});

test('tracked files do not cite the private homelab repository',()=>{
 const files=execFileSync('/usr/bin/git',['ls-files','-z'],{cwd:root}).toString().split('\0').filter(Boolean);
 const textExt=new Set(['.py','.js','.swift','.yml','.yaml','.md','.sh','.html','.plist','.json','.txt','.vtt']);
 const needle='veteranbv/'+'homelab';
 for(const file of files){
  if(!textExt.has(path.extname(file).toLowerCase()))continue;
  const text=fs.readFileSync(path.join(root,file),'utf8');
  assert.ok(!text.toLowerCase().includes(needle),`${file} cites a private project path. Name this public repository or the homelab CLI.`);
 }
});

test('bridge errors retain an in-flight activation before canceling its callbacks',()=>{
 const error=read('helper/Sources/main.swift').split('case "error":')[1].split('default:')[0];
 assert.match(error,/if activationInProgress \{ layerSelection\.interruptActivation\(\) \}/);
 assert.ok(error.indexOf('interruptActivation()') < error.indexOf('activationGeneration += 1'));
 assert.ok(error.indexOf('interruptActivation()') < error.indexOf('activationInProgress = false'));
});
