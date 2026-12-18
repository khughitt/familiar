// `setup claude-code` and `setup relay`: print what an agent's configuration needs.
import { installedDirectory, setupDocument } from '../install/setup.js';

// `binPath` is the launcher: what setup writes into a config must be what the agent invokes,
// and the launcher is the one that checks dependencies first.
/** @param {{agent: string, binPath: string}} options */
export function setupCommand({ agent, binPath }) {
  const installedDir = installedDirectory(binPath, process.env.PATH);
  process.stdout.write(`${JSON.stringify(setupDocument(agent, binPath, { installedDir }), null, 2)}\n`);
}
