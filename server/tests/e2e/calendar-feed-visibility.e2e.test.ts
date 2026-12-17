/**
 * Calendar-feed visibility e2e — proves the staged-booking gate holds on the
 * one path that needs no session at all: the public /api/feed/trip/:token.ics.
 *
 * tests/e2e/feeds.e2e.test.ts cannot cover this. It mocks buildTripCalendar and
 * never creates a reservations table, so it owns the calendar parts and the SQL
 * filter is invisible to it. This file runs the REAL CalendarService against a
 * real migrated SQLite instead, and asserts on the bytes a calendar client
 * would receive.
 *
 * The shareable feeds (#3418) are held to the same standard below: a trip is
 * seeded with a value in every field they must leave out, each marked
 * SECRET-..., and the same trip's full feed is read too, so a missing marker
 * proves the filter rather than a seed that never reached the calendar.
 */
import { db } from '../../src/db/database';
import { Users } from '../../src/db/entities/Users.entity';
import { TrekExceptionFilter } from '../../src/nest/common/trek-exception.filter';
import { FeedsModule } from '../../src/nest/feeds/feeds.module';
import { makeDayAccommodation, makeDayAssignment, makeDayNote } from '../helpers/factories/itinerary';
import { makePlace } from '../helpers/factories/places';
import { addReservationTraveler, makeReservation, makeReservationEndpoint } from '../helpers/factories/reservations';
import { updateRows } from '../helpers/factories/rows';
import { makeTrip, readTripDays } from '../helpers/factories/trips';
import { makeUser } from '../helpers/factories/users';
import { createTestMikroOrmModule, createTestOrm, type TestOrm } from '../helpers/test-orm';
import { TestUnitOfWorkModule } from '../helpers/test-uow';
import { Test } from '@nestjs/testing';

import type { Server } from 'http';
import request from 'supertest';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/db/database', async () => {
  const { createSnapshotTestDb, buildDbMock } = await import('../helpers/db-mock');
  return buildDbMock(createSnapshotTestDb());
});

describe('Calendar feed visibility e2e (real CalendarService over temp SQLite)', () => {
  let server: Server;
  let app: Awaited<ReturnType<typeof build>>;
  let feedToken: string;
  let orm: TestOrm;

  async function build() {
    const moduleRef = await Test.createTestingModule({
      imports: [await TestUnitOfWorkModule.forRoot(db), await createTestMikroOrmModule(db), FeedsModule],
    }).compile();
    const nest = moduleRef.createNestApplication();
    nest.useGlobalFilters(new TrekExceptionFilter());
    await nest.init();
    return nest;
  }

  beforeAll(async () => {
    // Seeded through MikroORM (tests/helpers/factories), not raw SQL.
    orm = await createTestOrm(db);
    const { user } = await makeUser(orm, { username: 'e2e-user', email: 'e2e@example.test' });
    feedToken = 'feed-token-visibility';
    const trip = await makeTrip(orm, user.id, {
      title: 'Kyoto',
      start_date: '2026-09-01',
      end_date: '2026-09-05',
      feed_token: feedToken,
    });
    const [firstDay] = await readTripDays(orm, trip.id);
    await makeReservation(orm, trip.id, {
      day: firstDay.id,
      title: 'Parked Flight',
      type: 'flight',
      status: 'confirmed',
      reservation_time: '2026-09-01T08:00',
      confirmation_number: 'SECRET1',
      ingest_state: 'staged',
    });
    await makeReservation(orm, trip.id, {
      day: firstDay.id,
      title: 'Booked Flight',
      type: 'flight',
      status: 'confirmed',
      reservation_time: '2026-09-01T12:00',
      confirmation_number: 'OPEN1',
    });

    app = await build();
    server = app.getHttpServer();
  });

  afterAll(async () => {
    await app.close();
    await orm.close();
  });

  it('the public feed serves the live booking and neither the staged one nor its confirmation number', async () => {
    const res = await request(server).get(`/api/feed/trip/${feedToken}.ics`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/calendar');
    expect(res.text).toContain('SUMMARY:Booked Flight');
    expect(res.text).not.toContain('Parked Flight');
    // The number rides in the DESCRIPTION, so search the whole document.
    expect(res.text).not.toContain('SECRET1');
    expect(res.text).toContain('OPEN1');
  });
});

/** Every value the shareable feed must not carry that the full feed does carry, by what it is. */
const SECRETS = {
  'trip description': 'SECRET-TRIP-DESCRIPTION',
  'day note': 'SECRET-DAY-NOTE',
  'planned stop': 'SECRET-STOP-PLACE',
  'stop address': 'SECRET-STOP-ADDRESS',
  'stop notes': 'SECRET-STOP-NOTES',
  'hotel address': 'SECRET-HOTEL-ADDRESS',
  'hotel confirmation number': 'SECRET-HOTEL-CONF',
  'hotel notes': 'SECRET-HOTEL-NOTES',
  'flight confirmation number': 'SECRET-PNR',
  'flight notes': 'SECRET-FLIGHT-NOTES',
  'train confirmation number': 'SECRET-TRAIN-CONF',
  'restaurant booking': 'SECRET-RESTAURANT',
  'car rental': 'SECRET-CAR-RENTAL',
} as const;

/**
 * Values neither feed prints today. The shareable one has to keep them out
 * through its allow-list even if the full feed starts printing them.
 */
const NEVER_SHARED = {
  'flight seat': 'SECRET-SEAT',
  'flight price': 'SECRET-PRICE',
  'hotel booking location': 'SECRET-HOTEL-LOCATION',
  traveller: 'secret-traveller',
} as const;

/** RFC 5545 folds long lines; unfold them so a value split across a fold is still found. */
const unfold = (ics: string) => ics.replace(/\r\n[ \t]/g, '');

describe('Shareable calendar feed e2e (#3418): only the trip, its stays and its flights and trains', () => {
  let server: Server;
  let app: Awaited<ReturnType<typeof build>>;
  let orm: TestOrm;
  let shareFeed: string;
  let fullFeed: string;
  let userShareFeed: string;

  async function build() {
    const moduleRef = await Test.createTestingModule({
      imports: [await TestUnitOfWorkModule.forRoot(db), await createTestMikroOrmModule(db), FeedsModule],
    }).compile();
    const nest = moduleRef.createNestApplication();
    nest.useGlobalFilters(new TrekExceptionFilter());
    await nest.init();
    return nest;
  }

  beforeAll(async () => {
    orm = await createTestOrm(db);
    const { user } = await makeUser(orm, { username: 'share-owner', email: 'share-owner@example.test' });
    const { user: traveller } = await makeUser(orm, {
      username: NEVER_SHARED.traveller,
      email: 'traveller@example.test',
    });
    await updateRows(orm, Users, { id: user.id }, { share_feed_token: 'user-share-token' });
    const trip = await makeTrip(orm, user.id, {
      title: 'Spring in Vienna',
      description: SECRETS['trip description'],
      start_date: '2099-12-20',
      end_date: '2099-12-23',
      feed_token: 'trip-full-token',
      share_feed_token: 'trip-share-token',
    });
    const [day1, day2, day3, day4] = await readTripDays(orm, trip.id);

    await makeDayNote(orm, day1.id, trip.id, { text: SECRETS['day note'] });
    const stop = await makePlace(orm, trip.id, {
      name: SECRETS['planned stop'],
      address: SECRETS['stop address'],
      lat: 48.2082,
      lng: 16.3738,
    });
    await makeDayAssignment(orm, day2.id, stop.id, { assignment_time: '10:00', notes: SECRETS['stop notes'] });
    await makeDayAssignment(orm, day3.id, stop.id);

    const hotel = await makePlace(orm, trip.id, {
      name: 'Hotel Sonnblick',
      address: SECRETS['hotel address'],
      lat: 48.205,
      lng: 16.37,
    });
    const stay = await makeDayAccommodation(orm, trip.id, hotel.id, day1.id, day4.id, {
      check_in: '15:00',
      check_out: '11:00',
    });
    await makeReservation(orm, trip.id, {
      title: 'Hotel Sonnblick',
      type: 'hotel',
      status: 'confirmed',
      accommodation_id: String(stay.id),
      confirmation_number: SECRETS['hotel confirmation number'],
      notes: SECRETS['hotel notes'],
      location: NEVER_SHARED['hotel booking location'],
    });

    const flight = await makeReservation(orm, trip.id, {
      title: 'Flight to Vienna',
      type: 'flight',
      status: 'confirmed',
      day: day1.id,
      confirmation_number: SECRETS['flight confirmation number'],
      notes: SECRETS['flight notes'],
      metadata: JSON.stringify({
        airline: 'Example Air',
        flight_number: 'EX123',
        departure_airport: 'FRA',
        arrival_airport: 'VIE',
        seat: NEVER_SHARED['flight seat'],
        price: NEVER_SHARED['flight price'],
      }),
    });
    await makeReservationEndpoint(orm, flight.id, {
      role: 'from',
      sequence: 0,
      name: 'Frankfurt Airport',
      code: 'FRA',
      lat: 50.0379,
      lng: 8.5622,
      timezone: 'Europe/Berlin',
      local_date: '2099-12-20',
      local_time: '08:00',
    });
    await makeReservationEndpoint(orm, flight.id, {
      role: 'to',
      sequence: 1,
      name: 'Vienna International',
      code: 'VIE',
      lat: 48.1103,
      lng: 16.5697,
      timezone: 'Europe/Vienna',
      local_date: '2099-12-20',
      local_time: '09:30',
    });
    await addReservationTraveler(orm, flight.id, traveller.id);

    await makeReservation(orm, trip.id, {
      title: 'Train to Bratislava',
      type: 'train',
      status: 'confirmed',
      reservation_time: '2099-12-22T10:00',
      reservation_end_time: '2099-12-22T10:40',
      confirmation_number: SECRETS['train confirmation number'],
      metadata: JSON.stringify({ train_number: 'REX 2523' }),
    });
    await makeReservation(orm, trip.id, {
      title: SECRETS['restaurant booking'],
      type: 'restaurant',
      status: 'confirmed',
      reservation_time: '2099-12-21T19:00',
    });
    await makeReservation(orm, trip.id, {
      title: SECRETS['car rental'],
      type: 'car',
      status: 'confirmed',
      reservation_time: '2099-12-21T09:00',
      reservation_end_time: '2099-12-23T09:00',
    });

    app = await build();
    server = app.getHttpServer();

    const share = await request(server).get('/api/feed/share/trip/trip-share-token.ics?days=1');
    expect(share.status).toBe(200);
    shareFeed = unfold(share.text);
    const full = await request(server).get('/api/feed/trip/trip-full-token.ics');
    expect(full.status).toBe(200);
    fullFeed = unfold(full.text);
    const userShare = await request(server).get('/api/feed/share/user/user-share-token.ics');
    expect(userShare.status).toBe(200);
    userShareFeed = unfold(userShare.text);
  });

  afterAll(async () => {
    await app.close();
    await orm.close();
  });

  it('carries the trip, the stay with its check-in and check-out, and the flight and train with carrier and times', () => {
    for (const feed of [shareFeed, userShareFeed]) {
      expect(feed).toContain('SUMMARY:Spring in Vienna');
      expect(feed).toContain('DTSTART;VALUE=DATE:20991220');
      expect(feed).toContain('SUMMARY:Check-in: Hotel Sonnblick');
      expect(feed).toContain('SUMMARY:Check-out: Hotel Sonnblick');
      expect(feed).toContain('SUMMARY:Flight to Vienna');
      expect(feed).toContain('DTSTART;TZID=Europe/Berlin:20991220T080000');
      expect(feed).toContain('DTEND;TZID=Europe/Vienna:20991220T093000');
      expect(feed).toContain('DESCRIPTION:Example Air EX123\\nRoute: FRA → VIE');
      expect(feed).toContain('SUMMARY:Train to Bratislava');
      expect(feed).toContain('DESCRIPTION:REX 2523');
    }
  });

  it.each(Object.entries(SECRETS))('leaves out the %s, which the full feed carries', (_what, secret) => {
    expect(fullFeed).toContain(secret);
    expect(shareFeed).not.toContain(secret);
    expect(userShareFeed).not.toContain(secret);
  });

  it.each(Object.entries(NEVER_SHARED))('leaves out the %s', (_what, secret) => {
    expect(shareFeed).not.toContain(secret);
    expect(userShareFeed).not.toContain(secret);
  });

  it('keeps only the allowed event properties: no location, geo position or day summary', () => {
    expect(fullFeed).toMatch(/^LOCATION:/m);
    for (const feed of [shareFeed, userShareFeed]) {
      expect(feed).not.toMatch(/^(LOCATION|GEO)[:;]/m);
      expect(feed).not.toContain('Confirmation');
      expect(feed).not.toContain('UID:trek-day-');
      expect(feed).not.toContain('UID:trek-assign-');
    }
  });

  it('the shareable token opens neither the full feed nor the other way round', async () => {
    expect((await request(server).get('/api/feed/trip/trip-share-token.ics')).status).toBe(404);
    expect((await request(server).get('/api/feed/share/trip/trip-full-token.ics')).status).toBe(404);
  });
});
