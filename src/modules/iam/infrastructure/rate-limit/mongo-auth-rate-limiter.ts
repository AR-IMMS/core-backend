import type { Model } from 'mongoose';
import type { AuthRateLimiterPort } from '../../application/ports/auth-rate-limiter.port';
import type { IamAuthRateLimitEntry } from '../mongodb/auth-rate-limit.schema';

/** Fixed-window distributed auth rate limiter backed by MongoDB atomic upsert + TTL. */
export class MongoAuthRateLimiter implements AuthRateLimiterPort {
  constructor(
    private readonly model: Model<IamAuthRateLimitEntry>,
    private readonly now: () => number = Date.now,
  ) {}

  async consume(
    key: string,
    limit: number,
    windowSeconds: number,
  ): Promise<{
    readonly allowed: boolean;
    readonly retryAfterSeconds: number;
  }> {
    const nowMs = this.now();
    const windowMs = Math.max(1, windowSeconds) * 1000;
    const bucket = Math.floor(nowMs / windowMs);
    const expiresAt = new Date((bucket + 1) * windowMs);
    const docId = `${bucket}:${key}`;

    const updated = await this.model
      .findOneAndUpdate(
        { _id: docId },
        {
          $inc: { count: 1 },
          $setOnInsert: { expiresAt },
        },
        { upsert: true, returnDocument: 'after' },
      )
      .lean<IamAuthRateLimitEntry>()
      .exec();

    const count = updated?.count ?? 1;
    return {
      allowed: count <= limit,
      retryAfterSeconds: Math.max(
        0,
        Math.ceil((expiresAt.getTime() - nowMs) / 1000),
      ),
    };
  }
}
