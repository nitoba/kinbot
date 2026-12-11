// A message of the person's own. The one that was just sent lifts from the composer into its place; any other just appears.
import { clsx } from "clsx";
import { useState, type HTMLAttributes } from "react";
import { claimSent } from "../../../lib/kinbot/justSent";

export function Sent({ where, className, ...rest }: HTMLAttributes<HTMLDivElement> & { where: string }) {
  const [lifts] = useState(() => claimSent(where));
  return <div {...rest} className={clsx(lifts ? "kin-lift" : "fade-up", className)} />;
}
