import { Injectable } from "@nestjs/common";
import { initTRPC } from "@trpc/server";
import type { DecorateRouterRecord } from "@trpc/server/unstable-core-do-not-import";
import { RekordboxDBService } from "../rekordbox-db/rekordbox-db.service";
import { DjmdContentSchema, SongsListSchema } from "../rekordbox-db/table.types";

@Injectable()
export class TrpcControllerService {
  constructor(private rekordboxDBService: RekordboxDBService) {}
  trpc = initTRPC.create();
  procedure = this.trpc.procedure;
  router = this.trpc.router;
  mergeRouters = this.trpc.mergeRouters;
  appRouter = this.trpc.router({
    getSong: this.trpc.procedure
      .input(DjmdContentSchema.pick({ ID: true }))
      //.output(DjmdContentSchema.nullable())
      .query(({ input }) => this.rekordboxDBService.getSongDetails(input.ID)),
    getSongsList: this.trpc.procedure
      .output(SongsListSchema)
      .query(() => this.rekordboxDBService.getSongsList())
  });
  caller: DecorateRouterRecord<TrpcControllerService["appRouter"]["_def"]["record"]> =
    this.trpc.createCallerFactory(this.appRouter)({});
}
