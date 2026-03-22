import { AppRouter } from "@backend/trpc-server";
import { type CreateTRPCReact, createTRPCReact } from "@trpc/react-query";

export const trpc: CreateTRPCReact<AppRouter, unknown> = createTRPCReact<AppRouter>({});
