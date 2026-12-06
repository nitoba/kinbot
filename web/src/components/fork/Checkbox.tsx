// fork: the app's checkbox and radio, in place of the browser's. A real <input> sits under a drawn box and keeps the
// click, the Space key, the group's arrow keys, the form value and the name a screen reader reads; the box is what is
// seen. It is the size of the box only, so the caller keeps its own <label> and layout around it. The tick draws
// itself in, the dot grows, the box dips when pressed (fork-controls.css); a reduced-motion preference makes it instant.
import { clsx } from "clsx";
import { Check } from "lucide-react";
import type { InputHTMLAttributes } from "react";

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "size"> & { boxClassName?: string };

export function Checkbox({ className, boxClassName, ...input }: Props) {
  return (
    <span className={clsx("kin-check", className)}>
      <input {...input} type="checkbox" />
      <span aria-hidden="true" className={clsx("kin-check-box", boxClassName)}>
        <Check size={13} strokeWidth={3.2} />
      </span>
    </span>
  );
}

export function Radio({ className, boxClassName, ...input }: Props) {
  return (
    <span className={clsx("kin-check kin-radio", className)}>
      <input {...input} type="radio" />
      <span aria-hidden="true" className={clsx("kin-check-box", boxClassName)} />
    </span>
  );
}
