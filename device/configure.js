'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { isDeepStrictEqual } = require('node:util');
const { findDevices, unwrap } = require('../helper/Resources/worklouder_device_bridge');

async function configure(command, restorePath, kit, options = {}) {
  const log = options.log || console.log;
  if (!['--check', '--apply', '--restore'].includes(command)) throw new Error('USE_CHECK_APPLY_OR_RESTORE');
  if (command === '--restore' && !restorePath) throw new Error('BACKUP_PATH_REQUIRED');
  const devices = findDevices(kit);
  assert.equal(devices.length, 1, 'EXACTLY_ONE_DEVICE_REQUIRED');
  const comm = new kit.WLDeviceCommImpl();
  try {
    assert.notEqual(await comm.connect(devices[0]), false, 'CONNECT_FAILED');
    const api = new kit.WLRPCApi(comm);
    const read = async () => unwrap(await api.readFileChunked('keymap.json')).toString('utf8');
    const after = JSON.parse(fs.readFileSync(command === '--restore' ? restorePath : path.join(__dirname, 'keymap.json'), 'utf8'));
    assert.equal(after.version, 1, 'UNSUPPORTED_BACKUP');
    assert.ok(Array.isArray(after.profiles) && Array.isArray(after.macros), 'INVALID_BACKUP');
    let before, current;
    try {
      before = await read();
      const keymap = JSON.parse(before);
      assert.equal(keymap.version, 1, 'UNSUPPORTED_KEYMAP_VERSION');
      assert.ok(Array.isArray(keymap.profiles), 'INVALID_PROFILES');
      assert.ok(Array.isArray(keymap.macros), 'INVALID_MACROS');
      current = keymap;
    } catch (error) {
      if (command !== '--restore') throw error;
    }
    const matches = isDeepStrictEqual(current, after);
    if (command === '--check') {
      log('Compatible keymap schema detected. No changes made. Applying replaces all device profiles and macros.');
      log('Firmware and Input compatibility still require the documented physical tests.');
      return { matches };
    }
    if (before !== undefined) {
      const base = options.backupBase || path.join(os.homedir(), 'Library', 'Application Support', 'Creator Micro AI', 'backups');
      fs.mkdirSync(base, { recursive: true, mode: 0o700 });
      const backup = fs.mkdtempSync(path.join(base, 'device-'));
      fs.chmodSync(backup, 0o700);
      const file = path.join(backup, 'keymap.before.json');
      fs.writeFileSync(file, before, { flag: 'wx', mode: 0o600 });
      // A failed attempt can leave half a keymap, or this same one. Neither leads back.
      if (current && !matches) options.onBackup?.(file);
      log(`${command === '--apply' && !matches ? 'Recovery copy' : 'Saved what the device held'}: ${file}`);
      if (command === '--restore') log('If this restore fails, repeat it with the same recovery copy.');
    } else {
      log('The current keymap could not be read. Restoring the validated backup without a new recovery copy.');
    }
    unwrap(await api.writeFileChunkedFromStr('keymap.json', JSON.stringify(after), () => {}));
    assert.deepEqual(JSON.parse(await read()), after, 'READBACK_MISMATCH_RESTORE_BACKUP');
    log('Device readback verified. Restart Input to refresh its cached labels. Run the physical acceptance checklist.');
    return { matches: command === '--apply' };
  } finally {
    // The result is already known here. A failed or stuck close must not turn a verified write into a failed one.
    let timer;
    const limit = new Promise(resolve => { timer = setTimeout(resolve, options.closeTimeoutMs ?? 2000); });
    try { await Promise.race([comm.disconnect(), limit]); } catch {}
    clearTimeout(timer);
  }
}
if (require.main === module) {
  const setup = process.argv[2] === '--setup';
  const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
  const deadline = setTimeout(() => {
    if (setup) emit({ type: 'failed' });
    else console.error('Device operation timed out. A write may be incomplete; use your recovery copy to restore it.');
    process.exit(1);
  }, 30000);
  Promise.resolve().then(() => {
    const kit = require('/Applications/input.app/Contents/Resources/app.asar/node_modules/@worklouder/wl-device-kit');
    return configure(process.argv[setup ? 3 : 2] || '--check', process.argv[setup ? 4 : 3], kit,
      setup ? { log: () => {}, onBackup: file => emit({ type: 'backup', file }) } : {});
  }).then(result => {
    if (setup) emit({ type: 'complete', matches: result.matches });
  }).catch(() => {
    if (setup) emit({ type: 'failed' });
    else console.error('Device operation failed. No raw device data was logged. If a write was attempted, restore your recovery copy.');
    process.exitCode = 1;
  }).finally(() => {
    clearTimeout(deadline);
    // A device that did not close would keep this process alive.
    process.exit();
  });
}
module.exports = { configure };
