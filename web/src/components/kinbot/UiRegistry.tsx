// (#204) The registry json-render draws a spec with: one component per type of the catalog, and none for anything else (the
// renderer draws nothing for a type that isn't here, so a card that asked for a piece Kinbot doesn't have cannot get it). The
// card's own parts (header, footer, buttons) are drawn by `UiCard`, which owns the answer; here `Card` only lays them out.
import type { ComponentRegistry, ComponentRenderProps } from "@json-render/react";
import { UiChoice, UiOption, UiTextField, UiToggle, type ChoiceOption } from "./UiFields";
import {
  UiBadge,
  UiBarList,
  UiChartPiece,
  UiDivider,
  UiGrid,
  UiGroup,
  UiImage,
  UiLink,
  UiList,
  UiNote,
  UiProgress,
  UiStack,
  UiSteps,
  UiStat,
  UiTable,
  UiText,
} from "./UiPieces";
import { UiCardShell } from "./UiCardShell";
import { useUiCard } from "./uiContext";

type Props = ComponentRenderProps<Record<string, any>>;
const keyOf = (element: Props["element"]) => String(element.props.elementKey ?? "");

function Choice({ element, children }: Props) {
  const { spec } = useUiCard();
  const options: ChoiceOption[] = (spec.elements[keyOf(element)]?.children ?? []).flatMap((key) => {
    const node = spec.elements[key];
    return node ? [{ key, props: node.props }] : [];
  });
  return (
    <UiChoice props={element.props} options={options}>
      {children}
    </UiChoice>
  );
}

export const UI_REGISTRY: ComponentRegistry = {
  Card: ({ element, children }: Props) => <UiCardShell props={element.props}>{children}</UiCardShell>,
  Stack: ({ element, children }: Props) => <UiStack props={element.props}>{children}</UiStack>,
  Grid: ({ element, children }: Props) => <UiGrid props={element.props}>{children}</UiGrid>,
  Group: ({ element, children }: Props) => <UiGroup props={element.props}>{children}</UiGroup>,
  Divider: () => <UiDivider />,
  Text: ({ element }: Props) => <UiText props={element.props} />,
  Stat: ({ element }: Props) => <UiStat props={element.props} />,
  Badge: ({ element }: Props) => <UiBadge props={element.props} />,
  Note: ({ element }: Props) => <UiNote props={element.props} />,
  Progress: ({ element }: Props) => <UiProgress props={element.props} />,
  BarList: ({ element }: Props) => <UiBarList props={element.props} />,
  Chart: ({ element }: Props) => <UiChartPiece props={element.props} />,
  Steps: ({ element }: Props) => <UiSteps props={element.props} />,
  Table: ({ element }: Props) => <UiTable props={element.props} />,
  List: ({ element }: Props) => <UiList props={element.props} />,
  Image: ({ element }: Props) => <UiImage props={element.props} />,
  Link: ({ element }: Props) => <UiLink props={element.props} />,
  Choice,
  Option: ({ element, children }: Props) => (
    <UiOption props={element.props} elementKey={keyOf(element)}>
      {children}
    </UiOption>
  ),
  Toggle: ({ element }: Props) => <UiToggle props={element.props} />,
  TextField: ({ element }: Props) => <UiTextField props={element.props} />,
};
