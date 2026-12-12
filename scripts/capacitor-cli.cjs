// Work around Node's Windows userInfo lookup failing in restricted environments.
const os = require('node:os');
process.env.CAP_TELEMETRY_DISABLED = '1';

try {
  os.userInfo();
} catch {
  os.userInfo = () => ({
    uid: -1,
    gid: -1,
    username: process.env.USERNAME || 'android-builder',
    homedir: process.env.USERPROFILE || process.cwd(),
    shell: process.env.ComSpec || '',
  });
}

require('../node_modules/@capacitor/cli/dist/index').run();
