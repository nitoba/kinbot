# Kinbot app simulation

A live, scripted simulation of the Kinbot app, built with real DOM and CSS. No network, no LLM, no canvas, no iframe.

```astro
---
import AppSim from '../components/sim/AppSim';
---
<div class="sim-slot" data-sim-slot="home">
  <AppSim client:visible={{ rootMargin: '300px' }} scene="home" locale={locale} />
</div>
```

- `scene`: `home` (Home window, 1440 wide native), `room` (the 14:00 room: conversation, Trip plan and a flush Bot map section, 860 wide), `connect` (onboarding step 2 with Porcelana, 800 wide; a 350 wide phone layout for narrow AND tall slots, i.e. below 520 px wide and taller than 0.9 x its width).
- `locale`: `'en' | 'pt-BR'`. Every string is in `copy.ts`.
- `active` (optional): force active or paused. Default: the closest `.sim-slot[data-active]` if the attribute exists, else at least 40% of the slot visible.
- The root fills its slot (`width/height: 100%`). The stage is scaled by WIDTH (`slot width / native width`) and its height is `slot height / scale`, so every scene covers the slot at any aspect ratio and its flex layout absorbs the difference in the main area (chat thread, plan/map column, home cards, provider list), never in a blank band. The slot owns the box, the frame and the radius: scenes draw no outer card of their own (room, connect are flush; home keeps the app's inset shell).
- Clicking something that is not interactive in the simulation does nothing: there is no toast, hint or tooltip.
- Home: the panel button next to the wordmark collapses the sidebar to a 64 px icon rail (240 ms ease-out) and back. That state lives in the scene component, outside the engine, so the loop restart never resets it.
- Plays only while active and the tab is visible; resumes where it left off. `prefers-reduced-motion: reduce` shows the finished state and never loops; interactions still work, with instant swaps.

## Layout

| File | Role |
| --- | --- |
| `AppSim.tsx` | entry: scene switch, scaling, a11y root |
| `engine.ts` | deterministic clock + reducer driver: script events, queued reactions, loop with fade, `seek` |
| `script.ts` | the timed events per scene (plain data, strings through `t`) |
| `model/*.ts` | typed state and reducer per scene (`home`, `room`, `connect`), shared message helpers in `common.ts` |
| `scenes/*.tsx`, `parts/*` | the UI: scenes assemble shared parts (Character, NeedCard, ToolRow, StatusPill, BotMap...) |
| `copy.ts`, `replies.ts` | copy in both locales, keyword reply rules |
| `../../styles/sim.css` | all styles, scoped under `.sim-root`, tokens for dark and light |

## Development

- `?simtime=<ms>` (dev only) freezes a scene at that simulated time; `window.__sim.<scene>.seek(ms)`, `.state()`, `.clock()` do the same from the console.
- To add a scene: a model in `model/`, a script in `script.ts`, a scene in `scenes/`, an entry in `AppSim.tsx` (`NATIVE`) and the `a11y.*` copy key.
