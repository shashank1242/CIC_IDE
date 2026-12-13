#!/usr/bin/env node
/**
 * cic-mcp: stdio MCP server started by each agent pane. It forwards tool calls
 * to the CIC daemon over its WebSocket, authenticated with the pane's own token
 * (from CIC_AGENT_TOKEN_FILE), which only allows `agent.*` methods for that pane.
 *
 * stdout carries the MCP protocol: log to stderr only.
 */
import fs from 'node:fs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import WebSocket from 'ws';
import { TOOLS, toParams } from './tools.js';

const url = process.env.CIC_DAEMON_URL;
const tokenFile = process.env.CIC_AGENT_TOKEN_FILE;
const token = process.env.CIC_AGENT_TOKEN ?? (tokenFile ? fs.readFileSync(tokenFile, 'utf8').trim() : undefined);
if (!url || !token) {
  process.stderr.write('cic-mcp: CIC_DAEMON_URL and CIC_AGENT_TOKEN_FILE must be set (CIC starts this server for you).\n');
  process.exit(2);
}

class DaemonClient {
  private ws: WebSocket | null = null;
  private opening: Promise<WebSocket> | null = null;
  private seq = 0;
  private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  private connect(): Promise<WebSocket> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return Promise.resolve(this.ws);
    this.opening ??= new Promise<WebSocket>((resolve, reject) => {
      const ws = new WebSocket(url!, { headers: { authorization: `Bearer ${token}` } });
      ws.once('open', () => {
        this.ws = ws;
        this.opening = null;
        resolve(ws);
      });
      ws.once('unexpected-response', (_req, res) => {
        this.opening = null;
        reject(new Error(res.statusCode === 401 ? 'CIC rejected this agent (its pane has stopped).' : `CIC daemon answered HTTP ${res.statusCode}`));
      });
      ws.once('error', (err) => {
        this.opening = null;
        reject(new Error(`Cannot reach the CIC daemon: ${err.message}`));
      });
      ws.on('message', (raw) => {
        let msg: any;
        try {
          msg = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (msg.t !== 'res') return;
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(new Error(msg.error?.message ?? 'CIC error'));
      });
      ws.on('close', () => {
        this.ws = null;
        for (const p of this.pending.values()) p.reject(new Error('Connection to CIC closed'));
        this.pending.clear();
      });
    });
    return this.opening;
  }

  async call(method: string, params: Record<string, unknown>): Promise<unknown> {
    const ws = await this.connect();
    const id = String(++this.seq);
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ t: 'req', id, method, params }));
    });
  }
}

const daemon = new DaemonClient();
const server = new McpServer({ name: 'cic', version: '0.1.0' });

for (const tool of TOOLS) {
  server.registerTool(
    tool.name,
    { description: tool.description, inputSchema: tool.input, annotations: { readOnlyHint: tool.readOnly } },
    async (args: Record<string, unknown>) => {
      try {
        const result = await daemon.call(tool.method, toParams(tool, args));
        const text = tool.render ? tool.render(result) : JSON.stringify(result, null, 2);
        return { content: [{ type: 'text' as const, text }] };
      } catch (err) {
        return { isError: true, content: [{ type: 'text' as const, text: err instanceof Error ? err.message : String(err) }] };
      }
    },
  );
}

await server.connect(new StdioServerTransport());
