"use client";

import { MinusIcon, PlusIcon } from "lucide-react";
import * as React from "react";
import { cn } from "../../utils/cn";

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
/** Rounded to the step's decimals, so 0.1 + 0.2 shows as 0.3. */
const roundTo = (v: number, step: number) => {
  const decimals = (String(step).split(".")[1] ?? "").length;
  return Number(v.toFixed(decimals));
};

/**
 * A number input in the shadcn look: − / + buttons and a text box (no browser
 * spinner). Typing commits as soon as the text is a number in range; leaving
 * the box clamps an out-of-range number (or restores the value for non-numbers).
 * Arrow Up / Down step, with Shift ten steps.
 */
function NumberField({
  value,
  onChange,
  min = -Infinity,
  max = Infinity,
  step = 1,
  prefix,
  suffix,
  className,
  inputClassName,
  "aria-label": ariaLabel,
  title,
  disabled
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  prefix?: React.ReactNode;
  suffix?: React.ReactNode;
  className?: string;
  inputClassName?: string;
  "aria-label": string;
  title?: string;
  disabled?: boolean;
}) {
  const [text, setText] = React.useState(String(value));
  const focused = React.useRef(false);
  React.useEffect(() => {
    if (!focused.current) setText(String(value));
  }, [value]);

  const commit = (next: number) => {
    const v = roundTo(clamp(next, min, max), step);
    setText(String(v));
    if (v !== value) onChange(v);
  };

  const stepButton =
    "grid place-items-center h-full w-6 shrink-0 text-muted-foreground hover:text-foreground hover:bg-muted disabled:opacity-40 disabled:pointer-events-none outline-none focus-visible:bg-muted cursor-pointer";

  return (
    <div
      data-slot="number-field"
      title={title}
      className={cn(
        "inline-flex h-7 items-stretch overflow-hidden rounded-lg border border-input bg-background text-xs dark:bg-input/30",
        "focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        disabled && "opacity-50",
        className
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Decrease ${ariaLabel}`}
        disabled={disabled || value <= min}
        onClick={() => commit(value - step)}
        className={cn(stepButton, "border-r")}
      >
        <MinusIcon className="size-3" />
      </button>
      {prefix && (
        <span className="grid place-items-center pl-1.5 text-muted-foreground">{prefix}</span>
      )}
      <input
        type="text"
        inputMode="decimal"
        role="spinbutton"
        aria-label={ariaLabel}
        aria-valuenow={value}
        aria-valuemin={Number.isFinite(min) ? min : undefined}
        aria-valuemax={Number.isFinite(max) ? max : undefined}
        disabled={disabled}
        value={text}
        onFocus={(e) => {
          focused.current = true;
          e.target.select();
        }}
        onBlur={() => {
          focused.current = false;
          // a number out of range is clamped into it; anything else brings the value back
          const v = Number(text.replace(",", "."));
          if (text.trim() !== "" && Number.isFinite(v)) commit(v);
          else setText(String(value));
        }}
        onChange={(e) => {
          setText(e.target.value);
          const v = Number(e.target.value.replace(",", "."));
          if (e.target.value.trim() !== "" && Number.isFinite(v) && v >= min && v <= max) {
            if (v !== value) onChange(v);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const n = (e.shiftKey ? 10 : 1) * step * (e.key === "ArrowUp" ? 1 : -1);
            commit(value + n);
          } else if (e.key === "Enter") {
            (e.target as HTMLInputElement).blur();
          }
        }}
        className={cn(
          "w-10 min-w-0 bg-transparent px-1 text-center tabular-nums text-foreground outline-none",
          inputClassName
        )}
      />
      {suffix && (
        <span className="grid place-items-center pr-1.5 text-muted-foreground">{suffix}</span>
      )}
      <button
        type="button"
        tabIndex={-1}
        aria-label={`Increase ${ariaLabel}`}
        disabled={disabled || value >= max}
        onClick={() => commit(value + step)}
        className={cn(stepButton, "border-l")}
      >
        <PlusIcon className="size-3" />
      </button>
    </div>
  );
}

export { NumberField };
