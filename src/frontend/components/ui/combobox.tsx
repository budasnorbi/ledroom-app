"use client";

import { Combobox as ComboboxPrimitive } from "@base-ui/react";
import * as React from "react";

import { cn } from "@render/utils/cn";
import { CheckIcon, ChevronDownIcon, SearchIcon, XIcon } from "lucide-react";
import { Button } from "./button";

/**
 * The popup is placed against the whole input box (icon included), not the bare
 * text field inside it, so the list lines up with what the user sees as the input.
 */
const InputBoxContext = React.createContext<React.RefObject<HTMLDivElement | null> | null>(null);

const Combobox = ((props: ComboboxPrimitive.Root.Props<unknown>) => {
  const inputBox = React.useRef<HTMLDivElement>(null);
  return (
    <InputBoxContext.Provider value={inputBox}>
      <ComboboxPrimitive.Root {...props} />
    </InputBoxContext.Provider>
  );
}) as typeof ComboboxPrimitive.Root;

function ComboboxValue({ ...props }: ComboboxPrimitive.Value.Props) {
  return <ComboboxPrimitive.Value data-slot="combobox-value" {...props} />;
}

function ComboboxTrigger({ className, children, ...props }: ComboboxPrimitive.Trigger.Props) {
  return (
    <ComboboxPrimitive.Trigger
      data-slot="combobox-trigger"
      className={cn("[&_svg:not([class*='size-'])]:size-4", className)}
      {...props}
    >
      {children}
      <ChevronDownIcon className="pointer-events-none text-muted-foreground size-4" />
    </ComboboxPrimitive.Trigger>
  );
}

function ComboboxInput({
  className,
  placeholder,
  disabled = false,
  ...props
}: ComboboxPrimitive.Input.Props & { showTrigger?: boolean; showClear?: boolean }) {
  const inputBox = React.useContext(InputBoxContext);
  const wasOpen = React.useRef(false);
  return (
    <div
      ref={inputBox}
      data-slot="input-group"
      className={cn(
        "relative flex items-center w-full h-8 px-2.5 gap-2 rounded-lg border border-input bg-background dark:bg-input/30",
        "transition-colors focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        className
      )}
    >
      <SearchIcon className="size-4 text-muted-foreground shrink-0 pointer-events-none" />
      <ComboboxPrimitive.Input
        disabled={disabled}
        placeholder={placeholder}
        className={cn(
          "flex-1 min-w-0 bg-transparent outline-none text-sm text-foreground",
          "placeholder:text-muted-foreground",
          "disabled:opacity-50 disabled:cursor-not-allowed"
        )}
        // the click that opens the list selects the current choice's name: typing starts a new search
        onPointerDownCapture={(e) => {
          wasOpen.current = e.currentTarget.getAttribute("aria-expanded") === "true";
        }}
        onClick={(e) => {
          if (!wasOpen.current) e.currentTarget.select();
        }}
        {...props}
      />
    </div>
  );
}

function ComboboxContent({
  className,
  side = "bottom",
  sideOffset = 6,
  align = "start",
  alignOffset = 0,
  anchor,
  ...props
}: ComboboxPrimitive.Popup.Props &
  Pick<
    ComboboxPrimitive.Positioner.Props,
    "side" | "align" | "sideOffset" | "alignOffset" | "anchor"
  >) {
  const inputBox = React.useContext(InputBoxContext);
  return (
    <ComboboxPrimitive.Portal>
      <ComboboxPrimitive.Positioner
        side={side}
        sideOffset={sideOffset}
        align={align}
        alignOffset={alignOffset}
        anchor={anchor ?? inputBox ?? undefined}
        positionMethod="absolute"
        className="z-50 isolate"
      >
        <ComboboxPrimitive.Popup
          data-slot="combobox-content"
          className={cn(
            "bg-popover text-popover-foreground border rounded-lg shadow-xl shadow-black/20 dark:shadow-black/50",
            "data-open:animate-in data-closed:animate-out",
            "data-closed:fade-out-0 data-open:fade-in-0",
            "data-closed:zoom-out-95 data-open:zoom-in-95",
            "data-[side=bottom]:slide-in-from-top-2 data-[side=top]:slide-in-from-bottom-2",
            "origin-(--transform-origin) duration-100",
            "max-h-(--available-height) w-(--anchor-width) max-w-(--available-width) min-w-(--anchor-width)",
            "group/combobox-content overflow-hidden",
            className
          )}
          {...props}
        />
      </ComboboxPrimitive.Positioner>
    </ComboboxPrimitive.Portal>
  );
}

function ComboboxList({ className, ...props }: ComboboxPrimitive.List.Props) {
  return (
    <ComboboxPrimitive.List
      data-slot="combobox-list"
      className={cn(
        "w-full max-h-72 overflow-y-auto overscroll-contain scroll-py-1 p-1",
        "[scrollbar-width:thin] [scrollbar-color:var(--border)_transparent]",
        className
      )}
      {...props}
    />
  );
}

function ComboboxItem({ className, children, ...props }: ComboboxPrimitive.Item.Props) {
  return (
    <ComboboxPrimitive.Item
      data-slot="combobox-item"
      className={cn(
        "relative flex w-full cursor-default select-none items-center gap-2 rounded-md",
        "py-1.5 pl-2 pr-8 text-sm text-popover-foreground outline-none",
        "data-highlighted:bg-accent data-highlighted:text-accent-foreground",
        "data-disabled:pointer-events-none data-disabled:opacity-40",
        "[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
        className
      )}
      {...props}
    >
      {children}
      <ComboboxPrimitive.ItemIndicator
        render={
          <span className="absolute right-2 flex size-4 items-center justify-center pointer-events-none">
            <CheckIcon className="size-3.5 text-primary" />
          </span>
        }
      />
    </ComboboxPrimitive.Item>
  );
}

function ComboboxGroup({ className, ...props }: ComboboxPrimitive.Group.Props) {
  return (
    <ComboboxPrimitive.Group data-slot="combobox-group" className={cn(className)} {...props} />
  );
}

function ComboboxLabel({ className, ...props }: ComboboxPrimitive.GroupLabel.Props) {
  return (
    <ComboboxPrimitive.GroupLabel
      data-slot="combobox-label"
      className={cn(
        "px-2 py-1.5 text-xs text-muted-foreground font-medium uppercase tracking-wider",
        className
      )}
      {...props}
    />
  );
}

function ComboboxCollection({ ...props }: ComboboxPrimitive.Collection.Props) {
  return <ComboboxPrimitive.Collection data-slot="combobox-collection" {...props} />;
}

function ComboboxEmpty({ className, ...props }: ComboboxPrimitive.Empty.Props) {
  return (
    <ComboboxPrimitive.Empty
      data-slot="combobox-empty"
      className={cn(
        "hidden w-full justify-center py-6 text-center text-sm text-muted-foreground",
        "group-data-empty/combobox-content:flex",
        className
      )}
      {...props}
    />
  );
}

function ComboboxSeparator({ className, ...props }: ComboboxPrimitive.Separator.Props) {
  return (
    <ComboboxPrimitive.Separator
      data-slot="combobox-separator"
      className={cn("bg-border -mx-1 my-1 h-px", className)}
      {...props}
    />
  );
}

function ComboboxChips({
  className,
  ...props
}: React.ComponentPropsWithRef<typeof ComboboxPrimitive.Chips> & ComboboxPrimitive.Chips.Props) {
  return (
    <ComboboxPrimitive.Chips
      data-slot="combobox-chips"
      className={cn(
        "flex min-h-8 flex-wrap items-center gap-1 rounded-lg border border-input bg-background dark:bg-input/30",
        "px-2.5 py-1 text-sm transition-colors focus-within:border-ring",
        "has-data-[slot=combobox-chip]:px-1",
        className
      )}
      {...props}
    />
  );
}

function ComboboxChip({
  className,
  children,
  showRemove = true,
  ...props
}: ComboboxPrimitive.Chip.Props & { showRemove?: boolean }) {
  return (
    <ComboboxPrimitive.Chip
      data-slot="combobox-chip"
      className={cn(
        "flex h-5.5 w-fit items-center justify-center gap-1 rounded-sm px-1.5",
        "bg-secondary text-xs font-medium text-secondary-foreground whitespace-nowrap",
        "has-data-[slot=combobox-chip-remove]:pr-0",
        "has-disabled:pointer-events-none has-disabled:opacity-50",
        className
      )}
      {...props}
    >
      {children}
      {showRemove && (
        <ComboboxPrimitive.ChipRemove
          className="-ml-1 opacity-50 hover:opacity-100"
          data-slot="combobox-chip-remove"
          render={
            <Button variant="ghost" size="icon-xs">
              <XIcon className="pointer-events-none" />
            </Button>
          }
        />
      )}
    </ComboboxPrimitive.Chip>
  );
}

function ComboboxChipsInput({ className, ...props }: ComboboxPrimitive.Input.Props) {
  return (
    <ComboboxPrimitive.Input
      data-slot="combobox-chip-input"
      className={cn(
        "min-w-16 flex-1 bg-transparent outline-none text-foreground placeholder:text-muted-foreground",
        className
      )}
      {...props}
    />
  );
}

function useComboboxAnchor() {
  return React.useRef<HTMLDivElement | null>(null);
}

export {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxSeparator,
  ComboboxTrigger,
  ComboboxValue,
  useComboboxAnchor
};
