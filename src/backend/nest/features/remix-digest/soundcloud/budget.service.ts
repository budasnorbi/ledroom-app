import { Injectable } from "@nestjs/common";
import { HARD_DAILY_CAP } from "../digest.schemas";
import { DigestDb } from "../digest.db";
import { SettingsService } from "../settings/settings.service";

export class BudgetExceededError extends Error {
  constructor(limit: number) {
    super(`Daily SoundCloud request budget (${limit}) used up`);
    this.name = "BudgetExceededError";
  }
}

/** Counts every request sent to soundcloud.com / sndcdn / api-v2, per local calendar day. */
@Injectable()
export class BudgetService {
  constructor(
    private readonly db: DigestDb,
    private readonly settings: SettingsService
  ) {}

  today(): string {
    return new Date().toLocaleDateString("sv-SE"); // YYYY-MM-DD
  }

  used(): number {
    const row = this.db.get<{ requests: number }>(
      `SELECT requests FROM "DailyUsage" WHERE date = ?`,
      this.today()
    );
    return row?.requests ?? 0;
  }

  limit(): number {
    return Math.min(HARD_DAILY_CAP, this.settings.get().dailyBudget);
  }

  remaining(): number {
    return Math.max(0, this.limit() - this.used());
  }

  /** Reserve one request or throw. Call before every outgoing SoundCloud request. */
  consume(): void {
    const limit = this.limit();
    if (this.used() >= limit) throw new BudgetExceededError(limit);
    this.db.run(
      `INSERT INTO "DailyUsage" (date, requests) VALUES (?, 1)
       ON CONFLICT(date) DO UPDATE SET requests = requests + 1`,
      this.today()
    );
  }
}
