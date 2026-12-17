import { engineDdl } from '../migration-utils';
import { Migration } from '@mikro-orm/migrations';

/**
 * A second, shareable calendar feed per trip and per account (#3418). Its token
 * serves only the trip, its stays and its flights and trains, so it can go to
 * family without the booking details the full feed carries. A column of its own
 * rather than a query switch on the full feed's token: whoever holds a shared
 * link must not be able to edit the URL back into the full feed.
 */
export class Migration20200101046690_a_calendar_can_be_shared_with_minimal_details extends Migration {
  override name = 'Migration20200101046690_a_calendar_can_be_shared_with_minimal_details';

  override up(): void {
    engineDdl(this, {
      sqlite: [
        'ALTER TABLE trips ADD COLUMN share_feed_token TEXT',
        'ALTER TABLE users ADD COLUMN share_feed_token TEXT',
        'CREATE UNIQUE INDEX idx_trips_share_feed_token ON trips(share_feed_token) WHERE share_feed_token IS NOT NULL',
        'CREATE UNIQUE INDEX idx_users_share_feed_token ON users(share_feed_token) WHERE share_feed_token IS NOT NULL',
      ],
      postgres: [
        'alter table "users" add "share_feed_token" text null',
        'create unique index "idx_users_share_feed_token" on "users" ("share_feed_token") where share_feed_token IS NOT NULL',
        'alter table "trips" add "share_feed_token" text null',
        'create unique index "idx_trips_share_feed_token" on "trips" ("share_feed_token") where share_feed_token IS NOT NULL',
      ],
    });
  }
}
