import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_FLOWMUSIC_URL = 'https://www.flowmusic.app/session?t=true';
export const DEFAULT_TIMEOUT_MS = 240_000;
const MIN_AUDIO_BYTES_DEFAULT = 16 * 1024; // Filter out tiny UI click sounds
const MIN_AUDIO_BYTES_SHORT = 2 * 1024; // Allow short stingers / SFX

const COMPOSER_SELECTORS = [
  'textarea[placeholder*="music" i]',
  'textarea[placeholder*="song" i]',
  'textarea[placeholder*="describe" i]',
  'textarea[placeholder*="prompt" i]',
  'textarea[placeholder*="create" i]',
  'textarea[placeholder*="make" i]',
  'textarea[placeholder*="ask" i]',
  'textarea[aria-label*="prompt" i]',
  'textarea[aria-label*="music" i]',
  'textarea[aria-label*="message" i]',
  'textarea:not([disabled]):not([readonly])',
  '[role="textbox"][contenteditable="true"]',
  '[contenteditable="true"][aria-label*="prompt" i]',
  '[contenteditable="true"][aria-label*="music" i]',
  '[contenteditable="true"][data-placeholder]',
  'input[type="text"][placeholder*="describe" i]',
  'input[type="text"][placeholder*="music" i]',
  'input[type="text"][placeholder*="prompt" i]',
];

const SUBMIT_BUTTON_PATTERNS = [
  /generate/i,
  /create/i,
  /compose/i,
  /make/i,
  /send/i,
  /submit/i,
];

const DOWNLOAD_BUTTON_PATTERNS = [
  /download audio/i,
  /download mp3/i,
  /download wav/i,
  /download track/i,
  /download song/i,
  /export audio/i,
  /^download$/i,
  /download/i,
];

const MORE_MENU_PATTERNS = [
  /more options/i,
  /more actions/i,
  /track options/i,
  /song options/i,
  /^more$/i,
];

export class FlowMusicError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'FlowMusicError';
    this.code = code;
    this.details = details;
  }
}

/**
 * Write structured logs strictly to stderr so stdout stays reserved for MCP JSON-RPC.
 * @param {'info'|'warn'|'error'|'debug'} level
 * @param {string} message
 * @param {Record<string, unknown>} [meta]
 */
export function logStderr(level, message, meta) {
  if (level === 'debug' && process.env.FLOWMUSIC_DEBUG !== '1') {
    return;
  }
  const timestamp = new Date().toISOString();
  const suffix = meta ? ` ${JSON.stringify(meta)}` : '';
  process.stderr.write(`[flowmusic-mcp] ${timestamp} [${level.toUpperCase()}] ${message}${suffix}\n`);
}

/**
 * Resolve the persistent Chromium profile directory safely, falling back if
 * an env var contains an unexpanded placeholder such as `${PLUGIN_DATA}`.
 * @param {string} [overrideDir]
 * @returns {string}
 */
export function resolveProfileDir(overrideDir) {
  const candidate = overrideDir || process.env.FLOWMUSIC_PROFILE_DIR || '';
  if (candidate && !candidate.includes('${')) {
    return path.resolve(candidate);
  }
  return path.resolve(__dirname, '.browser-profile');
}

/**
 * Parse boolean environment flags cleanly.
 * @param {string | boolean | undefined} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
export function parseBoolean(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  }
  return fallback;
}

/**
 * Detect audio container format from binary magic bytes with MIME/filename fallback.
 * Strictly rejects HTML/JSON payloads and video-only WebM/MP4 containers (e.g., silent VP9 cover animations).
 * @param {Buffer} buffer
 * @param {string} [mimeHint]
 * @param {string} [filenameHint]
 * @returns {{ format: string, ext: string, mimeType: string } | null}
 */
export function detectAudioFormat(buffer, mimeHint = '', filenameHint = '') {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  const lowerMime = (mimeHint || '').toLowerCase();
  // Immediately reject explicit non-audio media types (such as silent video/webm cover loops)
  if (
    lowerMime.startsWith('video/') ||
    lowerMime.startsWith('image/') ||
    lowerMime.startsWith('text/') ||
    lowerMime.includes('json') ||
    lowerMime.includes('javascript')
  ) {
    return null;
  }

  // Reject HTML or JSON error payloads immediately
  const headText = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('{') ||
    headText.startsWith('<?xml')
  ) {
    return null;
  }

  // WAV: RIFF....WAVE
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WAVE'
  ) {
    return { format: 'wav', ext: '.wav', mimeType: 'audio/wav' };
  }

  // MP3 with ID3 header
  if (buffer.subarray(0, 3).toString('ascii') === 'ID3') {
    return { format: 'mp3', ext: '.mp3', mimeType: 'audio/mpeg' };
  }

  // MP3 raw MPEG audio frame sync (11 set bits: 0xFF followed by 0xE0 mask, valid layer)
  if (buffer[0] === 0xff && (buffer[1] & 0xe0) === 0xe0 && (buffer[1] & 0x06) !== 0x00) {
    return { format: 'mp3', ext: '.mp3', mimeType: 'audio/mpeg' };
  }

  // OGG
  if (buffer.subarray(0, 4).toString('ascii') === 'OggS') {
    return { format: 'ogg', ext: '.ogg', mimeType: 'audio/ogg' };
  }

  // FLAC
  if (buffer.subarray(0, 4).toString('ascii') === 'fLaC') {
    return { format: 'flac', ext: '.flac', mimeType: 'audio/flac' };
  }

  // MP4 / M4A / AAC container (ftyp box at bytes 4..8) — verify it is NOT a video-only MP4
  if (buffer.subarray(4, 8).toString('ascii') === 'ftyp') {
    const headerScan = buffer.subarray(0, Math.min(buffer.length, 32768)).toString('latin1');
    const hasVideoTrack = /\b(vide|avc1|hvc1|hev1|vp09|av01)\b/.test(headerScan) || headerScan.includes('vide');
    const hasAudioTrack = headerScan.includes('soun') || headerScan.includes('mp4a') || headerScan.includes('Opus');
    if (hasVideoTrack && !hasAudioTrack) {
      return null;
    }
    return { format: 'm4a', ext: '.m4a', mimeType: 'audio/mp4' };
  }

  // WebM / Matroska EBML header — REQUIRE an actual audio codec (reject silent VP8/VP9/AV1 video loops)
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) {
    const headerScan = buffer.subarray(0, Math.min(buffer.length, 16384)).toString('latin1');
    const hasAudioCodec = /A_(OPUS|VORBIS|AAC|MPEG|FLAC|PCM)/.test(headerScan);
    if (!hasAudioCodec) {
      return null;
    }
    return { format: 'webm', ext: '.webm', mimeType: 'audio/webm' };
  }

  // Fallback to explicit audio MIME type or filename extension if binary didn't match above
  if (lowerMime.startsWith('audio/')) {
    if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) {
      return { format: 'mp3', ext: '.mp3', mimeType: 'audio/mpeg' };
    }
    if (lowerMime.includes('wav')) {
      return { format: 'wav', ext: '.wav', mimeType: 'audio/wav' };
    }
    if (lowerMime.includes('ogg')) {
      return { format: 'ogg', ext: '.ogg', mimeType: 'audio/ogg' };
    }
    if (lowerMime.includes('mp4') || lowerMime.includes('aac') || lowerMime.includes('m4a')) {
      return { format: 'm4a', ext: '.m4a', mimeType: 'audio/mp4' };
    }
    if (lowerMime.includes('flac')) {
      return { format: 'flac', ext: '.flac', mimeType: 'audio/flac' };
    }
    if (lowerMime.includes('webm')) {
      return { format: 'webm', ext: '.webm', mimeType: 'audio/webm' };
    }
  }

  const ext = path.extname(filenameHint || '').toLowerCase();
  const extMap = {
    '.mp3': { format: 'mp3', ext: '.mp3', mimeType: 'audio/mpeg' },
    '.wav': { format: 'wav', ext: '.wav', mimeType: 'audio/wav' },
    '.ogg': { format: 'ogg', ext: '.ogg', mimeType: 'audio/ogg' },
    '.m4a': { format: 'm4a', ext: '.m4a', mimeType: 'audio/mp4' },
    '.flac': { format: 'flac', ext: '.flac', mimeType: 'audio/flac' },
  };
  return extMap[ext] || null;
}

/**
 * Resolve final output path, keeping the extension aligned with the real audio format
 * so game engines never choke on mismatched containers (e.g., WAV bytes in a .mp3 file).
 * @param {string} requestedPath
 * @param {string} detectedExt
 * @returns {{ finalPath: string, extensionAdjusted: boolean }}
 */
export function resolveFinalOutputPath(requestedPath, detectedExt) {
  const absRequested = path.resolve(requestedPath);
  const currentExt = path.extname(absRequested).toLowerCase();

  if (!currentExt) {
    return { finalPath: `${absRequested}${detectedExt}`, extensionAdjusted: true };
  }

  const knownAudioExts = new Set(['.mp3', '.wav', '.ogg', '.m4a', '.flac', '.webm', '.aac']);
  if (knownAudioExts.has(currentExt) && currentExt !== detectedExt) {
    const baseWithoutExt = absRequested.slice(0, -currentExt.length);
    return { finalPath: `${baseWithoutExt}${detectedExt}`, extensionAdjusted: true };
  }

  return { finalPath: absRequested, extensionAdjusted: false };
}

/**
 * Write audio buffer atomically to disk.
 * @param {string} targetPath
 * @param {Buffer} buffer
 * @param {boolean} overwrite
 */
async function writeFileAtomically(targetPath, buffer, overwrite) {
  if (!overwrite) {
    try {
      await fs.access(targetPath);
      throw new FlowMusicError(
        'OUTPUT_EXISTS',
        `Target file already exists and overwrite=false: ${targetPath}`,
        { targetPath }
      );
    } catch (err) {
      if (err instanceof FlowMusicError) throw err;
    }
  }

  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, buffer);
  await fs.rename(tmpPath, targetPath);
}

export class FlowMusicClient {
  /**
   * @param {object} [options]
   * @param {string} [options.url]
   * @param {string} [options.profileDir]
   * @param {boolean} [options.headless]
   * @param {number} [options.timeoutMs]
   */
  constructor(options = {}) {
    this.url = options.url || process.env.FLOWMUSIC_URL || DEFAULT_FLOWMUSIC_URL;
    this.profileDir = resolveProfileDir(options.profileDir);
    this.connectionMode = (
      options.connectionMode ||
      process.env.FLOWMUSIC_CONNECTION_MODE ||
      'isolated'
    )
      .trim()
      .toLowerCase();
    this.cdpEndpoint = (
      options.cdpEndpoint ||
      process.env.FLOWMUSIC_CDP_ENDPOINT ||
      'chrome'
    ).trim();
    this.defaultHeadless = parseBoolean(
      options.headless ?? process.env.FLOWMUSIC_HEADLESS,
      true
    );
    const parsedTimeout = Number(options.timeoutMs ?? process.env.FLOWMUSIC_TIMEOUT_MS);
    this.defaultTimeoutMs =
      Number.isFinite(parsedTimeout) && parsedTimeout >= 15_000
        ? parsedTimeout
        : DEFAULT_TIMEOUT_MS;

    /** @type {Promise<void>} */
    this._lockChain = Promise.resolve();
    /** @type {import('playwright').BrowserContext | null} */
    this._activeContext = null;
    /** @type {import('playwright').BrowserContext | null} */
    this._loginContext = null;
    /** @type {import('playwright').Browser | null} */
    this._cdpBrowser = null;
    /** @type {'chrome' | 'chromium' | null} */
    this._resolvedChannel = null;
  }

  /**
   * Serialize browser operations so concurrent calls do not collide on Chromium's profile lock.
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  async _withLock(fn) {
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    const previous = this._lockChain;
    this._lockChain = previous.then(() => next);
    await previous;
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /**
   * Bring a visible browser window to the foreground (especially helpful on macOS
   * when the MCP server runs as a background child process).
   * @param {import('playwright').Page | null} page
   * @param {'chrome' | 'chromium'} [appOverride]
   */
  async _bringToFront(page, appOverride) {
    if (page) {
      await page.bringToFront().catch(() => {});
    }
    if (process.platform === 'darwin') {
      const target = appOverride || this._resolvedChannel || 'chrome';
      const appName = target === 'chrome' ? 'Google Chrome' : 'Google Chrome for Testing';
      execFile('osascript', ['-e', `tell application "${appName}" to activate`], () => {});
    }
  }

  /**
   * Connect to the user's already-running default Chrome (or explicit CDP URL) via
   * Playwright's native `connectOverCDP`. Keeps the CDP connection alive across calls so
   * Chrome 144+ does not re-prompt "Allow remote debugging?" on every tool invocation.
   * @param {{ timeoutMs?: number, activateChrome?: boolean }} [options]
   */
  async _connectCdp(options = {}) {
    const timeoutMs = options.timeoutMs ?? 60_000;
    if (this._cdpBrowser && this._cdpBrowser.isConnected()) {
      const context = this._cdpBrowser.contexts()[0];
      if (context) {
        return { browser: this._cdpBrowser, context };
      }
    }

    if (options.activateChrome && this.cdpEndpoint === 'chrome') {
      await this._bringToFront(null, 'chrome');
    }

    const browser = await chromium.connectOverCDP(this.cdpEndpoint, { timeout: timeoutMs });
    this._cdpBrowser = browser;
    this._resolvedChannel = 'chrome';
    browser.on('disconnected', () => {
      if (this._cdpBrowser === browser) {
        this._cdpBrowser = null;
      }
    });

    const context = browser.contexts()[0];
    if (!context) {
      throw new FlowMusicError(
        'CDP_NO_CONTEXT',
        'Connected to browser over CDP, but no default browser context was available.'
      );
    }
    return { browser, context };
  }

  /**
   * Acquire a browser page using either the user's running default Chrome (CDP) or
   * the isolated persistent profile, returning a safe `release()` function that never
   * closes the user's default Chrome browser.
   * @param {{ headless: boolean, preferMode?: string, cdpTimeoutMs?: number, activateChrome?: boolean }} opts
   */
  async _acquireSession(opts) {
    const preferMode = (opts.preferMode || this.connectionMode || 'auto').toLowerCase();

    if (preferMode === 'cdp' || preferMode === 'default_chrome' || preferMode === 'auto') {
      try {
        const { context } = await this._connectCdp({
          timeoutMs: opts.cdpTimeoutMs ?? 60_000,
          activateChrome: opts.activateChrome ?? false,
        });

        const existingFlowPage = context
          .pages()
          .find((p) => !p.isClosed() && /flowmusic\.app/i.test(p.url()));
        const createdPage = !existingFlowPage;
        const page = existingFlowPage || (await context.newPage());

        return {
          mode: 'cdp',
          context,
          page,
          createdPage,
          release: async ({ closeCreatedPage = false } = {}) => {
            if (closeCreatedPage && createdPage && !page.isClosed()) {
              await page.close().catch(() => {});
            }
          },
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (preferMode === 'cdp' || preferMode === 'default_chrome') {
          throw new FlowMusicError(
            'REMOTE_DEBUGGING_REQUIRED',
            `Could not connect to your running default Chrome (${this.cdpEndpoint}). Open chrome://inspect/#remote-debugging in Google Chrome, check "Allow remote debugging for this browser instance", then retry (and click Allow in Chrome's popup).`,
            { cdpEndpoint: this.cdpEndpoint, originalError: msg }
          );
        }
        logStderr('debug', 'Default Chrome CDP unavailable; falling back to isolated profile', {
          reason: msg.split('\n')[0],
        });
      }
    }

    const context = await this._launchContext(opts.headless);
    const page = context.pages()[0] || (await context.newPage());
    return {
      mode: 'isolated',
      context,
      page,
      createdPage: false,
      release: async () => {
        await this._closeContext(context);
      },
    };
  }

  /**
   * Launch a persistent Chromium/Chrome context backed by `this.profileDir`.
   * Prefers installed Google Chrome (`channel: 'chrome'`) for reliable Google Sign-In
   * and consistent cookie storage across login and generation, falling back to
   * Playwright's bundled Chromium if Chrome is unavailable.
   * @param {boolean} headless
   */
  async _launchContext(headless) {
    // Release any lingering interactive login window cleanly so profile locks never collide
    if (this._loginContext) {
      await this._closeContext(this._loginContext);
    }

    await fs.mkdir(this.profileDir, { recursive: true });
    const configuredChannel = (process.env.FLOWMUSIC_BROWSER_CHANNEL || 'auto').trim().toLowerCase();
    const baseOptions = {
      headless,
      acceptDownloads: true,
      viewport: { width: 1366, height: 900 },
    };

    const tryChannels =
      configuredChannel === 'chromium'
        ? ['chromium']
        : configuredChannel === 'chrome'
          ? ['chrome']
          : this._resolvedChannel
            ? [this._resolvedChannel]
            : ['chrome', 'chromium'];

    let lastErr = null;
    for (const candidate of tryChannels) {
      try {
        const launchOpts =
          candidate === 'chrome' ? { ...baseOptions, channel: 'chrome' } : baseOptions;
        const context = await chromium.launchPersistentContext(this.profileDir, launchOpts);
        this._resolvedChannel = candidate;
        this._activeContext = context;
        context.on('close', () => {
          if (this._activeContext === context) this._activeContext = null;
          if (this._loginContext === context) this._loginContext = null;
        });
        return context;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        if (candidate === 'chrome' && tryChannels.includes('chromium')) {
          logStderr('debug', 'System Chrome unavailable; falling back to Playwright Chromium', {
            reason: msg,
          });
          continue;
        }
      }
    }

    const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
    if (/executable doesn't exist|browserType\.launch|channel/i.test(msg)) {
      throw new FlowMusicError(
        'BROWSER_MISSING',
        'Playwright Chromium binary is not installed. Run `npx playwright install chromium` inside the plugin mcp-server directory.',
        { originalError: msg }
      );
    }
    throw lastErr;
  }

  async _closeContext(context) {
    if (!context) return;
    try {
      await context.close();
    } catch (err) {
      logStderr('warn', 'Error closing browser context', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      if (this._activeContext === context) {
        this._activeContext = null;
      }
      if (this._loginContext === context) {
        this._loginContext = null;
      }
    }
  }

  async close() {
    await this._closeContext(this._loginContext);
    await this._closeContext(this._activeContext);
    if (this._cdpBrowser) {
      // For connectOverCDP, browser.close() disconnects the CDP WebSocket without closing Chrome
      await this._cdpBrowser.close().catch(() => {});
      this._cdpBrowser = null;
    }
  }

  /**
   * Save diagnostic screenshot on failure when debugging is enabled.
   * @param {import('playwright').Page} page
   * @param {string} label
   * @returns {Promise<string | null>}
   */
  async _captureDebugScreenshot(page, label) {
    try {
      const logsDir = path.resolve(path.dirname(this.profileDir), 'logs');
      await fs.mkdir(logsDir, { recursive: true });
      const filePath = path.join(logsDir, `${label}-${Date.now()}.png`);
      await page.screenshot({ path: filePath, fullPage: true });
      return filePath;
    } catch {
      return null;
    }
  }

  /**
   * Inspect page URL and visible UI to detect auth redirects, login prompts, or verification gates.
   * @param {import('playwright').Page} page
   */
  async _inspectPageState(page) {
    const currentUrl = page.url();

    if (/accounts\.google\.com|\/signin|\/ServiceLogin/i.test(currentUrl)) {
      return { state: 'auth_required', url: currentUrl, reason: 'Redirected to Google Sign-In.' };
    }

    const bodyText = await page
      .evaluate(() => (document.body?.innerText || '').slice(0, 4000))
      .catch(() => '');

    if (/verify you are human|captcha|unusual traffic|confirm you'?re not a robot/i.test(bodyText)) {
      return {
        state: 'verification_required',
        url: currentUrl,
        reason: 'Human verification / anti-bot challenge detected. Complete it interactively in the browser window.',
      };
    }

    const composer = await this._findComposer(page);
    if (composer) {
      return { state: 'ready', url: currentUrl, reason: 'Prompt composer is visible and ready.' };
    }

    const signInButton = page
      .locator('button, a')
      .filter({ hasText: /sign in|log in|continue with google|get started|create a song/i })
      .first();
    const hasSignInCta = await signInButton.isVisible().catch(() => false);
    const hasGoogleAccountNotice = /free to start with a google account|sign in with google/i.test(
      bodyText
    );
    if (hasSignInCta || hasGoogleAccountNotice) {
      return {
        state: 'auth_required',
        url: currentUrl,
        reason: 'Sign-in gate detected on Flow Music ("Create a song" / Google Account required).',
      };
    }

    return {
      state: 'loading_or_unknown',
      url: currentUrl,
      reason: 'Page loaded, but prompt composer was not immediately found.',
    };
  }

  /**
   * Locate the primary visible prompt input element on the page.
   * @param {import('playwright').Page} page
   * @returns {Promise<import('playwright').Locator | null>}
   */
  async _findComposer(page) {
    for (const selector of COMPOSER_SELECTORS) {
      const locator = page.locator(selector);
      const count = await locator.count().catch(() => 0);
      for (let i = 0; i < count; i++) {
        const candidate = locator.nth(i);
        const visible = await candidate.isVisible().catch(() => false);
        if (!visible) continue;
        const box = await candidate.boundingBox().catch(() => null);
        if (box && box.width >= 100 && box.height >= 20) {
          return candidate;
        }
      }
    }
    return null;
  }

  /**
   * Attempt to enable an "Instrumental" toggle/switch/chip if present and not already active.
   * @param {import('playwright').Page} page
   * @returns {Promise<boolean>}
   */
  async _enableInstrumentalToggle(page) {
    const toggle = page
      .locator('button, [role="switch"], [role="checkbox"], label')
      .filter({ hasText: /^instrumental$/i })
      .first();

    const visible = await toggle.isVisible().catch(() => false);
    if (!visible) return false;

    const ariaChecked = await toggle.getAttribute('aria-checked').catch(() => null);
    const ariaPressed = await toggle.getAttribute('aria-pressed').catch(() => null);
    const dataState = await toggle.getAttribute('data-state').catch(() => null);

    if (ariaChecked === 'true' || ariaPressed === 'true' || dataState === 'checked' || dataState === 'on') {
      return true;
    }

    await toggle.click().catch(() => {});
    return true;
  }

  /**
   * Fill the prompt composer and submit the generation request.
   * @param {import('playwright').Page} page
   * @param {import('playwright').Locator} composer
   * @param {string} prompt
   */
  async _submitPrompt(page, composer, prompt) {
    await composer.click();
    const tagName = await composer.evaluate((el) => el.tagName.toLowerCase()).catch(() => 'textarea');

    if (tagName === 'textarea' || tagName === 'input') {
      await composer.fill('');
      await composer.fill(prompt);
    } else {
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+A' : 'Control+A');
      await page.keyboard.press('Backspace');
      await page.keyboard.insertText(prompt);
    }

    // Give reactive frameworks a moment to enable the submit button
    await page.waitForTimeout(300);

    // Try semantic submit buttons first
    const buttons = page.locator('button:not([disabled])');
    const buttonCount = await buttons.count().catch(() => 0);
    for (let i = 0; i < buttonCount; i++) {
      const btn = buttons.nth(i);
      const visible = await btn.isVisible().catch(() => false);
      if (!visible) continue;
      const text = ((await btn.innerText().catch(() => '')) || '').trim();
      const ariaLabel = ((await btn.getAttribute('aria-label').catch(() => '')) || '').trim();
      const combined = `${text} ${ariaLabel}`.trim();
      if (SUBMIT_BUTTON_PATTERNS.some((pattern) => pattern.test(combined))) {
        logStderr('debug', 'Clicking submit button', { combined });
        await btn.click();
        return;
      }
    }

    // Fallback: explicit type="submit" button
    const submitBtn = page.locator('button[type="submit"]:not([disabled])').first();
    if (await submitBtn.isVisible().catch(() => false)) {
      await submitBtn.click();
      return;
    }

    // Final fallback: press Enter in composer
    logStderr('debug', 'No explicit submit button matched; pressing Enter');
    await composer.press('Enter');
  }

  /**
   * Snapshot existing `<audio>` URLs on the page prior to generation so we only capture new output.
   * Deliberately excludes `<video>` elements so silent cover/loading animations are never captured.
   * @param {import('playwright').Page} page
   * @returns {Promise<Set<string>>}
   */
  async _snapshotExistingAudioUrls(page) {
    const urls = await page
      .evaluate(() => {
        const found = [];
        document.querySelectorAll('audio, audio source').forEach((el) => {
          const src = el.getAttribute('src') || el.currentSrc;
          if (src) found.push(src);
        });
        return found;
      })
      .catch(() => []);
    return new Set(urls);
  }

  /**
   * Try to trigger a UI download from a newly rendered Download button or track menu.
   * @param {import('playwright').Page} page
   * @param {number} existingDownloadCount
   * @returns {Promise<{ buffer: Buffer, filename: string } | null>}
   */
  async _tryUiDownload(page, existingDownloadCount) {
    // Check direct download links/buttons first
    const directCandidates = page.locator('a[download], button, [role="menuitem"]');
    const count = await directCandidates.count().catch(() => 0);
    const matchingLocators = [];

    for (let i = 0; i < count; i++) {
      const el = directCandidates.nth(i);
      const visible = await el.isVisible().catch(() => false);
      if (!visible) continue;
      const hasDownloadAttr = (await el.getAttribute('download').catch(() => null)) !== null;
      const text = ((await el.innerText().catch(() => '')) || '').trim();
      const aria = ((await el.getAttribute('aria-label').catch(() => '')) || '').trim();
      const label = `${text} ${aria}`.trim();
      if (hasDownloadAttr || DOWNLOAD_BUTTON_PATTERNS.some((p) => p.test(label))) {
        matchingLocators.push(el);
      }
    }

    if (matchingLocators.length > existingDownloadCount) {
      const newestBtn = matchingLocators[matchingLocators.length - 1];
      const downloadPromise = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
      await newestBtn.click().catch(() => {});
      const download = await downloadPromise;
      if (download) {
        const filePath = await download.path();
        if (filePath) {
          const buffer = await fs.readFile(filePath);
          return { buffer, filename: download.suggestedFilename() || 'track.mp3' };
        }
      }
    }

    // Also inspect overflow menus ("More options") if no direct download button appeared yet
    const moreButtons = page.locator('button[aria-haspopup="menu"], button[aria-label*="more" i]');
    const moreCount = await moreButtons.count().catch(() => 0);
    if (moreCount > 0) {
      const latestMore = moreButtons.nth(moreCount - 1);
      const aria = ((await latestMore.getAttribute('aria-label').catch(() => '')) || '').trim();
      if (
        (await latestMore.isVisible().catch(() => false)) &&
        MORE_MENU_PATTERNS.some((p) => p.test(aria || 'more'))
      ) {
        await latestMore.click().catch(() => {});
        await page.waitForTimeout(300);
        const menuDownload = page
          .locator('[role="menuitem"], button, a')
          .filter({ hasText: /download/i })
          .first();
        if (await menuDownload.isVisible().catch(() => false)) {
          const downloadPromise = page.waitForEvent('download', { timeout: 15_000 }).catch(() => null);
          await menuDownload.click().catch(() => {});
          const download = await downloadPromise;
          if (download) {
            const filePath = await download.path();
            if (filePath) {
              const buffer = await fs.readFile(filePath);
              return { buffer, filename: download.suggestedFilename() || 'track.mp3' };
            }
          }
        } else {
          await page.keyboard.press('Escape').catch(() => {});
        }
      }
    }

    return null;
  }

  /**
   * Fetch a newly appearing `<audio>` or `blob:` source directly from inside the browser context.
   * @param {import('playwright').Page} page
   * @param {Set<string>} previousAudioUrls
   * @returns {Promise<{ buffer: Buffer, mimeType: string, sourceUrl: string } | null>}
   */
  async _tryDomAudioFetch(page, previousAudioUrls) {
    const candidateSrc = await page
      .evaluate((knownUrls) => {
        const known = new Set(knownUrls);
        const elements = Array.from(document.querySelectorAll('audio, audio source'));
        for (let i = elements.length - 1; i >= 0; i--) {
          const el = elements[i];
          const src = el.getAttribute('src') || el.currentSrc;
          if (src && !known.has(src)) {
            return src;
          }
        }
        return null;
      }, Array.from(previousAudioUrls))
      .catch(() => null);

    if (!candidateSrc) return null;

    const fetched = await page
      .evaluate(async (url) => {
        try {
          const res = await fetch(url);
          if (!res.ok) return null;
          const mimeType = res.headers.get('content-type') || '';
          const arrayBuffer = await res.arrayBuffer();
          const bytes = new Uint8Array(arrayBuffer);
          let binary = '';
          const chunkSize = 0x8000;
          for (let i = 0; i < bytes.length; i += chunkSize) {
            binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
          }
          return { base64: btoa(binary), mimeType };
        } catch {
          return null;
        }
      }, candidateSrc)
      .catch(() => null);

    if (!fetched?.base64) return null;
    return {
      buffer: Buffer.from(fetched.base64, 'base64'),
      mimeType: fetched.mimeType || '',
      sourceUrl: candidateSrc,
    };
  }

  /**
   * Check whether Flow Music is authenticated (tries running default Chrome via CDP first
   * in `auto` mode, falling back to the isolated persistent profile).
   * @param {{ headless?: boolean, mode?: 'auto'|'default_chrome'|'cdp'|'isolated' }} [options]
   */
  async checkSession(options = {}) {
    const headless = options.headless ?? true;
    const mode = options.mode || this.connectionMode;
    return this._withLock(async () => {
      if (this._loginContext && mode !== 'cdp' && mode !== 'default_chrome') {
        const pages = this._loginContext.pages();
        const livePage = pages[0];
        if (livePage && !livePage.isClosed()) {
          const inspection = await this._inspectPageState(livePage);
          const authenticated = inspection.state === 'ready';
          if (authenticated) {
            await this._closeContext(this._loginContext);
          }
          return {
            authenticated,
            connectionMode: 'isolated',
            state: inspection.state,
            windowOpen: !authenticated,
            url: inspection.url,
            reason: inspection.reason,
            profileDir: this.profileDir,
          };
        }
        await this._closeContext(this._loginContext);
      }

      const session = await this._acquireSession({
        headless,
        preferMode: mode,
        cdpTimeoutMs: 30_000,
        activateChrome: mode === 'cdp' || mode === 'default_chrome',
      });
      try {
        const { page } = session;
        if (!/flowmusic\.app/i.test(page.url())) {
          await page.goto(this.url, { waitUntil: 'domcontentloaded', timeout: 45_000 });
        }
        await page.waitForTimeout(3_000);
        const inspection = await this._inspectPageState(page);
        return {
          authenticated: inspection.state === 'ready',
          connectionMode: session.mode,
          state: inspection.state,
          windowOpen: false,
          url: inspection.url,
          reason: inspection.reason,
          profileDir: this.profileDir,
          cdpEndpoint: this.cdpEndpoint,
        };
      } finally {
        await session.release({ closeCreatedPage: true });
      }
    });
  }

  /**
   * Connect to Google Flow Music for authentication.
   * - `mode: "default_chrome"` (default): Connects directly to your already-running default
   *   Google Chrome via Chrome DevTools Protocol (`connectOverCDP('chrome')`), reusing the
   *   Google account you are already logged into (Chrome prompts "Allow remote debugging?" once).
   * - `mode: "isolated"`: Opens a dedicated persistent Chrome window and leaves it open for
   *   one-time Google sign-in.
   * @param {{ mode?: 'default_chrome'|'isolated'|'auto', waitForLogin?: boolean, timeoutMs?: number }} [options]
   */
  async openLoginSession(options = {}) {
    const mode = (options.mode || 'isolated').toLowerCase();
    const waitForLogin = options.waitForLogin ?? false;
    const timeoutMs = options.timeoutMs ?? 180_000;

    return this._withLock(async () => {
      // 1. Default Chrome CDP path: reuse the user's already logged-in default Chrome
      if (mode === 'default_chrome' || mode === 'cdp' || mode === 'auto') {
        try {
          const session = await this._acquireSession({
            headless: false,
            preferMode: 'cdp',
            cdpTimeoutMs: 60_000,
            activateChrome: true,
          });
          const { page } = session;
          if (!/flowmusic\.app/i.test(page.url())) {
            await page.goto(this.url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
          }
          await this._bringToFront(page, 'chrome');
          await page.waitForTimeout(2_500);
          const inspection = await this._inspectPageState(page);
          return {
            authenticated: inspection.state === 'ready',
            connectionMode: 'cdp',
            state: inspection.state === 'ready' ? 'ready' : 'login_window_open',
            windowOpen: true,
            browserChannel: 'chrome',
            cdpEndpoint: this.cdpEndpoint,
            url: inspection.url,
            message:
              inspection.state === 'ready'
                ? 'Connected to your default Google Chrome session! Google Flow Music is signed in and ready.'
                : 'Connected to your default Google Chrome and opened Google Flow Music. Finish clicking Sign in / Accept in that tab, then reply to continue.',
          };
        } catch (err) {
          if (err instanceof FlowMusicError && err.code === 'REMOTE_DEBUGGING_REQUIRED') {
            await this._bringToFront(null, 'chrome');
            return {
              authenticated: false,
              connectionMode: 'cdp',
              state: 'remote_debugging_required',
              windowOpen: false,
              cdpEndpoint: this.cdpEndpoint,
              setupUrl: 'chrome://inspect/#remote-debugging',
              message:
                'To reuse your already-logged-in default Google Chrome (without signing in again): open chrome://inspect/#remote-debugging in Google Chrome, check "Allow remote debugging for this browser instance", then retry and click "Allow" in Chrome\'s popup. Alternatively, call open_flowmusic_login with mode="isolated" to sign into a separate persistent profile.',
              details: err.details,
            };
          }
          throw err;
        }
      }

      // 2. Isolated persistent profile path
      let context = this._loginContext;
      let page = null;
      if (context) {
        const pages = context.pages().filter((p) => !p.isClosed());
        if (pages.length > 0) {
          page = pages[0];
        } else {
          await this._closeContext(context);
          context = null;
        }
      }

      let keepOpen = false;
      try {
        if (!context) {
          context = await this._launchContext(false);
          page = context.pages()[0] || (await context.newPage());
          await page.goto(this.url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
        }

        await this._bringToFront(page);
        await page.waitForTimeout(2_000);

        const initialInspection = await this._inspectPageState(page);
        if (initialInspection.state === 'ready') {
          return {
            authenticated: true,
            connectionMode: 'isolated',
            state: 'ready',
            windowOpen: false,
            browserChannel: this._resolvedChannel,
            url: initialInspection.url,
            profileDir: this.profileDir,
            message: 'Already signed into Google Flow Music. Session is ready.',
          };
        }

        if (!waitForLogin) {
          this._loginContext = context;
          keepOpen = true;
          return {
            authenticated: false,
            connectionMode: 'isolated',
            state: 'login_window_open',
            windowOpen: true,
            browserChannel: this._resolvedChannel,
            url: initialInspection.url,
            profileDir: this.profileDir,
            message:
              'Opened Google Flow Music in a dedicated persistent browser window and left it open. Complete Google sign-in in that window, then reply when done to continue.',
          };
        }

        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (page.isClosed()) {
            return {
              authenticated: false,
              connectionMode: 'isolated',
              state: 'window_closed',
              windowOpen: false,
              browserChannel: this._resolvedChannel,
              url: this.url,
              profileDir: this.profileDir,
              message: 'The Flow Music login window was closed before sign-in completed.',
            };
          }
          const inspection = await this._inspectPageState(page);
          if (inspection.state === 'ready') {
            return {
              authenticated: true,
              connectionMode: 'isolated',
              state: 'ready',
              windowOpen: false,
              browserChannel: this._resolvedChannel,
              url: inspection.url,
              profileDir: this.profileDir,
              message: 'Successfully signed into Google Flow Music. Session saved to persistent profile.',
            };
          }
          await page.waitForTimeout(2_000);
        }

        this._loginContext = context;
        keepOpen = true;
        return {
          authenticated: false,
          connectionMode: 'isolated',
          state: 'login_window_open',
          windowOpen: true,
          browserChannel: this._resolvedChannel,
          url: page.url(),
          profileDir: this.profileDir,
          message: `Still waiting for sign-in after ${Math.round(timeoutMs / 1000)}s. The browser window has been left open—finish signing in and let the assistant know when ready.`,
        };
      } finally {
        if (!keepOpen) {
          await this._closeContext(context);
        }
      }
    });
  }

  /**
   * Generate a game audio track on Google Flow Music and save it to `outputPath`.
   * @param {object} params
   * @param {string} params.prompt
   * @param {string} params.outputPath
   * @param {'bgm'|'ambient'|'stinger'|'sfx'} [params.assetType]
   * @param {boolean} [params.instrumental]
   * @param {boolean} [params.overwrite]
   * @param {number} [params.timeoutMs]
   * @param {boolean} [params.headless]
   * @param {boolean} [params.saveDebugArtifacts]
   */
  async generateAudio(params) {
    const {
      prompt,
      outputPath,
      assetType = 'bgm',
      instrumental = true,
      overwrite = true,
      timeoutMs = this.defaultTimeoutMs,
      headless = this.defaultHeadless,
      saveDebugArtifacts = process.env.FLOWMUSIC_DEBUG === '1',
    } = params;

    if (!prompt || !prompt.trim()) {
      throw new FlowMusicError('INVALID_PROMPT', 'Prompt must be a non-empty string.');
    }
    if (!outputPath || !outputPath.trim()) {
      throw new FlowMusicError('INVALID_OUTPUT_PATH', 'outputPath must be a non-empty path.');
    }

    const minBytes =
      assetType === 'stinger' || assetType === 'sfx'
        ? MIN_AUDIO_BYTES_SHORT
        : MIN_AUDIO_BYTES_DEFAULT;

    return this._withLock(async () => {
      const startedAt = Date.now();
      const session = await this._acquireSession({
        headless,
        preferMode: this.connectionMode,
        cdpTimeoutMs: 60_000,
      });
      const { page } = session;

      try {
        logStderr('info', 'Navigating to Google Flow Music', {
          url: this.url,
          assetType,
          connectionMode: session.mode,
        });
        await page.goto(this.url, { waitUntil: 'domcontentloaded', timeout: 60_000 });

        // Wait briefly for SPA hydration and check auth/composer state
        const readyDeadline = Date.now() + 20_000;
        let state = await this._inspectPageState(page);
        while (state.state === 'loading_or_unknown' && Date.now() < readyDeadline) {
          await page.waitForTimeout(1_000);
          state = await this._inspectPageState(page);
        }

        if (state.state === 'auth_required') {
          throw new FlowMusicError(
            'AUTH_REQUIRED',
            'Google Flow Music requires sign-in. Run the `open_flowmusic_login` tool to sign in interactively once, then retry `generate_game_audio`.',
            { url: state.url, profileDir: this.profileDir }
          );
        }

        if (state.state === 'verification_required') {
          throw new FlowMusicError(
            'VERIFICATION_REQUIRED',
            'Google Flow Music presented a human verification challenge. Complete it manually in a visible browser session (`open_flowmusic_login`) and try again.',
            { url: state.url }
          );
        }

        const composer = await this._findComposer(page);
        if (!composer) {
          const screenshot = saveDebugArtifacts
            ? await this._captureDebugScreenshot(page, 'composer-not-found')
            : null;
          throw new FlowMusicError(
            'COMPOSER_NOT_FOUND',
            'Could not locate the prompt input box on Flow Music. The UI may still be loading or may require sign-in.',
            { url: page.url(), debugScreenshot: screenshot }
          );
        }

        // Snapshot pre-existing audio sources and download buttons before submitting
        const previousAudioUrls = await this._snapshotExistingAudioUrls(page);
        const existingDownloadCount = await page
          .locator('a[download], button[aria-label*="download" i]')
          .count()
          .catch(() => 0);

        // Track real audio network responses arriving AFTER submission
        /** @type {Array<{ buffer: Buffer, mimeType: string, url: string, filename: string, formatInfo: { format: string, ext: string, mimeType: string } }>} */
        const capturedNetworkAudio = [];
        const fetchedFullUrls = new Set();
        let submissionStarted = false;

        const responseHandler = async (response) => {
          if (!submissionStarted) return;
          try {
            const url = response.url();
            if (previousAudioUrls.has(url)) return;
            const status = response.status();
            if (status < 200 || status >= 300) return;

            const headers = response.headers();
            const contentType = (headers['content-type'] || '').toLowerCase();
            const disposition = headers['content-disposition'] || '';

            // Strictly ignore video, image, text, and web asset responses (e.g., silent VP9 cover loops)
            if (
              contentType.startsWith('video/') ||
              contentType.startsWith('image/') ||
              contentType.startsWith('text/') ||
              contentType.startsWith('font/') ||
              contentType.includes('json') ||
              contentType.includes('javascript')
            ) {
              return;
            }

            const isAudioHeader =
              contentType.startsWith('audio/') ||
              /\.(mp3|wav|ogg|m4a|flac|aac)(\?|$)/i.test(url) ||
              /filename=.*\.(mp3|wav|ogg|m4a|flac|aac)/i.test(disposition);

            if (!isAudioHeader) return;

            let body = null;
            // If browser requested a 206 Partial Content Range slice, fetch the complete file cleanly
            if (status === 206 || headers['content-range']) {
              if (fetchedFullUrls.has(url)) return;
              fetchedFullUrls.add(url);
              const fullRes = await page.request.get(url).catch(() => null);
              if (fullRes && fullRes.ok()) {
                body = await fullRes.body();
              } else {
                body = await response.body();
              }
            } else {
              body = await response.body();
            }

            if (!body || body.length < minBytes) return;

            const filenameMatch = disposition.match(/filename="?([^";]+)"?/i);
            const filenameHint = filenameMatch ? filenameMatch[1] : url.split('?')[0];
            const formatInfo = detectAudioFormat(body, contentType, filenameHint);
            if (!formatInfo) return;

            logStderr('info', 'Captured audio response over network', {
              url: url.slice(0, 120),
              bytes: body.length,
              format: formatInfo.format,
              status,
            });

            capturedNetworkAudio.push({
              buffer: body,
              mimeType: formatInfo.mimeType,
              url,
              filename: filenameHint,
              formatInfo,
            });
          } catch {
            // Ignore streaming/aborted responses that cannot be buffered
          }
        };

        page.on('response', responseHandler);

        let instrumentalToggleActivated = false;
        if (instrumental) {
          instrumentalToggleActivated = await this._enableInstrumentalToggle(page);
        }

        submissionStarted = true;
        logStderr('info', 'Submitting music generation prompt', {
          promptLength: prompt.length,
          instrumentalToggleActivated,
        });
        await this._submitPrompt(page, composer, prompt.trim());

        // Poll for completion using 3 complementary capture strategies
        const deadline = Date.now() + timeoutMs;
        let captured = null;
        let captureMethod = null;

        while (Date.now() < deadline && !captured) {
          // 1. Network-intercepted audio buffer (fastest & highest fidelity)
          if (capturedNetworkAudio.length > 0) {
            const latest = capturedNetworkAudio[capturedNetworkAudio.length - 1];
            captured = {
              buffer: latest.buffer,
              formatInfo: latest.formatInfo,
              source: latest.url,
            };
            captureMethod = 'network_response';
            break;
          }

          // 2. Native UI Download trigger (preferred once Track card finishes rendering)
          const uiDownload = await this._tryUiDownload(page, existingDownloadCount);
          if (uiDownload && uiDownload.buffer.length >= minBytes) {
            const formatInfo = detectAudioFormat(uiDownload.buffer, '', uiDownload.filename);
            if (formatInfo) {
              captured = {
                buffer: uiDownload.buffer,
                formatInfo,
                source: uiDownload.filename,
              };
              captureMethod = 'ui_download';
              break;
            }
          }

          // 3. Newly populated DOM <audio> source fetch (handles blob: URLs)
          const domAudio = await this._tryDomAudioFetch(page, previousAudioUrls);
          if (domAudio && domAudio.buffer.length >= minBytes) {
            const formatInfo = detectAudioFormat(domAudio.buffer, domAudio.mimeType, domAudio.sourceUrl);
            if (formatInfo) {
              captured = {
                buffer: domAudio.buffer,
                formatInfo,
                source: domAudio.sourceUrl,
              };
              captureMethod = 'dom_audio_fetch';
              break;
            }
          }

          // Check mid-flight if redirected to auth/verification
          const midState = await this._inspectPageState(page);
          if (midState.state === 'auth_required' || midState.state === 'verification_required') {
            throw new FlowMusicError(
              midState.state === 'auth_required' ? 'AUTH_REQUIRED' : 'VERIFICATION_REQUIRED',
              midState.reason,
              { url: midState.url }
            );
          }

          await page.waitForTimeout(2_000);
        }

        page.off('response', responseHandler);

        if (!captured) {
          const screenshot = saveDebugArtifacts
            ? await this._captureDebugScreenshot(page, 'generation-timeout')
            : null;
          throw new FlowMusicError(
            'GENERATION_TIMEOUT',
            `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for generated audio from Google Flow Music.`,
            { url: page.url(), debugScreenshot: screenshot }
          );
        }

        const { finalPath, extensionAdjusted } = resolveFinalOutputPath(
          outputPath,
          captured.formatInfo.ext
        );
        await writeFileAtomically(finalPath, captured.buffer, overwrite);

        const elapsedMs = Date.now() - startedAt;
        logStderr('info', 'Saved generated game audio', {
          finalPath,
          bytes: captured.buffer.length,
          format: captured.formatInfo.format,
          captureMethod,
          elapsedMs,
        });

        return {
          savedPath: finalPath,
          requestedPath: path.resolve(outputPath),
          extensionAdjusted,
          detectedFormat: captured.formatInfo.format,
          mimeType: captured.formatInfo.mimeType,
          sizeBytes: captured.buffer.length,
          captureMethod,
          connectionMode: session.mode,
          assetType,
          instrumentalToggleActivated,
          elapsedMs,
          promptUsed: prompt.trim(),
        };
      } catch (err) {
        if (err instanceof FlowMusicError) throw err;
        const screenshot =
          page && saveDebugArtifacts
            ? await this._captureDebugScreenshot(page, 'unexpected-error')
            : null;
        throw new FlowMusicError(
          'AUTOMATION_ERROR',
          err instanceof Error ? err.message : String(err),
          { debugScreenshot: screenshot }
        );
      } finally {
        await session.release({ closeCreatedPage: true });
      }
    });
  }
}
