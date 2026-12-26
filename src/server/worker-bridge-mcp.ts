import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js';

const ipcUrl = process.env.AGY_SWARM_IPC_URL?.trim().replace(/\/+$/, '');
const token = process.env.AGY_SWARM_WORKER_TOKEN?.trim();
if (!ipcUrl || !token) {
  console.error('Swarm worker bridge requires AGY_SWARM_IPC_URL and AGY_SWARM_WORKER_TOKEN.');
  process.exit(1);
}

// Identity is resolved by ControlIpcServer from this worker's scoped bearer.
const headers = { Authorization: `Bearer ${token}` };
const server = new Server({ name: 'agy-codex-swarms', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => {
  const res = await fetch(`${ipcUrl}/worker-tools`, { headers, redirect: 'error' });
  if (!res.ok) throw new Error(`Could not list swarm tools (HTTP ${res.status})`);
  const { tools } = ListToolsResultSchema.parse(await res.json());
  return { tools };
});

server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  const res = await fetch(`${ipcUrl}/worker-tool`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    redirect: 'error',
    body: JSON.stringify({ tool: params.name, arguments: params.arguments ?? {} }),
  });
  const result = await res.json();
  if (result && typeof result === 'object' && '__mcpContent' in result && Array.isArray(result.__mcpContent)) {
    return { content: result.__mcpContent, isError: !res.ok };
  }
  return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }], isError: !res.ok };
});

await server.connect(new StdioServerTransport());
