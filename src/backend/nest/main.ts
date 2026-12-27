import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { DeckMixService } from "./features/led/deck-mix.service";
import { DeckReaderService } from "./features/led/deck-reader.service";
import { LedService } from "./features/led/led.service";
import { ShowAutoGenService } from "./features/led/show-auto-gen.service";
import { SongRequestService } from "./features/song-request/song-request.service";
import { TrpcControllerService } from "./features/trpc/trpc.controller";

export async function bootstrapNest() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["error", "warn", "debug", "verbose", "log"],
    // a failure is thrown, for the message about it: Nest would end the process without a word
    abortOnError: false
  });
  const trpc = app.get(TrpcControllerService);
  const led = app.get(LedService);
  const decks = app.get(DeckReaderService);
  const autoGen = app.get(ShowAutoGenService);
  const requests = app.get(SongRequestService);

  app.enableShutdownHooks();

  await app.init();
  const mix = app.get(DeckMixService);
  /**
   * Switches off what the show and DJ mode lit (while the WLED connections are still
   * up), then closes the services.
   */
  const close = async () => {
    // first: app.close() stops one module after the other, a slow one (a backup, a sync) would use up
    // the time quitting has, and the programs these started would run on without LEDroom
    autoGen.onModuleDestroy();
    void requests.stop().catch(() => undefined);
    await Promise.all([led.shutdown(), mix.shutdown()]).catch(() => undefined);
    await app.close();
  };
  return { trpc, led, decks, autoGen, close };
}
