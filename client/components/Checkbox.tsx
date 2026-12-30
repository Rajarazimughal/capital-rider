
//
// Checkbox — Radix-backed checkbox: neutral box at rest, accent fill + lucide check when checked.
// props: all Radix CheckboxPrimitive.Root props (checked, onCheckedChange, disabled, name, aria-invalid)
// pair with Label for a clickable target
// <Checkbox checked={v} onCheckedChange={setV} />

import React, { forwardRef } from "react";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { Check } from "lucide-react";
import { cn } from "@/lib/cn";
import { haptic } from "./Haptic";

export const Checkbox = forwardRef<
  React.ElementRef<typeof CheckboxPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof CheckboxPrimitive.Root>
>(({ className, onCheckedChange, ...props }, ref) => (
  <CheckboxPrimitive.Root
    ref={ref}
    data-slot="checkbox"
    className={cn(
      // NEUTRAL at rest, exactly as RadioGroup rests — `border-border-strong`
      // is that component's token. The accent belongs to the CHECKED state
      // (below); an empty box has nothing to say yet.
      //
      // Wearing the accent at rest cost two things: a red-accented app drew
      // every empty checkbox in red, which reads as an error, and it collided
      // with the REAL error state (`aria-invalid:border-error`) so an invalid
      // box and a valid one looked the same. It also had no answer at the pale
      // end — this border IS the box when unchecked, so a white accent left a
      // 16px invisible void (1.00:1).
      //
      // `aspect-square` alongside h-4/w-4, as RadioGroup has: the pair are
      // usually in a flex row beside a Label, and it is the guard that keeps a
      // long label from squashing the box out of shape.
      "peer cursor-pointer aspect-square h-4 w-4 shrink-0 rounded-sm border border-border-strong",
      // The same as RadioGroup, so the two sibling controls answer a pointer
      // alike: the resting border DARKENS on hover, and a transition makes that
      // a fade rather than a snap. Darkens rather than lightens — the pair
      // shared a `hover:border-border` that took #d4d4d4 to #eeeeee, i.e. the
      // affordance got fainter under the cursor. `transition-colors` is paired
      // with the duration deliberately: a bare `duration-*` arms
      // `transition-property: all`, which makes every late style change animate.
      "transition-colors duration-100 hover:border-primary",
      "outline-none focus-visible:border-focus-ring",
      "focus-visible:ring-focus-ring/50 focus-visible:ring-[3px]",
      "disabled:cursor-not-allowed disabled:opacity-50",
      // Checked: a solid accent FILL with the glyph on top, and the border
      // moved onto the accent so the edge and the fill are one shape.
      //
      // The raw `--color-accent`, not the edge token, and the reason is the
      // glyph: this is a fill that CARRIES a foreground, so `text-accent-fg`
      // flips white/near-black against it and the pair is readable at any
      // lightness — the same contract `Button` has. RadioGroup is built
      // identically (its dot is this check), so the two controls say
      // "selected" in one visual language.
      // `not-aria-invalid` on the CHECKED border, because Tailwind emits
      // `data-*` AFTER `aria-*` at equal specificity (0,2,0), so a plain
      // `data-[state=checked]:border-accent` outranks `aria-invalid:border-error`
      // below and a checked INVALID control loses its error border entirely —
      // `aria-invalid:ring-error/20` sets a ring colour with no width utility,
      // so nothing else marks it either.
      "data-[state=checked]:not-aria-invalid:border-accent",
      "data-[state=checked]:bg-accent",
      "data-[state=checked]:text-accent-fg",
      "aria-invalid:border-error aria-invalid:ring-error/20",
      className,
    )}
    onCheckedChange={(checked) => {
      haptic("selection");
      onCheckedChange?.(checked);
    }}
    {...props}
  >
    <CheckboxPrimitive.Indicator
      data-slot="checkbox-indicator"
      className={cn("flex items-center justify-center text-current")}
    >
      <Check className="h-4 w-4" strokeWidth={3} />
    </CheckboxPrimitive.Indicator>
  </CheckboxPrimitive.Root>
));
Checkbox.displayName = CheckboxPrimitive.Root.displayName;
