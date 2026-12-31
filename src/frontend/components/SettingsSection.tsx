import { ComponentProps, FC, ReactNode } from "react";

/** One titled block on the Settings page; other props (data-…) go on its element. */
export const SettingsSection: FC<
  Omit<ComponentProps<"section">, "title"> & {
    title: string;
    description?: ReactNode;
    error?: string | null | false;
  }
> = ({ title, description, error, children, ...props }) => (
  <section aria-label={title} className="flex flex-col gap-3" {...props}>
    <div className="flex flex-col gap-1">
      <h2 className="font-medium">{title}</h2>
      {description && <p className="max-w-prose text-muted-foreground">{description}</p>}
    </div>
    {error && (
      <p role="alert" className="text-destructive">
        {error}
      </p>
    )}
    {children}
  </section>
);
