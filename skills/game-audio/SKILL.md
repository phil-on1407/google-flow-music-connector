---
name: game-audio
description: >-
  Inspect the active game workspace to understand its genre, art style, theme,
  game engine, scenes, and folder structure, then craft tailored music prompts,
  generate audio assets via the Google Flow Music MCP server, and integrate
  them directly into the project codebase. Use whenever the user asks to create
  game music, BGM, boss themes, ambient soundscapes, audio stingers, or full
  soundtracks for a game project.
---

# Context-Aware Game Audio Workflow

Follow this end-to-end procedure whenever the user asks to create or integrate game music and audio assets. Never generate generic music blindly — always anchor your sonic direction, file layout, and code integration to the active workspace.

---

## Phase 1: Automatic Workspace Context Inspection

Before crafting any prompt or calling an MCP tool, inspect the active workspace to build a **Game Audio Profile**:

1. **Detect Game Engine & Tech Stack** — check root manifests and project files:
   - `package.json`: identify `phaser`, `pixi.js`, `three`, `@babylonjs/core`, `kaplay`/`kaboom`, `excalibur`, `howler`, `tone`, `vite`, `next`, `react`, or vanilla HTML5 `<canvas>`.
   - `project.godot`: Godot Engine (check version and existing `autoload` singletons).
   - `ProjectSettings/ProjectVersion.txt`, `Assets/`, `*.csproj`: Unity.
   - `*.uproject`: Unreal Engine.
   - `Cargo.toml`: Rust (`bevy`, `macroquad`, `ggez`).
   - `pyproject.toml` / `requirements.txt` / `*.py`: Python (`pygame`, `arcade`, `panda3d`).
   - `main.lua` / `conf.lua`: LÖVE2D.
2. **Identify Genre, Art Style, Theme & Scenes**:
   - Read `README.md`, game design docs (`GDD.md`, `DESIGN.md`), and key source files (scene list, level configs, player/enemy/boss definitions, title screen, CSS/shader palettes, or sprite folder names).
   - Extract:
     - **Genre & pacing**: e.g., fast-paced bullet-hell roguelike, cozy pixel farming sim, turn-based tactical RPG, cyberpunk platformer, atmospheric survival horror.
     - **Visual aesthetic / era**: e.g., 8-bit NES pixel art, 16-bit SNES, neon synthwave low-poly, hand-painted watercolor, grimdark 3D.
     - **Target scene(s)**: e.g., main menu, overworld exploration, dungeon, boss battle, shop, victory/game-over stinger.
3. **Audit Existing Audio Assets & Code**:
   - Call `list_project_audio` on the workspace root (or inspect the asset directories) to discover existing audio folders, formats, and naming patterns.
   - Search for existing audio managers (`AudioManager`, `SoundManager`, `MusicPlayer`, `Howl`, `AudioContext`, `this.sound`, `AudioStreamPlayer`, `AudioSource`) so you extend the project's real architecture instead of creating a duplicate system.
4. **Summarize the Profile Briefly**:
   - State the detected **Engine**, **Genre & Art Style**, **Target Audio Directory**, and **Planned Track(s)** in 3–5 concise lines before generating.

---

## Phase 2: Session Readiness & Prompt Engineering

### 2.1 Verify Flow Music Session (when uncertain)
- If this is the first audio generation in the conversation, optionally call `check_flowmusic_session` first.
- If `check_flowmusic_session` or `generate_game_audio` returns `AUTH_REQUIRED`, `REMOTE_DEBUGGING_REQUIRED`, or `VERIFICATION_REQUIRED`:
  1. Call `open_flowmusic_login` (default `mode: "default_chrome"`).
     - If the user has enabled Chrome remote debugging (`chrome://inspect/#remote-debugging`), this attaches straight to their **already logged-in default Google Chrome** (triggering Chrome's native **Allow** dialog) — no Google re-login needed.
     - If it returns `state: "remote_debugging_required"`, end your turn and show the user the 2 quick choices:
       - **Recommended (reuse your existing logged-in Chrome)**: Open `chrome://inspect/#remote-debugging` in Chrome, check **"Allow remote debugging for this browser instance"**, then reply to connect and click **Allow**.
       - **Alternative (separate isolated profile)**: Reply that you prefer an isolated browser window, and call `open_flowmusic_login({ mode: "isolated", waitForLogin: false })`.
  2. Never block for minutes with `waitForLogin: true`; always hand back to the user while they approve/sign in, then resume `generate_game_audio` on their reply.

### 2.2 Craft a High-Signal English Music Prompt
Always write the Flow Music prompt in **English**, even if the user spoke another language. Structure every prompt with four layers:

1. **Style & Instrumentation** (aligned to the workspace's art style & era)
2. **Scene Mood & Narrative Function** (aligned to the specific level/state)
3. **Tempo, Meter & Energy** (concrete BPM range, rhythmic feel, intensity)
4. **Game-Audio Production Directives** (mandatory technical suffix by asset type):
   - **BGM (`assetType: "bgm"`)**: `instrumental, no vocals, seamless loopable game soundtrack, consistent mix dynamics, no long silence or fade-out`
   - **Ambience (`assetType: "ambient"`)**: `instrumental, no vocals, atmospheric environmental soundscape bed, minimal melodic intrusion, seamless loopable game ambience`
   - **Stinger (`assetType: "stinger"`)**: `instrumental, no vocals, short decisive game music stinger, crisp resolution, clean ending`

### Genre-to-Soundtrack Prompt Reference

| Game Aesthetic / Genre | Instrumentation & Production Palette | Typical BPM |
| :--- | :--- | :--- |
| 8-bit / Retro Pixel Action | NES/Game Boy chiptune pulse waves, triangle bass, crisp noise percussion | 130–160 BPM |
| 16-bit JRPG / Adventure | SNES FM synth, warm strings, heroic brass leads, driving slap bass | 105–135 BPM |
| Cyberpunk / Sci-Fi Action | Analog synthwave arpeggios, punchy gated drums, gritty Reese bass, neon pads | 118–140 BPM |
| Dark Fantasy / Souls-like | Deep orchestral cellos, brooding brass swells, war taiko drums, haunting pipe organ | 85–125 BPM |
| Cozy / Puzzle / Farming | Acoustic fingerpicked guitar, warm Rhodes electric piano, marimba, soft brushed percussion | 75–102 BPM |
| Horror / Sci-Fi Survival | Sub-bass drones, bowed metallic textures, sparse dissonant piano, eerie spatial reverb | 60–80 BPM |
| Arcade Racing / Bullet Hell | High-octane eurobeat/drum-and-bass breakbeats, bright supersaw leads, frantic arps | 150–175 BPM |

### Multi-Track Soundtrack Cohesion
When generating a soundtrack pack (e.g., Menu + Explore + Combat + Boss + Victory), keep **shared sonic DNA** across every prompt:
- Reuse the same core instrument palette and era (e.g., all 16-bit SNES FM synth, or all dark cello + synth hybrid).
- Vary tempo, harmonic tension, and rhythmic density by gameplay state (e.g., Menu 92 BPM calm -> Explore 112 BPM curious -> Boss 148 BPM urgent).
- Generate tracks **one at a time sequentially** so browser automation remains stable.

---

## Phase 3: Path Planning & MCP Execution

1. Choose the destination path according to `rules/audio-standards.md` and the workspace's existing layout:
   - Use lowercase `snake_case` with semantic prefix: `bgm_*`, `amb_*`, `stinger_*`, or `sfx_*`.
   - Pass an **absolute path** to `outputPath` (e.g., `/abs/path/to/game/public/audio/bgm_boss_stage.mp3`).
   - If a file already exists at that path and the user didn't ask to replace it, either set `overwrite: false` or version the filename (`_v2`).
2. Call `generate_game_audio`:
   ```json
   {
     "prompt": "16-bit SNES chiptune and FM synth boss battle theme, frantic arpeggios, punchy bassline, tense heroic showdown, 148 BPM, driving 4/4 rhythm, instrumental, no vocals, seamless loopable game soundtrack, consistent mix dynamics",
     "outputPath": "/abs/path/to/workspace/public/audio/bgm_boss_stage.mp3",
     "assetType": "bgm",
     "instrumental": true
   }
   ```
3. **Inspect the tool result carefully**:
   - Read `savedPath`, `detectedFormat`, and `sizeBytes`.
   - Notice if `extensionAdjusted` is `true` (for example, Flow Music delivered `.wav` or `.m4a`, so the server saved `bgm_boss_stage.wav`). **Always use `savedPath` in all subsequent code integration.**

---

## Phase 4: Engine-Specific Code Integration

Integrate the downloaded audio file directly into the game project. Extend the existing audio manager if one exists; otherwise scaffold a clean, minimal manager matching the detected engine:

### Phaser 3
- Preload in the boot/preload scene:
  ```js
  this.load.audio('bgm_boss_stage', 'audio/bgm_boss_stage.mp3');
  ```
- Play with looping, headroom gain, and safe cleanup on scene transition:
  ```js
  if (!this.sound.get('bgm_boss_stage')?.isPlaying) {
    this.sound.stopAll();
    this.sound.play('bgm_boss_stage', { loop: true, volume: 0.4 });
  }
  ```

### Web / Vite / HTML5 Canvas / Three.js / PixiJS
- If the project uses `howler`, configure `new Howl({ src: [...], loop: true, volume: 0.4 })`.
- Otherwise, implement or update a lightweight `AudioManager` using `HTMLAudioElement` or Web Audio API that:
  - Unlocks playback on the first `pointerdown` / `keydown` event (autoplay-safe).
  - Supports `playBgm(key, { fadeMs: 800 })`, `playStinger(key)` (with temporary BGM ducking), `setMuted(bool)`, and `setVolume(level)`.
  - Uses the correct public/base URL (`import.meta.env.BASE_URL` for Vite when serving from `public/`).

### Godot 4 (GDScript)
- Reference via `res://...` path in an autoload `MusicManager.gd` using `AudioStreamPlayer`.
- Enable looping on the audio stream/import metadata and use `create_tween()` to crossfade `volume_db` smoothly between scenes.

### Unity (C#)
- Place under `Assets/Audio/Music/` (or project convention).
- Wire into an `AudioManager.cs` MonoBehaviour using dual `AudioSource` instances for smooth coroutine crossfades and `loop = true`, leaving `AudioClip` references serializable in the Inspector or loaded via the project's existing asset loader (`Resources` / `Addressables`).

### Pygame / LÖVE2D / Bevy
- **Pygame**: `pygame.mixer.music.load(...)`, `pygame.mixer.music.set_volume(0.4)`, `pygame.mixer.music.play(-1, fade_ms=800)`.
- **LÖVE2D**: `love.audio.newSource("assets/audio/bgm_boss_stage.mp3", "stream")` with `:setLooping(true)` and `:setVolume(0.4)`.
- **Bevy**: `AudioPlayer::new(asset_server.load("audio/bgm_boss_stage.ogg"))` with `PlaybackSettings::LOOP`.

---

## Phase 5: Verification & Handoff

Before finishing:
1. Confirm every generated audio file exists on disk and is non-empty.
2. If the project has a build, typecheck, or lint command (e.g., `npm run build`, `tsc --noEmit`), run it to ensure your audio integration introduces zero errors.
3. Provide a concise handoff summary to the user containing:
   - **Workspace Audio Profile** detected (engine, genre/style, target directory).
   - **Generated Asset(s)**: clickable file link(s), detected format, file size, and the exact prompt used.
   - **Code Integration**: clickable links to modified/created source files and any quick manual steps (e.g., Unity Inspector assignment or Godot import loop toggle if applicable).
