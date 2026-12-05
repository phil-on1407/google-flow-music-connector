---
trigger: always_on
description: Persistent game audio naming, folder layout, mixing, and engine integration guidelines.
---

# Game Audio Naming & Integration Standards

Apply these standards whenever creating, organizing, or integrating audio assets in a game workspace.

## 1. File Naming Convention

Use lowercase `snake_case` with a semantic category prefix and descriptive scene/action tokens:

| Category | Prefix | Pattern | Examples |
| :--- | :--- | :--- | :--- |
| Looping Music | `bgm_` | `bgm_<scene_or_state>[_<variant>].<ext>` | `bgm_main_menu.mp3`, `bgm_forest_explore.ogg`, `bgm_boss_phase2.mp3` |
| Environment Bed | `amb_` | `amb_<biome_or_weather>.<ext>` | `amb_neon_rain.ogg`, `amb_cavern_wind.mp3` |
| Musical Cue | `stinger_` | `stinger_<event>.<ext>` | `stinger_victory.mp3`, `stinger_game_over.mp3`, `stinger_level_up.mp3` |
| Sound Effect | `sfx_` | `sfx_<domain>_<action>[_<n>].<ext>` | `sfx_ui_click.wav`, `sfx_combat_hit_01.wav` |

- Avoid spaces, uppercase letters, version junk (`final_v3_REAL`), or ambiguous names (`song1.mp3`, `music.mp3`).
- When iterating on an existing track that should not be overwritten, append `_v2`, `_v3`, or `_alt` (e.g., `bgm_boss_stage_v2.mp3`).
- Always wire the exact `savedPath` returned by `generate_game_audio` into code — never assume `.mp3` if the server detected and saved `.wav`, `.ogg`, or `.m4a`.

## 2. Project Folder Placement

Always inspect the workspace first and follow existing audio directories. If no audio folder exists yet, create the idiomatic location for the detected game engine:

- **Web / Vite / Next / React / Phaser / PixiJS / Three.js / Canvas**:
  - `public/audio/` (static URL serving) or `src/assets/audio/` (bundler-imported assets).
- **Unity**:
  - `Assets/Audio/Music/`, `Assets/Audio/Ambience/`, `Assets/Audio/Stingers/`, `Assets/Audio/SFX/`
- **Godot 4**:
  - `assets/audio/music/`, `assets/audio/ambience/`, `assets/audio/sfx/` (referenced via `res://...`)
- **Unreal Engine**:
  - `Content/Audio/Music/`, `Content/Audio/Ambience/`, `Content/Audio/SFX/`
- **Pygame / LÖVE2D / Bevy / Raylib**:
  - `assets/audio/music/` and `assets/audio/sfx/` (or `assets/audio/`)

## 3. Production & Mix Standards

- **Instrumental by default**: Game BGM and ambience must be instrumental (`no vocals`) unless the user explicitly asks for lyrics or vocal tracks.
- **Loop readiness**: BGM and ambient beds must be requested as seamlessly loopable with steady mix dynamics and no dramatic silence at the start/end.
- **Gain staging defaults** (leave headroom for SFX and UI feedback):
  - `bgm`: `0.35` – `0.50` linear gain (`-9 dB` to `-6 dB` relative to SFX; target around `-14 LUFS` perceived)
  - `amb`: `0.20` – `0.35` linear gain
  - `stinger`: `0.60` – `0.75` linear gain (duck active BGM while playing)
  - `sfx`: `0.70` – `0.90` linear gain

## 4. Code Integration Guardrails

- **Respect browser autoplay policies**: In web games, unlock `AudioContext` or start BGM only after the first user interaction (`pointerdown`, `keydown`, or `click`) and swallow rejected `.play()` promises gracefully.
- **Prevent overlapping tracks**: Stop or crossfade (`500 ms` – `1500 ms`) the current BGM track before starting a new scene's music.
- **Preload critical assets**: Load menu, gameplay, and UI audio during the engine's preload/boot phase rather than blocking active gameplay frames.
- **Expose user controls**: Wire BGM and SFX volume/mute state through a centralized `AudioManager` (and persist mute/volume preferences when the project already stores user settings).
- **Clean teardown**: Stop looping audio sources and release buffers when scenes destroy or tests exit.
