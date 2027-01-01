"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { Toggle as TogglePrimitive } from "radix-ui";
import * as React from "react";
import { cn } from "../../utils/cn";

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-1 rounded-full text-sm font-medium whitespace-nowrap transition-colors outline-none cursor-pointer " +
    "hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-50 " +
    "focus-visible:ring-3 focus-visible:ring-ring/50 " +
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    variants: {
      variant: {
        /** Quiet when off, accent when on (sort columns). */
        default:
          "bg-transparent text-muted-foreground data-[state=on]:bg-accent data-[state=on]:text-accent-foreground",
        /** Bordered pill, filled with the primary colour when on (filter chips). */
        pill: "rounded-full border bg-transparent text-muted-foreground data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:hover:bg-primary/90",
        outline:
          "border border-input bg-transparent shadow-xs data-[state=on]:bg-accent data-[state=on]:text-accent-foreground"
      },
      size: {
        default: "h-8 min-w-8 px-2.5",
        sm: "h-7 min-w-7 px-2.5 text-xs",
        xs: "h-6 min-w-6 px-2 text-xs"
      }
    },
    defaultVariants: { variant: "default", size: "default" }
  }
);

/** shadcn/ui Toggle on Radix: a button that stays pressed (aria-pressed). */
function Toggle({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Toggle, toggleVariants };
