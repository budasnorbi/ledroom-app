import { useQuery, useMutation } from "@tanstack/react-query";
import type { EffectTaste } from "@backend/nest/features/led/led.types";
import { queryClient, trpc } from "@render/utils/trpc";
import { LucideBan, LucideStar } from "lucide-react";
import { FC } from "react";
import { cn } from "../utils/cn";

/** The taste with `name` set as a favorite, banned, or neither (an effect is never both). */
export function withTaste(
  taste: EffectTaste,
  name: string,
  as: "favorite" | "ban" | null
): EffectTaste {
  const favorites = taste.favorites.filter((n) => n !== name);
  const bans = taste.bans.filter((n) => n !== name);
  if (as === "favorite") favorites.push(name);
  if (as === "ban") bans.push(name);
  return { favorites, bans };
}

/**
 * Star (favorite: generated more often, offered to the AI as a favorite) and ban
 * (never generated, not offered to the AI) for one effect; a second click undoes.
 */
export const EffectTasteButtons: FC<{ name: string }> = ({ name }) => {
  const taste = useQuery(trpc.effectTaste.queryOptions());
  const save = useMutation(trpc.saveEffectTaste.mutationOptions());
  if (!taste.data) return null;
  const favorite = taste.data.favorites.includes(name);
  const banned = taste.data.bans.includes(name);
  const set = (as: "favorite" | "ban" | null) => {
    const next = withTaste(taste.data, name, as);
    queryClient.setQueryData(trpc.effectTaste.queryKey(undefined), next);
    save.mutate(next);
  };
  const button = "p-1 rounded hover:bg-accent";
  return (
    <span className="flex items-center">
      <button
        type="button"
        className={button}
        aria-pressed={favorite}
        title={favorite ? "Favorite (click to undo)" : "Favorite: Generate uses it more often"}
        onClick={() => set(favorite ? null : "favorite")}
      >
        <LucideStar className={cn("size-4", favorite && "fill-warning text-warning")} />
      </button>
      <button
        type="button"
        className={button}
        aria-pressed={banned}
        title={banned ? "Banned (click to undo)" : "Ban: Generate and the AI never use it"}
        onClick={() => set(banned ? null : "ban")}
      >
        <LucideBan className={cn("size-4", banned && "text-destructive")} />
      </button>
    </span>
  );
};
