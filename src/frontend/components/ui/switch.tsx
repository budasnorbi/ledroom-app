import { cn } from "../../utils/cn";

interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: React.ReactNode;
  className?: string;
}

/** Toggle switch (theme tokens) with an optional text label. */
export function Switch({ checked, onChange, label, className }: SwitchProps) {
  return (
    <label className={cn("inline-flex items-center gap-2 cursor-pointer select-none", className)}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors outline-none",
          "focus-visible:ring-3 focus-visible:ring-ring/50",
          checked ? "bg-primary border-primary" : "bg-muted border-input"
        )}
      >
        <span
          className={cn(
            "inline-block size-3.5 rounded-full shadow-sm transition-transform",
            checked
              ? "translate-x-[18px] bg-primary-foreground"
              : "translate-x-[2px] bg-foreground/70"
          )}
        />
      </button>
      {label}
    </label>
  );
}
