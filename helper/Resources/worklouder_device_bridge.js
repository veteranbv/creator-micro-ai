'use strict';

const modes = Object.freeze({
  'cc.worklouder.ai.codex': { name: 'Codex workspace', layer: 1 },
  'cc.worklouder.ai.chatgpt': { name: 'ChatGPT workspace', layer: 2 },
  'cc.worklouder.ai.claude-code': { name: 'Claude Code workspace', layer: 3 },
  'cc.worklouder.ai.claude': { name: 'Claude workspace', layer: 4 },
  'cc.worklouder.ai.antigravity': { name: 'Antigravity workspace', layer: 5 }
});
const layerNumbers = Object.values(modes).map(mode => mode.layer);
const minLayer = Math.min(...layerNumbers);
const maxLayer = Math.max(...layerNumbers);
const KIT_UNAVAILABLE_EXIT_CODE = 2;
// Newer kits tell the base and pro models apart. Older ones use one name for both.
const DEVICE_TYPES = Object.freeze(['creator_micro_v2', 'creator_micro_v2_base', 'creator_micro_v2_pro']);

function findDevices(kit) {
  return new kit.WLDeviceDiscovery().findWLDevices().filter(d => DEVICE_TYPES.includes(d.deviceType));
}

function unwrap(result) {
  if (result && typeof result.ok === 'boolean') {
    if (!result.ok) throw new Error('RPC_FAILED');
    return result.value;
  }
  return result;
}

function commandFrom(line) {
  if (Buffer.byteLength(line) > 4096) return null;
  try {
    const command = JSON.parse(line);
    if (command?.type !== 'focus' || !Object.hasOwn(modes, command.token) ||
        !Number.isSafeInteger(command.requestId) || command.requestId < 1) return null;
    return { type: 'focus', token: command.token, requestId: command.requestId };
  } catch { return null; }
}

function frameInput(stream, accept, invalid) {
  let chunks = [], length = 0, dropping = false;
  stream.on('data', raw => {
    const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      const slice = chunk.subarray(offset, end);
      if (!dropping) {
        if (length + slice.length > 4096) {
          chunks = []; length = 0; dropping = true; invalid();
        } else if (slice.length > 0) {
          chunks.push(slice); length += slice.length;
        }
      }
      if (newline !== -1) {
        if (!dropping) accept(Buffer.concat(chunks, length).toString('utf8'));
        chunks = []; length = 0; dropping = false;
        offset = newline + 1;
      } else {
        offset = chunk.length;
      }
    }
  });
}

async function run(kit, io = process, { operationTimeoutMs = 5000 } = {}) {
  let communication, api, lastLayer, stopped = false, exited = false, reconnectAfter = 0;
  let connected = false, recovering = false, connectionUnsubscribe;
  let nativeConnectionAttempted = false;
  let work = Promise.resolve(), pending = 0, pollPending = false;
  const exitOnce = code => { if (!exited) { exited = true; io.exit(code); } };
  const emit = message => { if (!stopped) io.stdout.write(`${JSON.stringify(message)}\n`); };
  const fail = requestId => emit({ type: 'error', ...(requestId ? { requestId } : {}) });
  const queue = task => {
    if (stopped || pending >= 8) { fail(); return; }
    pending++;
    work = work.then(async () => {
      if (stopped) return;
      // A never-settling vendor RPC cannot be cancelled safely in-process.
      // Exit this child so the parent can start a fresh USB connection.
      const deadline = setTimeout(() => {
        stopped = true;
        clearInterval(interval);
        exitOnce(1);
      }, operationTimeoutMs);
      try { await task(); }
      finally { clearTimeout(deadline); }
    }).catch(() => fail()).finally(() => { pending--; });
  };
  const disconnect = async () => {
    connected = false;
    const unsubscribe = connectionUnsubscribe;
    connectionUnsubscribe = undefined;
    if (typeof unsubscribe === 'function') { try { unsubscribe(); } catch {} }
    const current = communication;
    communication = api = lastLayer = undefined;
    if (current) { try { await current.disconnect(); } catch {} }
  };
  const status = async () => {
    const value = unwrap(await api.getDeviceStatus());
    if (!Number.isInteger(value?.selectedLayerIndex) || value.selectedLayerIndex < minLayer || value.selectedLayerIndex > maxLayer)
      throw new Error('INVALID_LAYER');
    return value.selectedLayerIndex;
  };
  const connect = async () => {
    if (api) return;
    if (Date.now() < reconnectAfter) throw new Error('RECONNECTING');
    const devices = findDevices(kit);
    if (devices.length !== 1) throw new Error('DEVICE_COUNT');
    nativeConnectionAttempted = true;
    communication = new kit.WLDeviceCommImpl();
    if (typeof communication.onConnectionEvent === 'function') {
      connectionUnsubscribe = communication.onConnectionEvent(event => {
        if (stopped || !connected) return;
        if (event && event.type !== 0 && event.type !== 'connected') {
          void recover();
        }
      });
    }
    if (await communication.connect(devices[0]) === false) throw new Error('CONNECT_FAILED');
    connected = true;
    api = new kit.WLRPCApi(communication);
    lastLayer = await status();
    emit({ type: 'ready', layer: lastLayer });
  };
  const recover = async requestId => {
    if (stopped || recovering) return;
    fail(requestId);
    // A failed native connection can retain resources even after vendor cleanup.
    // Never open a second handle in that process. The parent owns restart timing.
    if (nativeConnectionAttempted) {
      recovering = true;
      stopped = true;
      clearInterval(interval);
      // Bound native disconnect cleanup even when triggered asynchronously.
      const deadline = setTimeout(() => exitOnce(1), operationTimeoutMs);
      try { await disconnect(); }
      finally { clearTimeout(deadline); exitOnce(1); }
      return;
    }
    await disconnect();
    reconnectAfter = Date.now() + 1500;
  };
  const poll = () => {
    if (stopped || pollPending || Date.now() < reconnectAfter || pending >= 8) return;
    pollPending = true;
    queue(async () => {
      try {
        await connect();
        const layer = await status();
        if (layer !== lastLayer) { lastLayer = layer; emit({ type: 'layer', layer }); }
      } catch { await recover(); }
      finally { pollPending = false; }
    });
  };
  const interval = setInterval(poll, 750);
  frameInput(io.stdin, line => {
    const command = commandFrom(line);
    if (!command) { fail(); return; }
    queue(async () => {
      try {
        await connect();
        const mode = modes[command.token];
        unwrap(await api.sendFocusApp({ appName: mode.name, process: command.token, path: '' }));
        lastLayer = await status();
        if (lastLayer !== mode.layer) throw new Error('LAYER_MISMATCH');
        emit({ type: 'applied', requestId: command.requestId, layer: lastLayer });
      } catch { await recover(command.requestId); }
    });
  }, () => fail());
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(interval);
    // A stuck USB RPC must not leave an orphan after the parent exits.
    const deadline = setTimeout(() => exitOnce(0), 2000);
    await work;
    await disconnect();
    clearTimeout(deadline);
    exitOnce(0);
  };
  io.stdin.once('end', stop);
  io.once('SIGTERM', stop);
  io.once('SIGINT', stop);
  poll();
}

if (require.main === module) {
  // Vendor code is loaded from the user's Input installation, never redistributed.
  let kit;
  try {
    kit = require('/Applications/input.app/Contents/Resources/app.asar/node_modules/@worklouder/wl-device-kit');
  } catch { process.exit(KIT_UNAVAILABLE_EXIT_CODE); }
  run(kit).catch(() => process.exit(1));
}
module.exports = { modes, minLayer, maxLayer, KIT_UNAVAILABLE_EXIT_CODE, findDevices, unwrap, commandFrom, frameInput, run };
