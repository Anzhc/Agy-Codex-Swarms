import { resolve } from 'node:path';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { configuredDataDir, defaultDataDir } from './data-paths.js';
import { ControlIpcServer } from './control-ipc.js';
import { createAgyCodexSwarmsMcpServer } from './mcp-server.js';
import { SwarmOrchestrator } from './orchestrator.js';

function parseArgs(argv: string[]): {
  dataDir: string;
  centerHtmlPath?: string;
  workspaceDir?: string;
} {
  let dataDir = configuredDataDir() || defaultDataDir();
  let centerHtmlPath: string | undefined =
    process.env.AGY_CODEX_SWARMS_CENTER_HTML || process.env.OAISWARM_CENTER_HTML;
  let workspaceDir: string | undefined =
    process.env.AGY_CODEX_SWARMS_WORKSPACE_DIR || process.env.OAISWARM_WORKSPACE_DIR;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--center-html=')) {
      centerHtmlPath = arg.slice('--center-html='.length);
    } else if (arg === '--center-html' && argv[i + 1]) {
      centerHtmlPath = argv[++i];
    } else if (arg.startsWith('--workspace=')) {
      workspaceDir = arg.slice('--workspace='.length);
    } else if (arg === '--workspace' && argv[i + 1]) {
      workspaceDir = argv[++i];
    }
  }

  return {
    dataDir: resolve(dataDir),
    centerHtmlPath: centerHtmlPath ? resolve(centerHtmlPath) : undefined,
    workspaceDir: workspaceDir ? resolve(workspaceDir) : undefined,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const orchestrator = new SwarmOrchestrator({
    dataDir: args.dataDir,
    defaultWorkspaceDir: args.workspaceDir,
  });

  const ipc = new ControlIpcServer(orchestrator);
  try {
    const info = await ipc.start();
    orchestrator.setWorkerBridgeProvider({
      ipcUrl: info.url,
      issueToken: (s, w) => ipc.issueWorkerToken(s, w),
      revokeToken: (s, w) => ipc.revokeWorkerToken(s, w),
    });
  } catch (err) {
    process.stderr.write(`[agy-codex-swarms] control IPC warning: ${(err as Error).message}\n`);
  }

  const server = createAgyCodexSwarmsMcpServer({
    orchestrator,
    centerHtmlPath: args.centerHtmlPath,
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);

  let closing = false;
  const cleanup = async () => {
    if (closing) return;
    closing = true;
    await Promise.allSettled([ipc.stop(), orchestrator.shutdown()]);
    orchestrator.store.flushAll();
    process.exit(0);
  };
  process.stdin.once('end', () => void cleanup());
  process.on('beforeExit', () => orchestrator.store.flushAll());
  process.on('SIGINT', () => void cleanup());
  process.on('SIGTERM', () => void cleanup());
}

main().catch((err) => {
  process.stderr.write(`[agy-codex-swarms] fatal startup error: ${(err as Error).stack || err}\n`);
  process.exit(1);
});
