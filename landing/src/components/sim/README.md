# Kinbot app simulation

A live, scripted simulation of the Kinbot app, built with real DOM and CSS. No network, no LLM, no canvas, no iframe.

```astro
---
import AppSim from '../components/sim/AppSim';
---
<div class="sim-slot" data-sim-slot="connect">
  <AppSim client:visible={{ rootMargin: '300px' }} scene="connect" locale={locale} />
</div>
```

- `scene`: `connect` (onboarding step 2 with Porcelana, 800 wide; a 350 wide phone layout for narrow AND tall slots, i.e. below 520 px wide and taller than 0.9 x its width), in the Install section's second step. Home and the 14:00 room were simulated too until 0.4; the page now shows real screenshots of the app there.
- `locale`: `'en' | 'pt-BR'`. Every string is in `copy.ts`.
- `active` (optional): force active or paused. Default: the closest `.sim-slot[data-active]` if the attribute exists, else at least 40% of the slot visible.
- The root fills its slot (`width/height: 100%`). The stage is scaled by WIDTH (`slot width / native width`) and its height is `slot height / scale`, so the scene covers the slot at any aspect ratio and its flex layout absorbs the difference in the provider list, never in a blank band. The slot owns the box, the frame and the radius: the scene draws no outer card of its own.
- Clicking something that is not interactive in the simulation does nothing: there is no toast, hint or tooltip.
- Plays only while active and the tab is visible; resumes where it left off. `prefers-reduced-motion: reduce` shows the finished state and never loops; interactions still work, with instant swaps.

## Layout

| File | Role |
| --- | --- |
| `AppSim.tsx` | entry: scene switch, scaling, a11y root |
| `engine.ts` | deterministic clock + reducer driver: script events, queued reactions, loop with fade, `seek` |
| `script.ts` | the timed events per scene (plain data, strings through `t`) |
| `model/*.ts` | typed state and reducer per scene (`connect`), the shared base state in `common.ts` |
| `scenes/*.tsx`, `parts/*` | the UI: scenes assemble shared parts (Character, Bits) |
| `copy.ts` | copy in both locales |
| `../../styles/sim.css` | all styles, scoped under `.sim-root`, tokens for dark and light |

## Development

- `?simtime=<ms>` (dev only) freezes a scene at that simulated time; `window.__sim.<scene>.seek(ms)`, `.state()`, `.clock()` do the same from the console.
- To add a scene: a model in `model/`, a script in `script.ts`, a scene in `scenes/`, an entry in `AppSim.tsx` (`NATIVE`) and the `a11y.*` copy key.
