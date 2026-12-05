# Flow Music Game Audio (`flowmusic-game-audio`)

An **unofficial, fan-made Antigravity Marketplace-compliant plugin** that connects your game workspace to **Google Flow Music** (`https://www.flowmusic.app/session?t=true`) via a local stdio MCP server.

> **Disclaimer**: This is an independent community / fan-made plugin and is not officially affiliated with or endorsed by Google or Google Flow Music.

Instead of generating generic music in isolation, the plugin inspects your active game workspace — detecting your **game engine, genre, visual aesthetic, scenes/levels, and existing audio setup** — crafts cohesive game-audio prompts, downloads validated audio assets directly into your project, and integrates them into your codebase.

---

## Features

- **Automatic Workspace Context Analysis**: Detects Phaser 3, PixiJS, Three.js, Vite/HTML5 Canvas, Unity, Godot 4, Unreal Engine, Pygame, LÖVE2D, and Bevy projects, plus art style and scene context.
- **Game-Audio Prompt Engineering**: Produces instrumental, seamlessly loopable BGM, ambient beds, and crisp stingers matched to your game's era, tempo, and mood.
- **Resilient Local MCP Server**: Uses Playwright with a persistent Chromium profile and 3-tier audio capture (network response interception, native UI download, and DOM `<audio>` fetch) with binary magic-byte validation and atomic file writes.
- **Persistent Audio Standards**: Enforces consistent `snake_case` naming (`bgm_*`, `amb_*`, `stinger_*`, `sfx_*`), engine-idiomatic folder layouts, autoplay-safe web playback, and clean gain staging.

---

## Directory Structure

```text
flowmusic-game-audio/
├── plugin.json                   # Strict Antigravity plugin manifest
├── mcp_config.json               # Local stdio MCP server configuration
├── README.md                     # Setup, usage, and troubleshooting guide
├── LICENSE                       # MIT License
├── .gitignore                    # Ignores node_modules, logs, and browser profiles
├── assets/
│   └── logo.png                  # Marketplace icon with FAN-MADE ribbon
├── rules/
│   └── audio-standards.md        # Persistent game audio naming & integration rules
├── skills/
│   └── game-audio/
│       └── SKILL.md              # Workspace analysis -> prompt -> MCP -> code integration
└── mcp-server/
    ├── package.json              # ES Module config & dependencies
    ├── index.js                  # Local stdio MCP server entry point
    └── flowmusic-client.js       # Playwright automation for Google Flow Music
```

---

## Prerequisites

- **Node.js** `>= 18.18.0` (Node 20+ or 22+ recommended)
- **Playwright Chromium** browser binary
- A **Google account** with access to [Google Flow Music](https://www.flowmusic.app/session?t=true)

---

## Installation & Setup

### Quick Install via Antigravity CLI (Recommended)

```bash
agy plugin install https://github.com/phil-on1407/google-flow-music-connector
cd ~/.gemini/config/plugins/flowmusic-game-audio/mcp-server
npm install && npm run setup
```

### Manual / Local Development Setup

#### 1. Install MCP Server Dependencies & Chromium

```bash
cd mcp-server
npm install
npm run setup   # Runs: npx playwright install chromium
```

#### 2. Install the Plugin in Antigravity

Choose either **Global Installation** (available across all workspaces) or **Workspace Registration**:

**Option A — Global Plugin Directory (Recommended)**
Copy or symlink this folder into your global Antigravity plugins directory:

```bash
ln -s /path/to/flowmusic-game-audio ~/.gemini/config/plugins/flowmusic-game-audio
```

Antigravity discovers `~/.gemini/config/plugins/flowmusic-game-audio/plugin.json` automatically without a restart.

**Option B — Workspace-Scoped Registration**
Add an entry to `.agents/plugins.json` inside your game repository:

```json
{
  "entries": [
    {
      "path": "/path/to/flowmusic-game-audio"
    }
  ]
}
```

### 3. Connect Your Google Flow Music Session

Choose either **Option A (Recommended — reuse your already logged-in default Google Chrome)** or **Option B (Isolated persistent profile)**:

**Option A — Connect to Your Default Google Chrome (No Re-Login)**
1. In your regular Google Chrome (Chrome 144+), open `chrome://inspect/#remote-debugging`.
2. Check **"Allow remote debugging for this browser instance"**.
3. Ask Antigravity: *"Connect to my Google Flow Music"* (triggers `open_flowmusic_login`).
4. Click **Allow** on Chrome's native permission dialog — the MCP server reuses your existing Google login directly and never closes your Chrome browser.

**Option B — Isolated Persistent Profile**
If you prefer not to enable remote debugging on your daily Chrome, ask Antigravity to run `open_flowmusic_login` with `mode: "isolated"`. Sign into Google once in the dedicated window; cookies persist in `${PLUGIN_DATA}/browser-profile`.

---

## Usage Examples

Once installed and enabled, ask Antigravity naturally inside any game project:

- *"Analyze my game project and generate a looping main menu theme, then wire it into my start screen."*
- *"Create an intense 16-bit boss battle BGM for Stage 3 and hook it up with a crossfade in `AudioManager`."*
- *"Design a cohesive 3-track soundtrack (overworld exploration, dungeon ambience, victory stinger) matching my game's cyberpunk art style."*
- *"Audit my existing audio files for naming consistency."*

---

## MCP Tools Reference

The local MCP server (`flowmusic-audio`) exposes four tools:

| Tool | Purpose |
| :--- | :--- |
| `generate_game_audio` | Submits a crafted prompt to Flow Music, captures and validates the audio binary, saves it to `outputPath` (adjusting extension if needed), and returns `savedPath` + metadata. |
| `check_flowmusic_session` | Verifies whether the persistent Chromium profile is currently signed into Flow Music and ready. |
| `open_flowmusic_login` | Opens a visible Chromium window at Flow Music for one-time interactive Google sign-in. |
| `list_project_audio` | Recursively audits a game workspace for existing audio assets and checks `bgm_*` / `amb_*` / `stinger_*` / `sfx_*` naming compliance. |

### Environment Variables (`mcp_config.json`)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `FLOWMUSIC_PROFILE_DIR` | `${PLUGIN_DATA}/browser-profile` | Persistent Chromium profile directory storing your Flow Music login session. Falls back to `mcp-server/.browser-profile` when run standalone. |
| `FLOWMUSIC_URL` | `https://www.flowmusic.app/session?t=true` | Target Google Flow Music session URL. |
| `FLOWMUSIC_HEADLESS` | `false` | Run Chromium headless (`true`) or visible (`false`). Keeping `false` initially makes login/verification transparent; switch to `true` after signing in if preferred. |
| `FLOWMUSIC_TIMEOUT_MS` | `240000` | Maximum wait time (in ms) for music generation and download (default: 4 minutes). |
| `FLOWMUSIC_DEBUG` | `0` | Set to `1` to enable verbose stderr logs and save diagnostic screenshots on failure under `logs/`. |

---

## Troubleshooting

### `BROWSER_MISSING`: Playwright Chromium is not installed
Run inside `mcp-server/`:
```bash
npx playwright install chromium
```

### `AUTH_REQUIRED` or `VERIFICATION_REQUIRED`
Your persistent browser session has expired, has not been signed in yet, or triggered a verification prompt.
- Ask Antigravity to run `open_flowmusic_login` (or set `FLOWMUSIC_HEADLESS=false`) and complete Google sign-in / verification interactively in the visible Chromium window.

### `COMPOSER_NOT_FOUND` or `GENERATION_TIMEOUT`
- Flow Music can take 30–120+ seconds per track under heavy load. Retry with a higher `timeoutMs` (e.g., `300000`).
- Enable `FLOWMUSIC_DEBUG=1` (or pass `saveDebugArtifacts: true`) to capture a full-page diagnostic screenshot in the `logs/` directory and verify whether the Flow Music UI layout or sign-in banner changed.

### Web game audio does not play automatically on load
Modern browsers block audio playback until a user gesture occurs. Ensure your `AudioManager` unlocks `AudioContext` / calls `.play()` on the first `pointerdown` or `keydown` event (as enforced in `rules/audio-standards.md`).

### File extension differs from requested `.mp3`
If Google Flow Music returns WAV, OGG, or M4A audio bytes when `.mp3` was requested, the server validates the binary header and saves the file with the true container extension so game engines never fail to decode it. Always inspect and wire the returned `savedPath`.

---

## License

Released under the [MIT License](./LICENSE). Please ensure your use of audio generated via Google Flow Music complies with Google Flow Music's Terms of Service and licensing tier for your project.
