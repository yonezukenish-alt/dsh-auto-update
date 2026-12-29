import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

const scope = dir => createHash('sha256').update(dir.toLowerCase()).digest('hex').slice(0, 12);

// The host and the detached worker must agree on the profile, even after a relaunch.
export function profilePaths(env = process.env, argv = process.argv, userDir = os.homedir()) {
  const host = argv.findIndex(arg => /[\\/]dsh-desktop-host[\\/]lib[\\/]index\.js$/i.test(arg));
  const defaultHome = path.resolve(userDir, '.dsh');
  const home = path.resolve(env.DSH_HOME || defaultHome);
  const profiles = path.join(home, 'profiles');
  const profileDir = path.resolve((host >= 0 && argv[host + 2]) || env.DSH_PROFILE_DIR ||
    path.join(profiles, env.DSH_PROFILE || 'desktop'));
  const name = path.basename(profileDir);
  const customHome = home.toLowerCase() !== defaultHome.toLowerCase();
  const external = !name || path.dirname(profileDir).toLowerCase() !== profiles.toLowerCase();
  const stateBase = path.join(env.LOCALAPPDATA || path.join(userDir, 'AppData', 'Local'), 'dsh-auto-update');
  const desktop = name.toLowerCase() === 'desktop';
  let stateDir;
  if (external) stateDir = path.join(stateBase, 'external', scope(profileDir));
  else if (customHome) stateDir = path.join(stateBase, 'homes', scope(home), desktop ? 'desktop' : name);
  else stateDir = desktop ? stateBase : path.join(stateBase, 'profiles', name);
  return { profileDir, stateDir, stateBase, isolated: customHome || external };
}
