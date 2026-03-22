import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { TrpcControllerService } from "./features/trpc/trpc.controller";

export async function bootstrapNest() {
  const app = await NestFactory.create(AppModule, {
    logger: ["error", "warn", "debug", "verbose", "log"]
  });
  const trpc = app.get(TrpcControllerService);

  app.enableShutdownHooks();

  await app.init();
  return { trpc };
}
