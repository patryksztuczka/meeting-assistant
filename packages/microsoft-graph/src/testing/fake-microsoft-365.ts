import type { EventResponse, ICalUId } from "@meeting-assistant/core/calendar";
import type { DirectoryPersonKind, EntraObjectId } from "@meeting-assistant/core/organization";
import { Context } from "effect";
import type { DateTime, Effect } from "effect";

export interface FakePerson {
  readonly objectId: EntraObjectId;
  readonly name: string;
  readonly email: string;
  readonly kind?: DirectoryPersonKind;
  readonly hasMailbox?: boolean;
}

export interface FakeAttendee {
  readonly person: FakePerson;
  readonly response?: EventResponse;
  readonly respondedAt?: DateTime.Utc;
}

export interface FakeEventRequest {
  readonly organizer: FakePerson;
  readonly attendees: ReadonlyArray<FakeAttendee>;
  readonly startsAt: DateTime.Utc;
  readonly endsAt: DateTime.Utc;
  readonly teams?: true;
  readonly location?: string;
  readonly body?: string;
  readonly isPrivate?: boolean;
  readonly dailyOccurrences?: number;
}

export interface FakeEvent {
  readonly iCalUIds: ReadonlyArray<ICalUId>;
  readonly link: string;
}

export interface FakeNotificationPost {
  readonly route: "notifications" | "lifecycle";
  readonly body: string;
}

export interface FakeMicrosoft365Api {
  readonly addPerson: (person: FakePerson) => Effect.Effect<void>;
  readonly removePerson: (objectId: EntraObjectId) => Effect.Effect<void>;
  readonly grantConsent: (roles?: ReadonlyArray<string>) => Effect.Effect<void>;
  readonly createEvent: (request: FakeEventRequest) => Effect.Effect<FakeEvent>;
  readonly move: (
    iCalUId: ICalUId,
    times: { readonly startsAt: DateTime.Utc; readonly endsAt: DateTime.Utc },
  ) => Effect.Effect<void>;
  readonly cancel: (
    iCalUId: ICalUId,
    options: { readonly attendeeCopies: "cancelled" | "removed" },
  ) => Effect.Effect<void>;
  readonly respond: (
    iCalUId: ICalUId,
    person: FakePerson,
    response: EventResponse,
    at: DateTime.Utc,
  ) => Effect.Effect<void>;
  readonly setLink: (iCalUId: ICalUId, link: string) => Effect.Effect<void>;
  readonly dropNotifications: (on: boolean) => Effect.Effect<void>;
  readonly expireSubscription: (mailbox: EntraObjectId) => Effect.Effect<void>;
  readonly failNext: (
    count: number,
    reason: "no_mailbox" | "forbidden" | "unavailable",
  ) => Effect.Effect<void>;
  readonly pendingNotifications: Effect.Effect<ReadonlyArray<FakeNotificationPost>>;
}

export class FakeMicrosoft365 extends Context.Service<FakeMicrosoft365, FakeMicrosoft365Api>()(
  "meeting-assistant/microsoft-graph/testing/FakeMicrosoft365",
) {}
