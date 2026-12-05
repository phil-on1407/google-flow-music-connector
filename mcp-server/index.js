#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  DEFAULT_FLOWMUSIC_URL,
  FlowMusicClient,
  FlowMusicError,
  logStderr,
} from './flowmusic-client.js';

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.webm', '.aac']);
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.godot',
  'Library',
  'Temp',
  'Obj',
  'Logs',
  'Intermediate',
  'Saved',
  'Binaries',
  'target',
  '__pycache__',
  '.venv',
  'venv',
]);

const NAMING_PATTERN = /^(bgm|amb|stinger|sfx)_[a-z0-9]+(?:_[a-z0-9]+)*\.[a-z0-9]+$/;

const client = new FlowMusicClient();

const server = new McpServer({
  name: 'flowmusic-game-audio',
  version: '1.0.0',
});

/**
 * Format structured success response for MCP tools.
 * @param {string} summary
 * @param {Record<string, unknown>} payload
 */
function okResult(summary, payload) {
  return {
    content: [
      {
        type: 'text',
        text: `${summary}\n\n${JSON.stringify(payload, null, 2)}`,
      },
    ],
  };
}

/**
 * Format structured error response for MCP tools with actionable guidance.
 * @param {unknown} err
 */
function errorResult(err) {
  if (err instanceof FlowMusicError) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: JSON.stringify(
            {
              error: err.code,
              message: err.message,
              details: err.details,
            },
            null,
            2
          ),
        },
      ],
    };
  }

  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [
      {
        type: 'text',
        text: JSON.stringify(
          {
            error: 'INTERNAL_ERROR',
            message,
          },
          null,
          2
        ),
      },
    ],
  };
}

/**
 * Recursively scan a directory for game audio files.
 * @param {string} rootDir
 * @param {number} maxDepth
 * @param {number} maxFiles
 */
async function scanAudioFiles(rootDir, maxDepth = 8, maxFiles = 200) {
  const absRoot = path.resolve(rootDir);
  /** @type {Array<{ path: string, relativePath: string, sizeBytes: number, extension: string, followsNamingStandard: boolean }>} */
  const results = [];

  async function walk(currentDir, depth) {
    if (depth > maxDepth || results.length >= maxFiles) return;
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      if (results.length >= maxFiles) break;
      const fullPath = path.join(currentDir, entry.name);

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith('.browser-profile')) {
          continue;
        }
        await walk(fullPath, depth + 1);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!AUDIO_EXTENSIONS.has(ext)) continue;
        try {
          const stat = await fs.stat(fullPath);
          results.push({
            path: fullPath,
            relativePath: path.relative(absRoot, fullPath),
            sizeBytes: stat.size,
            extension: ext.slice(1),
            followsNamingStandard: NAMING_PATTERN.test(entry.name),
          });
        } catch {
          // Skip unreadable files
        }
      }
    }
  }

  await walk(absRoot, 0);
  return results;
}

server.registerTool(
  'generate_game_audio',
  {
    title: 'Generate Game Audio via Flow Music',
    description:
      'Automates Google Flow Music (flowmusic.app) with Playwright to generate context-aware game music or audio assets from a detailed English prompt, validates the audio container, and saves it directly to outputPath. Always use the returned `savedPath` when integrating the asset into game code.',
    inputSchema: {
      prompt: z
        .string()
        .min(8)
        .max(2000)
        .describe(
          'Detailed English music prompt specifying genre, instruments, mood, tempo (BPM), and game-audio directives (e.g., "instrumental, no vocals, seamless loopable game soundtrack").'
        ),
      outputPath: z
        .string()
        .min(1)
        .describe(
          'Absolute (preferred) or workspace-relative file path to save the generated audio (e.g., "/path/to/game/public/audio/bgm_boss_stage.mp3"). Parent directories are created automatically.'
        ),
      assetType: z
        .enum(['bgm', 'ambient', 'stinger', 'sfx'])
        .default('bgm')
        .describe('Game audio category: bgm (looping music), ambient (environment bed), stinger (short fanfare/cue), or sfx.'),
      instrumental: z
        .boolean()
        .default(true)
        .describe('When true, enables the Instrumental toggle on Flow Music if present. Keep true for standard game BGM unless vocals are requested.'),
      overwrite: z
        .boolean()
        .default(true)
        .describe('Whether to overwrite an existing file at outputPath. Set false to protect curated audio.'),
      timeoutMs: z
        .number()
        .int()
        .min(15_000)
        .max(600_000)
        .optional()
        .describe('Maximum time in milliseconds to wait for audio generation and download (default: 240000).'),
      headless: z
        .boolean()
        .optional()
        .describe('Override whether Chromium runs headless. Omit to use FLOWMUSIC_HEADLESS env configuration.'),
      saveDebugArtifacts: z
        .boolean()
        .optional()
        .describe('Save a full-page diagnostic screenshot in the logs directory if generation fails.'),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async (args) => {
    try {
      const result = await client.generateAudio(args);
      const summary = result.extensionAdjusted
        ? `Generated ${result.assetType} audio and saved to ${result.savedPath} (extension adjusted to match detected ${result.detectedFormat.toUpperCase()} audio format, ${result.sizeBytes} bytes).`
        : `Generated ${result.assetType} audio and saved to ${result.savedPath} (${result.detectedFormat.toUpperCase()}, ${result.sizeBytes} bytes).`;
      return okResult(summary, result);
    } catch (err) {
      logStderr('error', 'generate_game_audio failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return errorResult(err);
    }
  }
);

server.registerTool(
  'check_flowmusic_session',
  {
    title: 'Check Flow Music Authentication Session',
    description:
      'Checks whether Google Flow Music is authenticated and ready—trying your running default Google Chrome (via CDP remote debugging) first in auto mode, or falling back to the isolated persistent profile.',
    inputSchema: {
      headless: z
        .boolean()
        .default(true)
        .describe('Run isolated-profile checks headlessly (default: true). Ignored when attached to default Chrome via CDP.'),
      mode: z
        .enum(['auto', 'default_chrome', 'isolated'])
        .optional()
        .describe('Connection mode override: "auto" (default Chrome CDP if enabled, else isolated), "default_chrome", or "isolated".'),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
    },
  },
  async ({ headless, mode }) => {
    try {
      const status = await client.checkSession({ headless, mode });
      const summary = status.authenticated
        ? `Google Flow Music session is authenticated and ready (${status.connectionMode}).`
        : `Google Flow Music session is not ready (${status.connectionMode} / ${status.state}): ${status.reason}`;
      return okResult(summary, status);
    } catch (err) {
      logStderr('error', 'check_flowmusic_session failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return errorResult(err);
    }
  }
);

server.registerTool(
  'open_flowmusic_login',
  {
    title: 'Connect Default Chrome or Open Flow Music Sign-In',
    description:
      'Connects to your already-running default Google Chrome (mode="default_chrome", default) to reuse your existing Google login via Chrome\'s native "Allow remote debugging" prompt, OR opens a dedicated persistent Chrome window (mode="isolated") for one-time sign-in.',
    inputSchema: {
      mode: z
        .enum(['default_chrome', 'isolated', 'auto'])
        .default('default_chrome')
        .describe(
          '"default_chrome" (default): attach to your regular logged-in Google Chrome (requires enabling chrome://inspect/#remote-debugging once). "isolated": launch a separate persistent Chrome profile window.'
        ),
      waitForLogin: z
        .boolean()
        .default(false)
        .describe(
          'Used in isolated mode: if false (default), leaves the login window open and returns immediately so the user can sign in and reply when ready.'
        ),
      timeoutMs: z
        .number()
        .int()
        .min(15_000)
        .max(600_000)
        .default(180_000)
        .describe('Maximum time in milliseconds to wait when waitForLogin=true (default: 180000).'),
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    },
  },
  async ({ mode, waitForLogin, timeoutMs }) => {
    try {
      const result = await client.openLoginSession({ mode, waitForLogin, timeoutMs });
      return okResult(result.message, result);
    } catch (err) {
      logStderr('error', 'open_flowmusic_login failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return errorResult(err);
    }
  }
);

server.registerTool(
  'list_project_audio',
  {
    title: 'Audit Workspace Audio Assets',
    description:
      'Scans a game workspace directory for existing audio files (.mp3, .wav, .ogg, .m4a, .flac, .webm) and reports their paths, sizes, and naming-standard compliance (bgm_*, amb_*, stinger_*, sfx_*).',
    inputSchema: {
      directory: z
        .string()
        .min(1)
        .describe('Absolute path to the game project root or audio directory to scan.'),
      maxDepth: z
        .number()
        .int()
        .min(1)
        .max(15)
        .default(8)
        .describe('Maximum directory recursion depth (default: 8).'),
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  async ({ directory, maxDepth }) => {
    try {
      const absDir = path.resolve(directory);
      const stat = await fs.stat(absDir).catch(() => null);
      if (!stat || !stat.isDirectory()) {
        throw new FlowMusicError(
          'INVALID_DIRECTORY',
          `Directory does not exist or is not readable: ${absDir}`
        );
      }

      const files = await scanAudioFiles(absDir, maxDepth);
      const compliantCount = files.filter((f) => f.followsNamingStandard).length;

      return okResult(
        `Found ${files.length} audio asset(s) under ${absDir} (${compliantCount} match snake_case prefix standards).`,
        {
          directory: absDir,
          totalFiles: files.length,
          compliantCount,
          files,
        }
      );
    } catch (err) {
      return errorResult(err);
    }
  }
);

async function shutdown(signal) {
  logStderr('info', `Received ${signal}; shutting down MCP server`);
  await client.close();
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  logStderr('info', 'Flow Music Game Audio MCP server connected over stdio', {
    url: process.env.FLOWMUSIC_URL || DEFAULT_FLOWMUSIC_URL,
    profileDir: client.profileDir,
  });
}

main().catch((err) => {
  logStderr('error', 'Fatal MCP server startup error', {
    error: err instanceof Error ? err.stack || err.message : String(err),
  });
  process.exit(1);
});
