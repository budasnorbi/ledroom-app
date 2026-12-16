import { LucideInfo } from "lucide-react";
import { Tooltip } from "radix-ui";
import { FC } from "react";
import { cn } from "../../utils/cn";

/** A small info icon that explains something in a tooltip on hover or keyboard focus. */
export const InfoTip: FC<{ text: string; className?: string }> = ({ text, className }) => (
  <Tooltip.Provider delayDuration={150}>
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          aria-label="What it does"
          className={cn(
            "inline-flex items-center justify-center shrink-0 rounded-full text-muted-foreground hover:text-foreground cursor-help outline-none focus-visible:ring-2 focus-visible:ring-ring",
            className
          )}
          // a tooltip, not an action: a click must not reach a lane or a switch under it
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <LucideInfo className="size-3" aria-hidden />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content
          side="top"
          sideOffset={4}
          className="z-50 max-w-64 px-2.5 py-1.5 text-xs leading-snug border rounded-md shadow-md bg-popover text-popover-foreground"
        >
          {text}
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  </Tooltip.Provider>
);
