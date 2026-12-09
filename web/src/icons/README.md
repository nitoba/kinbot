# Kinbot icons

The app's own icon set: chubby, filled, two tones, drawn on a 24 px grid. One module per icon, so a build keeps only
the icons it imports.

```tsx
import { CalendarDaysIcon } from "../icons";

<CalendarDaysIcon size={16} />              // decorative: aria-hidden
<CalendarDaysIcon size={16} title="Date" /> // informative: role="img" and a <title>
```

- `size` sets width and height (default 24). `className`, `style`, `ref`, `aria-*`, `data-*` and event props go to the `<svg>`.
- An icon with no `title` and no `aria-label` is hidden from assistive tech. An icon-only button still needs its own `aria-label`.
- Every svg carries `class="kin-icon"` and `data-icon="<name>"` (for example `data-icon="calendar-days"`). Styles and tests find an icon by that, never by its shape.
- Colour comes from `currentColor`: the detail tone at full strength, the body tone at half. Retune one place with `--kbs-detail`, `--kbs-body` and the matching `-opacity` variables.
- `className="kin-icon-solid"` is the "on" state of a toggle (a favourite star, a stop square, a play triangle): the body is as strong as the detail, so the icon reads as one solid shape. Filled icons have no `strokeWidth`, `fill` or `absoluteStrokeWidth`.
- A component that takes an icon as a prop types it `IconComponent`.
- The official GitHub mark is `BrandGithubIcon`: one colour, never recoloured in two tones.

`create-icon.tsx` is the shared shell. Each icon file calls `createIcon` with `/* @__PURE__ */`, which is what lets the
bundler drop the icons nobody imports. Keep that annotation on every new icon.
