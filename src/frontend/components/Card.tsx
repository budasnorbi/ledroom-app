import { FC, ReactNode } from "react";
import { cn } from "../utils/cn";

/** A titled panel of a page (Set Builder, Song Requests). */
export const Card: FC<{
  title: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}> = ({ title, actions, className, children }) => (
  <section
    className={cn(
      "flex flex-col min-h-0 rounded-xl bg-card text-card-foreground overflow-hidden",
      className
    )}
  >
    <header className="flex items-center gap-2 px-3 py-2 border-b min-h-10">
      <span className="font-semibold">{title}</span>
      <div className="flex-1" />
      {actions}
    </header>
    <div className="flex-1 min-h-0 overflow-y-auto">{children}</div>
  </section>
);
