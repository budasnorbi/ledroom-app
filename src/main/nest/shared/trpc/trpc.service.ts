import { Injectable } from "@nestjs/common";
import { initTRPC } from "@trpc/server";

import { z } from "zod";
import { TestService } from "../../features/test.service";

@Injectable()
export class TrpcService {
  constructor(private readonly testService: TestService) {}
  trpc = initTRPC.create();
  procedure = this.trpc.procedure;
  router = this.trpc.router;
  mergeRouters = this.trpc.mergeRouters;
  appRouter = this.trpc.router({
    hello: this.trpc.procedure
      .input(z.object({ name: z.string().optional() }))
      .output(z.string())
      .query(() => {
        return this.testService.getData();
      })
  });
  caller = this.trpc.createCallerFactory(this.appRouter)({});

  /*   async applyMiddleware(app: INestApplication) {
    app.use(`/trpc`, trpcExpress.createExpressMiddleware({ router: this.appRouter }));
  } */
}
